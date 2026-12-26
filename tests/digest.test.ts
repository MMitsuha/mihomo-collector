import assert from "node:assert/strict";
import { test, type TestContext } from "node:test";
import { rollup } from "../lib/database.ts";
import { buildDigest, digestWindow } from "../lib/digest.ts";
import { MetaStore } from "../lib/meta.ts";
import { memoryStore } from "./store.ts";

function makeMeta(t: TestContext) {
  const meta = new MetaStore();
  t.after(() => meta.close());
  return meta;
}

test("digestWindow aligns weeks to local Monday 00:00 and handles UTC+8 boundary cleanly", () => {
  // 2026-03-18T12:00:00Z is Wednesday in UTC
  const wedUtc = Date.UTC(2026, 2, 18, 12, 0);
  const cur = digestWindow("week", 0, wedUtc, 0);
  assert.equal(cur.start, Date.UTC(2026, 2, 16, 0, 0) / 60000); // Mon 2026-03-16 00:00 UTC
  assert.equal(cur.end, wedUtc / 60000 + 1);
  assert.equal(cur.prevStart, Date.UTC(2026, 2, 9, 0, 0) / 60000);
  assert.equal(cur.prevEnd, cur.start);

  const prev = digestWindow("week", -1, wedUtc, 0);
  assert.equal(prev.start, Date.UTC(2026, 2, 9, 0, 0) / 60000);
  assert.equal(prev.end, Date.UTC(2026, 2, 16, 0, 0) / 60000);
  assert.equal(prev.end - prev.start, 7 * 1440);
  assert.equal(prev.prevEnd - prev.prevStart, 7 * 1440);

  // Sunday 2026-03-15 17:00 UTC == Monday 2026-03-16 01:00 in UTC+8 (tzOffset = -480)
  const monLocalUtc8 = Date.UTC(2026, 2, 15, 17, 0);
  const utc8 = digestWindow("week", 0, monLocalUtc8, -480);
  assert.equal(utc8.start, Date.UTC(2026, 2, 15, 16, 0) / 60000); // Mon 00:00 UTC+8 = Sun 16:00 UTC
  assert.equal(utc8.end, monLocalUtc8 / 60000 + 1);
  assert.equal(utc8.end - utc8.start, 61);
});

test("digestWindow aligns months to local 1st 00:00 across month lengths and year boundary", () => {
  const mar15 = Date.UTC(2026, 2, 15, 10, 0);
  const cur = digestWindow("month", 0, mar15, 0);
  assert.equal(cur.start, Date.UTC(2026, 2, 1, 0, 0) / 60000);
  assert.equal(cur.end, mar15 / 60000 + 1);
  assert.equal(cur.prevStart, Date.UTC(2026, 1, 1, 0, 0) / 60000);
  assert.equal(cur.prevEnd, cur.start);

  const feb = digestWindow("month", -1, mar15, 0);
  assert.equal(feb.start, Date.UTC(2026, 1, 1, 0, 0) / 60000);
  assert.equal(feb.end, Date.UTC(2026, 2, 1, 0, 0) / 60000);
  assert.equal(feb.end - feb.start, 28 * 1440);
  assert.equal(feb.prevStart, Date.UTC(2026, 0, 1, 0, 0) / 60000);
  assert.equal(feb.prevEnd - feb.prevStart, 31 * 1440);

  // Year boundary: Jan 2026 offset -1 -> Dec 2025
  const jan10 = Date.UTC(2026, 0, 10, 0, 0);
  const dec = digestWindow("month", -1, jan10, 0);
  assert.equal(dec.start, Date.UTC(2025, 11, 1, 0, 0) / 60000);
  assert.equal(dec.end, Date.UTC(2026, 0, 1, 0, 0) / 60000);
  assert.equal(dec.prevStart, Date.UTC(2025, 10, 1, 0, 0) / 60000);
});

