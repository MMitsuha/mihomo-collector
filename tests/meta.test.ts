import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { MetaStore, openMetaStore, validateWebhookUrl } from "../lib/meta.ts";

test("MetaStore manages device aliases CRUD, deduplication and resolveAliasMap", t => {
  const meta = openMetaStore();
  t.after(() => meta.close());

  const created = meta.upsertAlias({
    name: "MacBook Pro",
    group: "工作",
    icon: "laptop",
    members: ["Ethan", "192.168.1.101", "Ethan", "  "],
  });
  assert.deepEqual(created.members, ["Ethan", "192.168.1.101"]);
  assert.equal(meta.getAlias(created.id)?.name, "MacBook Pro");

  const updated = meta.upsertAlias({
    id: created.id,
    name: "MacBook Pro 16",
    group: "工作",
    icon: "laptop",
    members: ["Ethan", "192.168.1.101", "10.0.0.5"],
  });
  assert.equal(updated.name, "MacBook Pro 16");
  assert.equal(meta.listAliases().length, 1);

  const lookup = meta.resolveAliasMap();
  assert.equal(lookup.get("Ethan")?.id, created.id);
  assert.equal(lookup.get("10.0.0.5")?.name, "MacBook Pro 16");

  assert.throws(() => meta.upsertAlias({ name: " ", members: ["a"] }), /不能为空/);
  assert.throws(() => meta.upsertAlias({ name: "Empty", members: [] }), /至少需要/);
  assert.throws(() => meta.upsertAlias({ id: "../bad", name: "Bad", members: ["a"] }), /ID/);

  assert.equal(meta.deleteAlias(created.id), true);
  assert.equal(meta.deleteAlias(created.id), false);
  assert.equal(meta.resolveAliasMap().size, 0);
});

test("MetaStore manages alert rules and events with filtering, acknowledgement and cooldown lookups", t => {
  const meta = new MetaStore();
  t.after(() => meta.close());

  const globalRule = meta.upsertAlertRule({
    name: "全局用户突增",
    type: "spike_user",
    thresholdMB: 1024,
    windowMinutes: 60,
    cooldownMinutes: 30,
    webhookChannel: "feishu",
    webhookUrl: "https://open.feishu.cn/open-apis/bot/v2/hook/test",
  });
  const homeRule = meta.upsertAlertRule({
    name: "家庭高上传",
    instance: "home",
    type: "high_upload",
    thresholdMB: 500,
    windowMinutes: 30,
    cooldownMinutes: 60,
  });

  // Update preserves createdAt
  const edited = meta.upsertAlertRule({
    id: globalRule.id,
    name: "全局用户突增 v2",
    type: "spike_user",
    thresholdMB: 2048,
  });
  assert.equal(edited.createdAt, globalRule.createdAt);
  assert.equal(edited.thresholdMB, 2048);

  assert.equal(meta.listAlertRules("home").length, 2);
  assert.equal(meta.listAlertRules("office").length, 1);

  assert.throws(() => meta.upsertAlertRule({ name: "x", type: "invalid" as never }), /未知告警类型/);
  assert.throws(() => meta.upsertAlertRule({ name: "x", type: "spike_user", thresholdMB: -1 }), /非负数/);
  assert.throws(() => meta.upsertAlertRule({ name: "x", type: "spike_user", windowMinutes: 0 }), /统计窗口/);
  assert.throws(() => meta.upsertAlertRule({ name: "x", type: "spike_user", webhookUrl: "ftp://bad.test" }), /http/);
  assert.equal(validateWebhookUrl("  https://example.com/hook "), "https://example.com/hook");
  assert.equal(validateWebhookUrl(""), "");

  const e1 = meta.addAlertEvent({
    ruleId: homeRule.id,
    ruleName: homeRule.name,
    instance: "home",
    type: "high_upload",
    severity: "warn",
    title: "高上传告警",
    detail: "上传超标",
    value: 600,
    createdAt: 1000,
  });
  const e2 = meta.addAlertEvent({
    ruleId: globalRule.id,
    ruleName: globalRule.name,
    instance: "office",
    type: "spike_user",
    severity: "critical",
    title: "突增告警",
    detail: "流量超标",
    value: 3000,
    createdAt: 2000,
  });

  assert.equal(meta.countUnreadAlerts(), 2);
  assert.equal(meta.countUnreadAlerts("home"), 1);
  assert.equal(meta.lastAlertEventTime(homeRule.id, "home"), 1000);
  assert.equal(meta.listAlertEvents({ instance: "home" }).length, 1);

  assert.equal(meta.acknowledgeAlertEvent(e1.id), true);
  assert.equal(meta.countUnreadAlerts("home"), 0);
  assert.equal(meta.countUnreadAlerts(), 1);
  assert.equal(meta.acknowledgeAllAlertEvents("office"), 1);
  assert.equal(meta.countUnreadAlerts(), 0);

  assert.equal(meta.pruneAlertEvents(1500), 1);
  assert.deepEqual(meta.listAlertEvents().map(e => e.id), [e2.id]);
  assert.equal(meta.deleteAlertRule(homeRule.id), true);
});

