import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test, type TestContext } from "node:test";
import * as alertsRoute from "../app/api/alerts/route.ts";
import * as aliasesRoute from "../app/api/aliases/route.ts";
import * as digestRoute from "../app/api/digest/route.ts";
import * as liveRoute from "../app/api/live/route.ts";
import * as metricsRoute from "../app/api/metrics/route.ts";
import * as providersRoute from "../app/api/providers/route.ts";
import * as storageRoute from "../app/api/storage/route.ts";
import { Collectors } from "../lib/collector.ts";
import { checkSameOrigin } from "../lib/security.ts";

function sameOriginInit(method: string, body?: unknown, origin = "http://localhost"): RequestInit {
  const headers: Record<string, string> = { host: "localhost", origin };
  if (body !== undefined) headers["content-type"] = "application/json";
  return {
    method,
    headers,
    ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
  };
}

function setupDemo(t: TestContext) {
  const dataDir = mkdtempSync(join(tmpdir(), "mihomo-api-demo-"));
  const sources = new Collectors({ dataDir, managed: false, instances: [] });
  const runtime = globalThis as typeof globalThis & { mihomoCollector?: Collectors };
  runtime.mihomoCollector = sources;
  t.after(() => {
    delete runtime.mihomoCollector;
    sources.close();
    rmSync(dataDir, { recursive: true, force: true });
  });
  return sources;
}

function setupManaged(t: TestContext, fetchImpl?: typeof fetch) {
  const dataDir = mkdtempSync(join(tmpdir(), "mihomo-api-live-"));
  const mockedFetch = t.mock.method(
    globalThis,
    "fetch",
    fetchImpl ?? (async () => new Response(null, { status: 503 })),
  );
  const instances = [
    { id: "home", name: "Home", endpoint: "http://home.test", secret: "top-secret", intervalMs: 60000, retentionDays: 90, billingDay: 15 },
    { id: "office", name: "Office", endpoint: "http://office.test", secret: "", intervalMs: 60000, retentionDays: 90, billingDay: 1 },
  ];
  const sources = new Collectors({ dataDir, managed: true, instances });
  const runtime = globalThis as typeof globalThis & { mihomoCollector?: Collectors };
  runtime.mihomoCollector = sources;
  t.after(() => {
    delete runtime.mihomoCollector;
    sources.close();
    rmSync(dataDir, { recursive: true, force: true });
  });
  return { sources, mockedFetch };
}

test("checkSameOrigin allows matching http/https host and rejects missing or foreign origins", () => {
  const okHttp = new Request("http://localhost:3000/api/alerts", {
    method: "POST",
    headers: { host: "localhost:3000", origin: "http://localhost:3000" },
  });
  assert.equal(checkSameOrigin(okHttp), null);

  const okHttps = new Request("https://monitor.example/api/alerts", {
    method: "POST",
    headers: { host: "monitor.example", origin: "https://monitor.example" },
  });
  assert.equal(checkSameOrigin(okHttps), null);

  const missingOrigin = new Request("http://localhost/api/alerts", {
    method: "POST",
    headers: { host: "localhost" },
  });
  assert.equal(checkSameOrigin(missingOrigin)?.status, 403);

  const crossOrigin = new Request("http://localhost/api/alerts", {
    method: "POST",
    headers: { host: "localhost", origin: "https://evil.example" },
  });
  assert.equal(checkSameOrigin(crossOrigin)?.status, 403);
});

test("/api/live filters and sorts demo connections and guards DELETE with same-origin", async t => {
  setupDemo(t);
  const res = await liveRoute.GET(new Request("http://localhost/api/live?instance=demo&search=youtube&sort=total"));
  assert.equal(res.status, 200);
  const data = await res.json();
  assert.equal(data.instance, "demo");
  assert.ok(data.connections.length > 0);
  assert.ok(data.connections.every((c: { host: string }) => c.host.includes("youtube") || c.host.includes("googlevideo")));

  const missing = await liveRoute.GET(new Request("http://localhost/api/live?instance=unknown"));
  assert.equal(missing.status, 404);

  const csrfBlocked = await liveRoute.DELETE(new Request("http://localhost/api/live?instance=demo&id=demo-conn-1", {
    method: "DELETE",
    headers: { host: "localhost", origin: "http://evil.test" },
  }));
  assert.equal(csrfBlocked.status, 403);

  const demoKill = await liveRoute.DELETE(new Request("http://localhost/api/live?instance=demo&id=demo-conn-1", sameOriginInit("DELETE")));
  assert.equal(demoKill.status, 400);
});

