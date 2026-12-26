import assert from "node:assert/strict";
import { test, type TestContext } from "node:test";
import { evaluateAlerts, sendWebhook } from "../lib/alerts.ts";
import { rollup } from "../lib/database.ts";
import { MetaStore } from "../lib/meta.ts";
import { memoryStore } from "./store.ts";

function makeMeta(t: TestContext) {
  const meta = new MetaStore();
  t.after(() => meta.close());
  return meta;
}

test("sendWebhook validates URL and rejects empty or invalid endpoints without fetching", async t => {
  const fetchMock = t.mock.method(globalThis, "fetch", async () => new Response("ok"));
  const empty = await sendWebhook("generic", "   ", "secret", { title: "T", detail: "D" });
  assert.equal(empty.ok, false);
  assert.equal(empty.error, "未配置 Webhook 地址。");

  const invalid = await sendWebhook("generic", "ftp://example.com/hook", "", { title: "T", detail: "D" });
  assert.equal(invalid.ok, false);
  assert.match(invalid.error, /http/);

  const crlf = await sendWebhook("generic", "https://example.com/hook\r\nX: 1", "", { title: "T", detail: "D" });
  assert.equal(crlf.ok, false);
  assert.equal(fetchMock.mock.callCount(), 0);
});

test("sendWebhook formats payloads and headers cleanly for all 7 channels", async t => {
  const calls: Array<{ url: string; method: string; headers: Headers; body: string }> = [];
  t.mock.method(globalThis, "fetch", async (url: string, init?: RequestInit) => {
    calls.push({
      url,
      method: init?.method ?? "GET",
      headers: new Headers(init?.headers),
      body: String(init?.body ?? ""),
    });
    return new Response("ok", { status: 200 });
  });

  // 1. generic
  let res = await sendWebhook("generic", "https://hook.test/gen", "tok-gen", {
    title: "Spike",
    detail: "User exceeded limit",
    severity: "warn",
    instance: "home",
    type: "spike_user",
    markdown: "# MD",
  });
  assert.equal(res.ok, true);
  assert.equal(calls[0].headers.get("Authorization"), "Bearer tok-gen");
  const genBody = JSON.parse(calls[0].body);
  assert.equal(genBody.title, "Spike");
  assert.equal(genBody.detail, "User exceeded limit");
  assert.equal(genBody.severity, "warn");
  assert.equal(genBody.instance, "home");
  assert.equal(genBody.type, "spike_user");
  assert.equal(genBody.markdown, "# MD");
  assert.ok(Date.parse(genBody.timestamp) > 0);

  // 2a. telegram with token as chat_id when URL already has /bot.../sendMessage
  res = await sendWebhook("telegram", "https://api.telegram.org/bot123:abc/sendMessage", "-100999", {
    title: "TG Alert",
    detail: "Detail text",
  });
  assert.equal(res.ok, true);
  assert.deepEqual(JSON.parse(calls[1].body), { chat_id: "-100999", text: "TG Alert\nDetail text" });

  // 2b. telegram with chat_id in URL query param
  res = await sendWebhook("telegram", "https://api.telegram.org/bot123:abc/sendMessage?chat_id=42", "", {
    title: "TG Query",
    detail: "Body",
  });
  assert.equal(res.ok, true);
  assert.deepEqual(JSON.parse(calls[2].body), { chat_id: "42", text: "TG Query\nBody" });

  // 2c. telegram with chat_id: prefix in token
  res = await sendWebhook("telegram", "https://tg.proxy.test/push", "chat_id:888", {
    title: "TG Prefix",
    detail: "Hello",
  });
  assert.equal(res.ok, true);
  assert.deepEqual(JSON.parse(calls[3].body), { chat_id: "888", text: "TG Prefix\nHello" });

  // 3. bark
  res = await sendWebhook("bark", "https://api.day.app/push", "bark-key", {
    title: "Bark Title",
    detail: "Bark Body",
  });
  assert.equal(res.ok, true);
  assert.equal(calls[4].headers.get("Authorization"), "Bearer bark-key");
  assert.deepEqual(JSON.parse(calls[4].body), { title: "Bark Title", body: "Bark Body" });

  // 4. feishu
  res = await sendWebhook("feishu", "https://open.feishu.cn/open-apis/bot/v2/hook/xxx", "", {
    title: "飞书标题",
    detail: "飞书内容",
  });
  assert.equal(res.ok, true);
  assert.deepEqual(JSON.parse(calls[5].body), { msg_type: "text", content: { text: "飞书标题\n飞书内容" } });

  // 5. wecom (uses markdown if given, falls back to bold title + detail)
  res = await sendWebhook("wecom", "https://qyapi.weixin.qq.com/cgi-bin/webhook/send?key=1", "", {
    title: "企微",
    detail: "正文",
  });
  assert.equal(res.ok, true);
  assert.deepEqual(JSON.parse(calls[6].body), { msgtype: "markdown", markdown: { content: "**企微**\n正文" } });

  res = await sendWebhook("wecom", "https://qyapi.weixin.qq.com/cgi-bin/webhook/send?key=1", "", {
    title: "周报",
    detail: "摘要",
    markdown: "# 完整周报",
  });
  assert.equal(res.ok, true);
  assert.deepEqual(JSON.parse(calls[7].body), { msgtype: "markdown", markdown: { content: "# 完整周报" } });

  // 6. discord
  res = await sendWebhook("discord", "https://discord.com/api/webhooks/1/2", "", {
    title: "Discord",
    detail: "Alert body",
  });
  assert.equal(res.ok, true);
  assert.deepEqual(JSON.parse(calls[8].body), { content: "**Discord**\nAlert body" });

  // 7. ntfy (ASCII & Chinese titles)
  res = await sendWebhook("ntfy", "https://ntfy.sh/mihomo", "tk_ntfy", {
    title: "Traffic Alert",
    detail: "Plain body",
  });
  assert.equal(res.ok, true);
  assert.equal(calls[9].headers.get("Title"), "Traffic Alert");
  assert.equal(calls[9].headers.get("Authorization"), "Bearer tk_ntfy");
  assert.equal(calls[9].body, "Plain body");

  res = await sendWebhook("ntfy", "https://ntfy.sh/mihomo", "", {
    title: "流量突增告警",
    detail: "详情正文",
  });
  assert.equal(res.ok, true);
  assert.match(calls[10].headers.get("Title")!, /^=\?UTF-8\?B\?.+\?=$/);
  assert.equal(calls[10].body, "详情正文");
});