test("buildDigest aggregates minute + hourly tables, multiple sources, aliases, root domains, leaks and markdown", t => {
  const s1 = memoryStore(t);
  const s2 = memoryStore(t);
  const meta = makeMeta(t);

  // Target: current week containing Wed 2026-03-18 14:00 UTC (tzOffset = 0)
  const now = Date.UTC(2026, 2, 18, 14, 0);
  const win = digestWindow("week", 0, now, 0);

  const monMin = Date.UTC(2026, 2, 16, 10, 0) / 60000; // will be rolled up to hourly!
  const tueMin = Date.UTC(2026, 2, 17, 21, 15) / 60000; // peak day & peak hour (21:00)
  const prevWeekMin = Date.UTC(2026, 2, 10, 8, 0) / 60000; // previous week

  // Alias merging "ethan" and "192.168.1.10"
  meta.upsertAlias({
    id: "dev-ethan",
    name: "Ethan Laptop",
    group: "工作设备",
    members: ["ethan", "192.168.1.10"],
  });

  // Source 1: previous week + Monday (to be rolled up) + Tuesday
  s1.traffic.run(prevWeekMin, 50_000_000, 10_000_000);
  s1.activity.run(prevWeekMin, "ethan", "github.com", "192.168.1.10", "TCP", "日本 02", 50_000_000, 10_000_000, 4, prevWeekMin * 60000);

  s1.traffic.run(monMin, 100_000_000, 20_000_000);
  s1.activity.run(monMin, "ethan", "rr1---sn.googlevideo.com", "192.168.1.10", "UDP", "香港 01", 100_000_000, 20_000_000, 6, monMin * 60000);
  s1.ruleActivity.run(monMin, "GEOSITE", "youtube", "📺 流媒体", "香港 01", "ethan", "rr1---sn.googlevideo.com", 100_000_000, 20_000_000, 6, monMin * 60000);

  // Roll up Monday + previous week in s1 to test transparent minute + hourly union!
  rollup(s1.database, Date.UTC(2026, 2, 17, 0, 0) / 60000);

  s1.traffic.run(tueMin, 300_000_000, 50_000_000);
  s1.activity.run(tueMin, "192.168.1.10", "rr2---sn.googlevideo.com", "192.168.1.10", "UDP", "香港 01", 200_000_000, 20_000_000, 8, tueMin * 60000);
  s1.activity.run(tueMin, "alice", "upos.bilivideo.com", "192.168.1.11", "TCP", "DIRECT", 100_000_000, 30_000_000, 5, tueMin * 60000);
  s1.ruleActivity.run(tueMin, "MATCH", "", "🐟 漏网之鱼", "香港 01", "192.168.1.10", "rr2---sn.googlevideo.com", 200_000_000, 20_000_000, 8, tueMin * 60000);

  // Source 2: Tuesday traffic on another instance
  s2.traffic.run(tueMin, 80_000_000, 10_000_000);
  s2.activity.run(tueMin, "bob", "api.github.com", "10.0.0.5", "TCP", "新加坡 01", 80_000_000, 10_000_000, 3, tueMin * 60000);
  s2.ruleActivity.run(tueMin, "GEOSITE", "github", "🚀 节点选择", "新加坡 01", "bob", "api.github.com", 80_000_000, 10_000_000, 3, tueMin * 60000);

  // Alerts and known devices inside & outside window
  meta.addAlertEvent({
    ruleId: "r1",
    ruleName: "Spike",
    instance: "home",
    type: "spike_user",
    severity: "warn",
    title: "Alert 1",
    detail: "D1",
    createdAt: tueMin * 60000,
  });
  meta.addAlertEvent({
    ruleId: "r1",
    ruleName: "Spike",
    instance: "home",
    type: "spike_user",
    severity: "warn",
    title: "Old Alert",
    detail: "Old",
    createdAt: prevWeekMin * 60000,
  });
  meta.recordKnownDevicesBatch("home", ["ethan"], prevWeekMin * 60000);
  meta.recordKnownDevicesBatch("home", ["new-ipad"], tueMin * 60000);
  meta.recordKnownDevicesBatch("office", ["bob-phone"], tueMin * 60000);

  const digest = buildDigest(
    [
      { id: "home", name: "家庭", database: s1.database },
      { id: "office", name: "办公室", database: s2.database },
    ],
    meta,
    { instance: "all", instanceName: "全部实例汇总", period: "week", offset: 0, now, tzOffset: 0 },
  );

  assert.equal(digest.start, win.start);
  assert.equal(digest.end, win.end);
  assert.equal(digest.current.down, 480_000_000);
  assert.equal(digest.current.up, 80_000_000);
  assert.equal(digest.current.users, 3); // Ethan Laptop (merged), alice, bob
  assert.equal(digest.current.hits, 22);
  assert.equal(digest.previous.down, 50_000_000);
  assert.equal(digest.previous.up, 10_000_000);

  assert.equal(digest.directBytes, 130_000_000);
  assert.equal(digest.proxyBytes, 430_000_000);

  assert.deepEqual(digest.peakDay, { date: "2026-03-17", bytes: 440_000_000 });
  assert.deepEqual(digest.peakHour, { hour: 21, bytes: 440_000_000 });

  // Top user should be merged alias Ethan Laptop (120MB + 220MB = 340MB)
  assert.equal(digest.topUsers[0].aliasId, "dev-ethan");
  assert.equal(digest.topUsers[0].aliasName, "Ethan Laptop");
  assert.equal(digest.topUsers[0].down + digest.topUsers[0].up, 340_000_000);

  // Top site groups rr1 + rr2 subdomains into googlevideo.com
  assert.equal(digest.topSites[0].host, "googlevideo.com");
  assert.equal(digest.topSites[0].category, "video");
  assert.equal(digest.topSites[0].down + digest.topSites[0].up, 340_000_000);

  // Top node has primary chain from rule_activity and isDirect flag
  assert.equal(digest.topNodes[0].node, "香港 01");
  assert.equal(digest.topNodes[0].group, "🐟 漏网之鱼");
  assert.equal(digest.topNodes[0].isDirect, false);
  const directNode = digest.topNodes.find(n => n.node === "DIRECT");
  assert.equal(directNode?.isDirect, true);

  // Top rule marks MATCH -> proxy as isLeak = true
  assert.equal(digest.topRules[0].rule, "MATCH");
  assert.equal(digest.topRules[0].isLeak, true);

  assert.equal(digest.alertCount, 1);
  assert.deepEqual(digest.newDevices.sort(), ["bob-phone", "new-ipad"]);

  assert.match(digest.markdown, /# Mihomo 流量周报 · 全部实例汇总/);
  assert.match(digest.markdown, /Ethan Laptop/);
  assert.match(digest.markdown, /googlevideo\.com/);
  assert.match(digest.markdown, /疑似漏网/);
  assert.match(digest.markdown, /2026-03-17/);
});