test("MetaStore tracks known devices, instance prefs, disk persistence and idempotent demo seed", t => {
  const dir = mkdtempSync(join(tmpdir(), "mihomo-meta-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));

  const first = new MetaStore(dir);
  assert.deepEqual(first.recordKnownDevicesBatch("home", ["alice", "bob", "alice"], 1000), ["alice", "bob"]);
  assert.deepEqual(first.recordKnownDevicesBatch("home", ["bob", "charlie"], 2000), ["charlie"]);
  assert.equal(first.isKnownDevice("home", "alice"), true);
  assert.equal(first.recordKnownDevice("home", "alice", 3000).isNew, false);
  assert.equal(first.listKnownDevices("home").length, 3);

  const defaultPrefs = first.getInstancePrefs("home", { billingDay: 15 });
  assert.equal(defaultPrefs.billingDay, 15);
  assert.equal(defaultPrefs.digestSchedule, "off");

  const saved = first.setInstancePrefs("home", {
    billingDay: 20,
    digestSchedule: "monthly",
    digestWebhookChannel: "telegram",
    digestWebhookUrl: "https://api.telegram.org/bot123/sendMessage",
    digestWebhookToken: "chat-id-1",
    lastDigestAt: 5000,
  });
  assert.equal(saved.billingDay, 20);
  assert.equal(saved.digestSchedule, "monthly");
  assert.throws(() => first.setInstancePrefs("home", { billingDay: 32 }), /账单日/);
  assert.throws(() => first.setInstancePrefs("home", { digestSchedule: "daily" as never }), /报告周期/);
  first.close();

  // Reopen from disk and verify persistence
  const reopened = new MetaStore(dir);
  t.after(() => reopened.close());
  assert.equal(reopened.getInstancePrefs("home").billingDay, 20);
  assert.equal(reopened.listKnownDevices("home").length, 3);

  // Demo seed on fresh store is idempotent
  const demoMeta = new MetaStore();
  t.after(() => demoMeta.close());
  demoMeta.seedDemoMeta(1_750_000_000_000);
  const aliasCount = demoMeta.listAliases().length;
  const ruleCount = demoMeta.listAlertRules().length;
  const eventCount = demoMeta.listAlertEvents().length;
  assert.ok(aliasCount >= 4);
  assert.ok(ruleCount >= 4);
  assert.ok(eventCount >= 3);
  assert.ok(demoMeta.countUnreadAlerts("demo") >= 1);
  demoMeta.seedDemoMeta(1_750_000_000_000);
  assert.equal(demoMeta.listAliases().length, aliasCount);
  assert.equal(demoMeta.listAlertRules().length, ruleCount);
  assert.equal(demoMeta.listAlertEvents().length, eventCount);
});