test("sendWebhook handles HTTP errors and sanitizes tokens from network failures", async t => {
  t.mock.method(globalThis, "fetch", async () => new Response("server error", { status: 502 }));
  const failedStatus = await sendWebhook("generic", "https://hook.test/x", "super-secret-token", {
    title: "T",
    detail: "D",
  });
  assert.equal(failedStatus.ok, false);
  assert.match(failedStatus.error, /502/);
  assert.doesNotMatch(failedStatus.error, /super-secret-token/);

  t.mock.method(globalThis, "fetch", async () => {
    throw new Error("connect failed for https://api.telegram.org/bot999:TOPSECRET/sendMessage?token=super-secret-token");
  });
  const leaked = await sendWebhook("telegram", "https://api.telegram.org/bot999:TOPSECRET/sendMessage", "super-secret-token", {
    title: "T",
    detail: "D",
  });
  assert.equal(leaked.ok, false);
  assert.doesNotMatch(leaked.error, /TOPSECRET|super-secret-token/);

  t.mock.method(globalThis, "fetch", async () => {
    const err = new Error("timed out");
    err.name = "TimeoutError";
    throw err;
  });
  const timedOut = await sendWebhook("generic", "https://hook.test/x", "tok", { title: "T", detail: "D" });
  assert.equal(timedOut.ok, false);
  assert.match(timedOut.error, /超时/);
});

