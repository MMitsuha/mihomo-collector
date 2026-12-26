import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { registerHooks } from "node:module";
import { test } from "node:test";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import ts from "typescript";
import type { LiveConnection } from "../lib/model.ts";

// Load the actual TSX in node:test without a bundler, browser or server.
const components = new URL("../components/", import.meta.url).href;
const hooks = registerHooks({
  resolve(specifier, context, next) {
    if (!context.parentURL?.startsWith(components)) return next(specifier, context);
    if (specifier === "@/lib/model") return next(new URL("../lib/model.ts", import.meta.url).href, context);
    if (specifier === "./format" || specifier === "./use-date-label") return next(specifier + ".ts", context);
    if (specifier === "./confirm-dialog") return next(specifier + ".tsx", context);
    return next(specifier, context);
  },
  load(url, context, next) {
    if (url.endsWith(".css")) return { format: "module", source: "", shortCircuit: true };
    if (!url.endsWith(".tsx")) return next(url, context);
    const { outputText } = ts.transpileModule(readFileSync(new URL(url), "utf8"), {
      fileName: url,
      compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.ESNext, jsx: ts.JsxEmit.ReactJSX },
    });
    return { format: "module", source: outputText, shortCircuit: true };
  },
});
const { LiveConnectionRow, LiveDisconnectDialog, disconnectLiveConnection } = await import("../components/live.tsx");
hooks.deregister();

const selected: LiveConnection = {
  id: "same-id", instance: "office", start: 12345, durationSec: 18,
  user: "Alice", aliasName: "手机", ip: "192.0.2.1", host: "github.com", dstPort: "443",
  network: "tcp", inboundType: "TUN", process: "Safari", outbound: "DIRECT", chain: "",
  rule: "GEOSITE", rulePayload: "github", down: 12000, up: 2500, downSpeed: 1200, upSpeed: 250,
};

function renderRow(compact: boolean, isDemo = false, busy = false) {
  return renderToStaticMarkup(createElement(LiveConnectionRow, {
    conn: selected, compact, instance: "all", maxSpeed: 1450, isDemo, busy,
    navigate: () => {}, onDisconnect: () => {},
  }));
}

test("compact rows keep the target, user, instance, both rates and actions together", () => {
  const html = renderRow(true);
  for (const value of [">手机<", ">office<", ">github.com:443<", "1.20 KB/s", "250 B/s", ">断开<", 'aria-expanded="false"']) {
    assert.ok(html.includes(value), value);
  }
  assert.doesNotMatch(html, /<td|GEOSITE/);
  const desktop = renderRow(false);
  assert.equal(desktop.match(/<td\b/g)?.length, 9);
  assert.match(desktop, /GEOSITE: github/);
});

test("both layouts disable disconnect for demo data and during another request", () => {
  for (const compact of [false, true]) {
    for (const html of [renderRow(compact, true), renderRow(compact, false, true)]) {
      assert.match(html, /<button[^>]*class="kill-btn"[^>]*disabled/);
    }
    assert.doesNotMatch(renderRow(compact), /<button[^>]*class="kill-btn"[^>]*disabled/);
  }
});

function renderDialog(busy: boolean, error = "") {
  return renderToStaticMarkup(createElement(LiveDisconnectDialog, {
    conn: { ...selected, host: "2001:db8::1" }, instanceName: "办公室",
    busy, error, onCancel: () => {}, onConfirm: () => {},
  }));
}

test("confirmation identifies the original user, target and source even with an alias", () => {
  const html = renderDialog(false);
  for (const value of ["手机（Alice）", "192.0.2.1", "[2001:db8::1]:443", "办公室（office）", "开始时间", "确认断开", "取消"]) {
    assert.ok(html.includes(value), value);
  }
});

test("the dialog locks both actions during a request and displays failures beside the target", () => {
  const busy = renderDialog(true);
  assert.match(busy, /aria-busy="true"/);
  assert.equal(busy.match(/<button[^>]*disabled/g)?.length, 2);
  const failed = renderDialog(false, "连接已结束");
  assert.match(failed, /role="alert">连接已结束/);
  assert.doesNotMatch(failed, /<button[^>]*disabled/);
});

test("confirmation rechecks the selected instance and ID after a reorder", async t => {
  const calls: string[] = [];
  t.mock.method(globalThis, "fetch", async (input: string, init?: RequestInit) => {
    calls.push(`${init?.method ?? "GET"} ${input}`);
    return Response.json(init?.method === "DELETE" ? { ok: true } : {
      instance: "office",
      connections: [{ ...selected, id: "other" }, { ...selected, downSpeed: 0 }],
    });
  });
  await disconnectLiveConnection(selected, "all", false, new AbortController().signal);
  assert.deepEqual(calls, ["GET /api/live?instance=office", "DELETE /api/live?instance=office&id=same-id"]);
});

test("demo, stale, ambiguous and changed connection identities cannot be disconnected", async t => {
  let connections: LiveConnection[] = [selected];
  const calls = t.mock.method(globalThis, "fetch", async () => Response.json({ instance: "office", connections }));
  const signal = new AbortController().signal;
  await assert.rejects(disconnectLiveConnection(selected, "all", true, signal));
  await assert.rejects(disconnectLiveConnection(selected, "home", false, signal));
  await assert.rejects(disconnectLiveConnection({ ...selected, instance: "all" }, "all", false, signal));
  assert.equal(calls.mock.callCount(), 0);
  for (const next of [
    [], [selected, selected], [{ ...selected, instance: "home" }], [{ ...selected, id: "other" }],
    [{ ...selected, start: 45678 }], [{ ...selected, host: "other.test" }], [{ ...selected, dstPort: "80" }],
    [{ ...selected, user: "Bob" }], [{ ...selected, ip: "192.0.2.2" }],
  ]) {
    connections = next;
    await assert.rejects(disconnectLiveConnection(selected, "all", false, signal));
  }
  assert.ok(calls.mock.calls.every(call => call.arguments[1]?.method !== "DELETE"));
});

test("leaving the instance during the check stops the subsequent disconnect", async t => {
  const controller = new AbortController();
  const calls = t.mock.method(globalThis, "fetch", async () => {
    controller.abort();
    return Response.json({ instance: "office", connections: [selected] });
  });
  await assert.rejects(disconnectLiveConnection(selected, "office", false, controller.signal), { name: "AbortError" });
  assert.equal(calls.mock.callCount(), 1);
});
