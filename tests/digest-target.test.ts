import assert from "node:assert/strict";
import { test, type TestContext } from "node:test";
import * as aliases from "../app/api/aliases/route.ts";
import * as digest from "../app/api/digest/route.ts";
import { Collectors } from "../lib/collector.ts";

const savedUrl = "https://first.example.test/saved";
const otherUrl = "https://other.example.test/one-off";

function setup(t: TestContext) {
  const requests: Request[] = [];
  t.mock.method(globalThis, "fetch", async (input: string, init: RequestInit) => {
    requests.push(new Request(input, init));
    return new Response("ok");
  });
  // Empty endpoints and directory keep both traffic and metadata in memory.
  const col = new Collectors({
    dataDir: "",
    managed: true,
    instances: ["first", "second"].map(id => ({
      id, name: id, endpoint: "", secret: "", intervalMs: 60000, retentionDays: 90,
    })),
  });
  const runtime = globalThis as typeof globalThis & { mihomoCollector?: Collectors };
  runtime.mihomoCollector = col;
  t.after(() => {
    delete runtime.mihomoCollector;
    col.close();
  });
  col.meta.setInstancePrefs("first", {
    digestWebhookUrl: savedUrl,
    digestWebhookToken: "first-test-token",
    digestWebhookChannel: "ntfy",
    digestSchedule: "weekly",
  });
  return { meta: col.meta, requests };
}

function post(body: object, route = "digest") {
  return new Request(`http://localhost/api/${route}`, {
    method: "POST",
    headers: { host: "localhost", origin: "http://localhost", "content-type": "application/json" },
    body: JSON.stringify(body),
  });
}

test("aggregate reports never fall back to the first instance or stored all preferences", async t => {
  const { meta, requests } = setup(t);
  const missing = await digest.POST(post({ instance: "all" }));
  assert.equal(missing.status, 400);
  meta.setInstancePrefs("all", { digestWebhookUrl: otherUrl, digestWebhookToken: "other-test-token" });
  for (const fields of [{}, { url: " " }, { webhookUrl: "" }, { webhookUrl: null, url: otherUrl }]) {
    const response = await digest.POST(post({ instance: "all", ...fields }));
    assert.equal(response.status, 400);
    assert.equal((await response.json()).ok, false);
  }
  assert.equal(requests.length, 0);
});

test("an explicit aggregate destination sends only the aggregate, without reusing or writing preferences", async t => {
  const { meta, requests } = setup(t);
  const before = meta.listInstancePrefs();
  const response = await digest.POST(post({
    instance: "all", period: "month", offset: -1, channel: "generic", url: otherUrl,
  }));
  assert.equal(response.status, 200);
  assert.equal(requests.length, 1);
  assert.equal(requests[0].url, otherUrl);
  assert.equal(requests[0].headers.get("authorization"), null);
  const payload = await requests[0].json();
  assert.equal(payload.instance, "all");
  assert.match(payload.title, /月报/);
  assert.deepEqual(meta.listInstancePrefs(), before);
});

test("the aggregate alias list returns no instance preferences and cannot save into the first instance", async t => {
  const { meta } = setup(t);
  const before = meta.listInstancePrefs();
  const response = await aliases.GET(new Request("http://localhost/api/aliases?instance=all"));
  assert.equal(response.status, 200);
  const body = await response.json();
  assert.ok(Array.isArray(body.aliases));
  assert.equal(body.prefs, null);
  const save = await aliases.POST(post({
    action: "prefs", instance: "all", prefs: { digestWebhookUrl: otherUrl },
  }, "aliases"));
  assert.equal(save.status, 400);
  assert.deepEqual(meta.listInstancePrefs(), before);
});

test("a blank or invalid explicit single-instance URL cannot trigger saved delivery", async t => {
  const { requests, meta } = setup(t);
  for (const fields of [
    { webhookUrl: "" }, { url: "   " }, { webhookUrl: null }, { url: false },
    { webhookUrl: null, url: otherUrl }, { webhookUrl: "", url: otherUrl },
  ]) {
    const response = await digest.POST(post({ instance: "first", ...fields }));
    assert.equal(response.status, 400);
    assert.equal((await response.json()).ok, false);
  }
  assert.equal(requests.length, 0);
  assert.equal(meta.getInstancePrefs("first").lastDigestAt, 0);
});

test("omitting a single-instance target uses only that instance's saved settings", async t => {
  const { requests, meta } = setup(t);
  assert.equal((await digest.POST(post({ instance: "second" }))).status, 400);
  const response = await digest.POST(post({ instance: "first" }));
  assert.equal(response.status, 200);
  const { lastDigestAt } = await response.json();
  assert.ok(lastDigestAt > 0);
  assert.equal(meta.getInstancePrefs("first").lastDigestAt, lastDigestAt);
  assert.equal(requests.length, 1);
  assert.equal(requests[0].url, savedUrl);
  assert.equal(requests[0].headers.get("authorization"), "Bearer first-test-token");
  assert.equal(requests[0].headers.get("content-type"), "text/plain; charset=utf-8");
});

test("sending to a draft target must not mark the configured recipient's scheduled report as sent", async t => {
  const { meta, requests } = setup(t);
  const before = meta.getInstancePrefs("first");
  const response = await digest.POST(post({
    instance: "first", period: "week", offset: -1, webhookUrl: otherUrl, webhookChannel: "generic",
  }));
  assert.equal(response.status, 200);
  assert.equal(requests.length, 1);
  assert.deepEqual(meta.getInstancePrefs("first"), before);
});

test("a one-off single-instance target never borrows stored credentials, and legacy fields still work", async t => {
  const { requests } = setup(t);
  assert.equal((await digest.POST(post({ instance: "first", webhookUrl: otherUrl }))).status, 200);
  assert.equal(requests[0].headers.get("authorization"), null);
  assert.equal((await requests[0].json()).instance, "first");
  const legacy = await digest.POST(post({
    instance: "first", channel: "generic", url: otherUrl, token: "one-off-test-token",
  }));
  assert.equal(legacy.status, 200);
  assert.equal(requests[1].headers.get("authorization"), "Bearer one-off-test-token");
  assert.equal((await digest.POST(post({ instance: "first", webhookToken: "" }))).status, 200);
  assert.equal(requests[2].headers.get("authorization"), null);
});

test("a confirmation for a different period cannot send a newly generated report", async t => {
  const { requests } = setup(t);
  const response = await digest.POST(post({ instance: "first", period: "week", expectedStart: 1 }));
  assert.equal(response.status, 409);
  assert.equal(requests.length, 0);
});