test("evaluateAlerts handles spike_user, spike_host, spike_proxy, high_upload, cooldown and hourly tables", async t => {
  const store = memoryStore(t);
  const meta = makeMeta(t);
  const now = 5000 * 60000; // minute 5000

  meta.upsertAlias({ id: "al-1", name: "Ethan Mac", group: "Work", members: ["ethan"] });

  // Traffic inside the 60m window (minute 4990) + rolled-up hourly traffic (minute 4920 -> hour 82, inside 120m window)
  store.activity.run(4990, "ethan", "video.example", "10.0.0.1", "TCP", "香港 01", 120_000_000, 30_000_000, 5, now - 600000);
  store.activity.run(4990, "bob", "cdn.example", "10.0.0.2", "TCP", "DIRECT", 300_000_000, 10_000_000, 3, now - 600000);
  store.activity.run(4920, "ethan", "archive.example", "10.0.0.1", "TCP", "新加坡 01", 80_000_000, 40_000_000, 2, now - 4800000);
  rollup(store.database, 4950);

  // Rules
  meta.upsertAlertRule({
    id: "r-user",
    name: "User Spike",
    instance: "home",
    type: "spike_user",
    thresholdMB: 200,
    windowMinutes: 60,
    cooldownMinutes: 30,
  });
  meta.upsertAlertRule({
    id: "r-host",
    name: "Host Spike",
    instance: "home",
    type: "spike_host",
    thresholdMB: 140,
    windowMinutes: 60,
    cooldownMinutes: 30,
  });
  meta.upsertAlertRule({
    id: "r-proxy",
    name: "Proxy Spike",
    instance: "home",
    type: "spike_proxy",
    thresholdMB: 200,
    windowMinutes: 120, // picks up both minute 4990 (150MB) and rolled-up hour 82 (120MB) = 270MB, excluding DIRECT (310MB)
    cooldownMinutes: 30,
  });
  meta.upsertAlertRule({
    id: "r-upload",
    name: "High Upload",
    instance: "home",
    type: "high_upload",
    thresholdMB: 35,
    windowMinutes: 60,
    cooldownMinutes: 30,
  });
  meta.upsertAlertRule({
    id: "r-disabled",
    name: "Disabled",
    instance: "home",
    type: "spike_user",
    enabled: false,
    thresholdMB: 1,
    windowMinutes: 60,
    cooldownMinutes: 1,
  });

  const events = await evaluateAlerts(meta, store.database, {
    instance: "home",
    mode: "live",
    offlineSince: null,
    activeUsers: [],
    now,
  });

  const byRule = new Map(events.map(e => [e.ruleId, e]));
  assert.equal(byRule.has("r-disabled"), false);
  // bob has 310MB > 200MB in last 60m -> warn (< 2x threshold)
  assert.equal(byRule.get("r-user")?.severity, "warn");
  assert.match(byRule.get("r-user")!.title, /bob/);
  // cdn.example has 310MB > 2 * 140MB -> critical
  assert.equal(byRule.get("r-host")?.severity, "critical");
  assert.match(byRule.get("r-host")!.title, /cdn\.example/);
  // proxy total in 120m = 150MB + 120MB = 270MB > 200MB (DIRECT 310MB excluded!)
  assert.equal(byRule.get("r-proxy")?.value, 270);
  // upload total in 60m = 30MB + 10MB = 40MB > 35MB, top uploader is ethan (aliased to Ethan Mac)
  assert.equal(byRule.get("r-upload")?.value, 40);
  assert.match(byRule.get("r-upload")!.detail, /Ethan Mac/);

  // Re-evaluating within cooldownMinutes (30m) must not duplicate alerts
  const duringCooldown = await evaluateAlerts(meta, store.database, {
    instance: "home",
    mode: "live",
    offlineSince: null,
    activeUsers: [],
    now: now + 10 * 60000,
  });
  assert.equal(duringCooldown.length, 0);

  // After cooldown passes (31m later), rules can fire again
  const afterCooldown = await evaluateAlerts(meta, store.database, {
    instance: "home",
    mode: "live",
    offlineSince: null,
    activeUsers: [],
    now: now + 31 * 60000,
  });
  assert.ok(afterCooldown.length >= 3);
});