test("/api/live DELETE proxies connection kill and lazily fetches memory on managed instance", async t => {
  const calls: Array<{ url: string; method: string }> = [];
  setupManaged(t, async (input, init) => {
    const url = String(input);
    const method = init?.method ?? "GET";
    calls.push({ url, method });
    if (url.endsWith("/memory")) {
      return new Response(JSON.stringify({ inuse: 42_000_000 }) + "\n", { status: 200 });
    }
    if (method === "DELETE" && url.includes("/connections/conn-99")) {
      return new Response(null, { status: 204 });
    }
    return new Response(null, { status: 503 });
  });

  const liveRes = await liveRoute.GET(new Request("http://localhost/api/live?instance=home"));
  assert.equal(liveRes.status, 200);
  const liveData = await liveRes.json();
  assert.equal(liveData.memoryBytes, 42_000_000);

  const killRes = await liveRoute.DELETE(new Request("http://localhost/api/live?instance=home&id=conn-99", sameOriginInit("DELETE")));
  assert.equal(killRes.status, 200);
  const killJson = await killRes.json();
  assert.equal(killJson.ok, true);
  assert.ok(calls.some(c => c.method === "DELETE" && c.url === "http://home.test/connections/conn-99"));
});

test("/api/providers returns demo providers and computes unusedRules diff against observed rules", async t => {
  setupDemo(t);
  const res = await providersRoute.GET(new Request("http://localhost/api/providers?instance=demo"));
  assert.equal(res.status, 200);
  const data = await res.json();
  assert.ok(Array.isArray(data.providers) && data.providers.length >= 2);
  assert.ok(Array.isArray(data.configuredRules) && data.configuredRules.length > 0);
  assert.ok(Array.isArray(data.unusedRules) && data.unusedRules.length > 0);
  assert.ok(data.unusedRules.some((r: { payload: string }) => r.payload === "dropbox.com"));
  assert.ok(!data.unusedRules.some((r: { payload: string }) => r.payload === "youtube"));
  assert.equal(typeof data.proxyDailyRateBytes, "number");
  assert.equal(data.billingDay, 1);

  assert.equal((await providersRoute.GET(new Request("http://localhost/api/providers?instance=missing"))).status, 404);
});

test("/api/aliases supports CRUD for device aliases and instance prefs with CSRF enforcement", async t => {
  setupDemo(t);

  const denied = await aliasesRoute.POST(new Request("http://localhost/api/aliases", sameOriginInit("POST", { name: "X", members: ["a"] }, "https://evil.test")));
  assert.equal(denied.status, 403);

  const createRes = await aliasesRoute.POST(new Request("http://localhost/api/aliases", sameOriginInit("POST", {
    action: "alias",
    alias: { id: "my-nas", name: "NAS Box", group: "服务器", icon: "server", members: ["10.0.0.5", "10.0.0.6"] },
  })));
  assert.equal(createRes.status, 200);
  const created = await createRes.json();
  assert.equal(created.ok, true);
  assert.equal(created.alias.id, "my-nas");

  const prefsRes = await aliasesRoute.POST(new Request("http://localhost/api/aliases", sameOriginInit("POST", {
    action: "prefs",
    instance: "demo",
    prefs: { billingDay: 18, digestSchedule: "monthly" },
  })));
  assert.equal(prefsRes.status, 200);
  const prefsJson = await prefsRes.json();
  assert.equal(prefsJson.prefs.billingDay, 18);
  assert.equal(prefsJson.prefs.digestSchedule, "monthly");

  const getRes = await aliasesRoute.GET(new Request("http://localhost/api/aliases?instance=demo"));
  const getJson = await getRes.json();
  assert.ok(getJson.aliases.some((a: { id: string }) => a.id === "my-nas"));
  assert.equal(getJson.prefs.billingDay, 18);

  const delRes = await aliasesRoute.DELETE(new Request("http://localhost/api/aliases?id=my-nas", sameOriginInit("DELETE")));
  assert.equal(delRes.status, 200);
  assert.equal((await aliasesRoute.DELETE(new Request("http://localhost/api/aliases?id=my-nas", sameOriginInit("DELETE")))).status, 404);
});