test("evaluateAlerts new_device skips initial baseline seeding and alerts on subsequent new members", async t => {
  const store = memoryStore(t);
  const meta = makeMeta(t);
  const now = 1_700_000_000_000;

  const webhookCalls: unknown[] = [];
  t.mock.method(globalThis, "fetch", async (_url: string, init?: RequestInit) => {
    webhookCalls.push(JSON.parse(String(init?.body ?? "{}")));
    return new Response("ok", { status: 200 });
  });

  meta.upsertAlertRule({
    id: "r-new",
    name: "New Device",
    instance: "home",
    type: "new_device",
    thresholdMB: 0,
    windowMinutes: 60,
    cooldownMinutes: 15,
    webhookChannel: "generic",
    webhookUrl: "https://hook.test/device",
  });

  // 1st batch: seeds baseline silently without firing
  const first = await evaluateAlerts(meta, store.database, {
    instance: "home",
    mode: "live",
    offlineSince: null,
    activeUsers: [{ user: "alice", ip: "192.168.1.10" }],
    now,
  });
  assert.equal(first.length, 0);
  assert.equal(webhookCalls.length, 0);
  assert.equal(meta.listKnownDevices("home").length, 1);

  // 2nd batch: new device arrives -> fires info event & delivers webhook
  const second = await evaluateAlerts(meta, store.database, {
    instance: "home",
    mode: "live",
    offlineSince: null,
    activeUsers: [
      { user: "alice", ip: "192.168.1.10" },
      { user: "guest-phone", ip: "192.168.1.99" },
    ],
    now: now + 60000,
  });
  assert.equal(second.length, 1);
  assert.equal(second[0].type, "new_device");
  assert.equal(second[0].severity, "info");
  assert.equal(second[0].notified, true);
  assert.equal(second[0].notifyError, "");
  assert.match(second[0].title, /guest-phone/);
  assert.equal(webhookCalls.length, 1);

  // 3rd batch (after cooldown): no new members -> no alert
  const third = await evaluateAlerts(meta, store.database, {
    instance: "home",
    mode: "live",
    offlineSince: null,
    activeUsers: [
      { user: "alice", ip: "192.168.1.10" },
      { user: "guest-phone", ip: "192.168.1.99" },
    ],
    now: now + 20 * 60000,
  });
  assert.equal(third.length, 0);
});

test("evaluateAlerts collector_offline respects offline duration threshold and records webhook failures", async t => {
  const store = memoryStore(t);
  const meta = makeMeta(t);
  const offlineSince = 1_700_000_000_000;

  t.mock.method(globalThis, "fetch", async () => new Response("bad", { status: 500 }));

  // Global rule (instance = "") should evaluate per instance independently
  meta.upsertAlertRule({
    id: "r-off",
    name: "Offline Detector",
    instance: "",
    type: "collector_offline",
    thresholdMB: 0,
    windowMinutes: 5,
    cooldownMinutes: 30,
    webhookChannel: "generic",
    webhookUrl: "https://hook.test/offline",
  });

  // Only 4 minutes offline -> does not fire
  const early = await evaluateAlerts(meta, store.database, {
    instance: "office",
    mode: "offline",
    offlineSince,
    activeUsers: [],
    now: offlineSince + 4 * 60000,
  });
  assert.equal(early.length, 0);

  // 5 minutes offline -> fires critical event and records notifyError
  const fired = await evaluateAlerts(meta, store.database, {
    instance: "office",
    mode: "offline",
    offlineSince,
    activeUsers: [],
    now: offlineSince + 5 * 60000,
  });
  assert.equal(fired.length, 1);
  assert.equal(fired[0].severity, "critical");
  assert.equal(fired[0].notified, false);
  assert.match(fired[0].notifyError, /500/);
  assert.equal(meta.countUnreadAlerts("office"), 1);

  // Another instance ("home") can still fire the same global rule independently
  const otherInstance = await evaluateAlerts(meta, store.database, {
    instance: "home",
    mode: "offline",
    offlineSince,
    activeUsers: [],
    now: offlineSince + 6 * 60000,
  });
  assert.equal(otherInstance.length, 1);
  assert.equal(otherInstance[0].instance, "home");
});