test("/api/alerts handles rule CRUD, ack/ack_all, and test_webhook", async t => {
  setupDemo(t);
  let webhookCalled = false;
  t.mock.method(globalThis, "fetch", async (input: unknown) => {
    if (String(input) === "https://hooks.example.test/notify") {
      webhookCalled = true;
      return new Response(JSON.stringify({ ok: true }), { status: 200 });
    }
    return new Response(null, { status: 503 });
  });

  const initial = await (await alertsRoute.GET(new Request("http://localhost/api/alerts?instance=demo"))).json();
  assert.ok(initial.rules.length > 0);
  assert.ok(initial.events.length > 0);
  assert.ok(initial.unread > 0);

  const upsertRes = await alertsRoute.POST(new Request("http://localhost/api/alerts", sameOriginInit("POST", {
    action: "upsert_rule",
    rule: { id: "rule-test", name: "Test Rule", instance: "demo", type: "spike_user", thresholdMB: 500, windowMinutes: 60, cooldownMinutes: 30 },
  })));
  assert.equal(upsertRes.status, 200);
  assert.equal((await upsertRes.json()).rule.id, "rule-test");

  const testHookRes = await alertsRoute.POST(new Request("http://localhost/api/alerts", sameOriginInit("POST", {
    action: "test_webhook",
    webhookChannel: "generic",
    webhookUrl: "https://hooks.example.test/notify",
    webhookToken: "secret-tok",
    instance: "demo",
  })));
  assert.equal(testHookRes.status, 200);
  assert.equal(webhookCalled, true);

  const unreadEvent = initial.events.find((e: { acknowledged: boolean }) => !e.acknowledged);
  const ackRes = await alertsRoute.POST(new Request("http://localhost/api/alerts", sameOriginInit("POST", {
    action: "ack",
    id: unreadEvent.id,
    instance: "demo",
  })));
  assert.equal(ackRes.status, 200);
  assert.equal((await ackRes.json()).unread, initial.unread - 1);

  const ackAllRes = await alertsRoute.POST(new Request("http://localhost/api/alerts", sameOriginInit("POST", {
    action: "ack_all",
    instance: "demo",
  })));
  assert.equal(ackAllRes.status, 200);
  assert.equal((await ackAllRes.json()).unread, 0);

  const delRes = await alertsRoute.DELETE(new Request("http://localhost/api/alerts?id=rule-test", sameOriginInit("DELETE")));
  assert.equal(delRes.status, 200);
});

test("/api/digest generates report and pushes to webhook on POST", async t => {
  setupDemo(t);
  let sentBody = "";
  t.mock.method(globalThis, "fetch", async (input: unknown, init?: RequestInit) => {
    if (String(input) === "https://hooks.example.test/digest") {
      sentBody = String(init?.body ?? "");
      return new Response("ok", { status: 200 });
    }
    return new Response(null, { status: 503 });
  });

  const getRes = await digestRoute.GET(new Request("http://localhost/api/digest?instance=demo&period=week&offset=0&tzOffset=-480"));
  assert.equal(getRes.status, 200);
  const report = await getRes.json();
  assert.equal(report.instance, "demo");
  assert.equal(report.period, "week");
  assert.ok(report.markdown.length > 20);

  const noUrlRes = await digestRoute.POST(new Request("http://localhost/api/digest", sameOriginInit("POST", {
    instance: "demo",
    period: "week",
  })));
  assert.equal(noUrlRes.status, 400);

  const pushRes = await digestRoute.POST(new Request("http://localhost/api/digest", sameOriginInit("POST", {
    instance: "demo",
    period: "week",
    webhookChannel: "generic",
    webhookUrl: "https://hooks.example.test/digest",
  })));
  assert.equal(pushRes.status, 200);
  assert.match(sentBody, /Mihomo/);
});

test("/api/storage lists stats, executes vacuum/rollup, and streams valid SQLite backup", async t => {
  setupManaged(t);

  const listRes = await storageRoute.GET(new Request("http://localhost/api/storage?instance=all"));
  assert.equal(listRes.status, 200);
  const { items } = await listRes.json();
  assert.equal(items.length, 2);
  assert.equal(items[0].instance, "home");

  const vacRes = await storageRoute.POST(new Request("http://localhost/api/storage", sameOriginInit("POST", {
    action: "vacuum",
    instance: "home",
  })));
  assert.equal(vacRes.status, 200);
  assert.equal((await vacRes.json()).ok, true);

  const rollupRes = await storageRoute.POST(new Request("http://localhost/api/storage", sameOriginInit("POST", {
    action: "rollup",
    instance: "home",
  })));
  assert.equal(rollupRes.status, 200);
  assert.equal((await rollupRes.json()).ok, true);

  const backupAllRes = await storageRoute.GET(new Request("http://localhost/api/storage?instance=all&action=backup"));
  assert.equal(backupAllRes.status, 400);

  const backupRes = await storageRoute.GET(new Request("http://localhost/api/storage?instance=home&action=backup"));
  assert.equal(backupRes.status, 200);
  assert.equal(backupRes.headers.get("content-type"), "application/x-sqlite3");
  assert.match(backupRes.headers.get("content-disposition")!, /mihomo-home-.*\.sqlite/);
  const buf = new Uint8Array(await backupRes.arrayBuffer());
  assert.equal(new TextDecoder().decode(buf.slice(0, 15)), "SQLite format 3");
});

test("manual rollup honors the reviewed range even if confirmation crosses a minute", async t => {
  const { sources } = setupManaged(t);
  const now = Date.parse("2026-12-26T12:00:00+08:00");
  const minute = Math.floor(now / 60000);
  const plan = sources.storage("home", now)![0].manualRollup;
  assert.equal(plan.beforeMinute, minute + 1 - 7 * 1440);
  assert.equal(plan.retentionBeforeMinute, minute + 1 - 90 * 1440);
  const db = sources.read("home", now)!.database;
  db.prepare("INSERT INTO traffic VALUES (?, 700, 50), (?, 500, 0)").run(plan.beforeMinute - 1, plan.beforeMinute);
  t.mock.method(Date, "now", () => now + 60000);
  const post = (value: unknown) => storageRoute.POST(new Request("http://localhost/api/storage", sameOriginInit("POST", {
    action: "rollup", instance: "home", plan: value,
  })));
  for (const invalid of [null, {}, { ...plan, beforeMinute: minute }, { ...plan, retentionBeforeMinute: minute }]) {
    assert.equal((await post(invalid)).status, 400);
    assert.equal(db.prepare("SELECT count(*) AS n FROM traffic").get()!.n, 2);
  }
  assert.equal((await post(plan)).status, 200);
  assert.equal(db.prepare("SELECT minute FROM traffic").get()!.minute, plan.beforeMinute);
  assert.equal(db.prepare("SELECT down FROM traffic_hourly").get()!.down, 700);
});

test("provider status and unused rules respect independent billing dates across instances", async t => {
  const now = Date.parse("2026-12-26T12:00:00+08:00");
  t.mock.method(Date, "now", () => now);
  const { sources } = setupManaged(t, async input => {
    const url = String(input);
    if (url.endsWith("/providers/proxies")) {
      return Response.json({ providers: { pack: { vehicleType: "HTTP", subscriptionInfo: { Total: 100 } } } });
    }
    if (url.endsWith("/rules")) return Response.json({ rules: [{ type: "GEOSITE", payload: "github", proxy: "JP" }] });
    return new Response(null, { status: 503 });
  });
  const minute = Date.parse("2026-12-06T12:00:00+08:00") / 60000;
  sources.read("office", now)!.database.prepare(
    "INSERT INTO rule_activity VALUES (?, 'GEOSITE', 'github', 'Proxy', 'JP', 'one', 'github.com', 1, 0, 1, ?)",
  ).run(minute, minute * 60000);
  const response = await providersRoute.GET(new Request("http://localhost/api/providers?instance=all&range=billing"));
  const body = await response.json();
  assert.deepEqual(body.providers.map((p: { billingDay: number }) => p.billingDay), [15, 1]);
  assert.equal(body.billingDay, undefined);
  assert.deepEqual(body.unusedRules, []);
});

test("/api/metrics exposes Prometheus exposition format", async t => {
  setupDemo(t);
  const res = metricsRoute.GET();
  assert.equal(res.status, 200);
  assert.match(res.headers.get("content-type")!, /text\/plain; version=0\.0\.4/);
  const text = await res.text();
  assert.match(text, /mihomo_collector_up\{/);
  assert.match(text, /mihomo_collector_traffic_download_bytes_total\{/);
  assert.match(text, /mihomo_collector_alerts_unread\{/);
});
