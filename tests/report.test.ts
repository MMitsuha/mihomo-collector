import assert from "node:assert/strict";
import { test, type TestContext } from "node:test";
import { exportCsv } from "../lib/csv.ts";
import { rollup } from "../lib/database.ts";
import { pageSize, parseQuery, type DeviceAlias } from "../lib/model.ts";
import { listRows, mergeReports, report, windowFor } from "../lib/report.ts";
import { memoryStore } from "./store.ts";

function fixture(t: TestContext) {
  const { database, traffic, activity } = memoryStore(t);
  // The global counters also include short-lived connections missed between samples.
  traffic.run(99, 80, 8);
  traffic.run(100, 500, 50);
  traffic.run(102, 999, 99);
  function add(minute: number, user: string, host: string, node: string, down: number) {
    activity.run(minute, user, host, "192.0.2.1", "TCP", node, down, down / 10, 1, minute * 60_000);
  }
  add(99, "alice", "a.example", "DIRECT", 20);
  add(100, "alice", "a.example", "DIRECT", 100);
  add(100, "alice", "a.example", "proxy", 40);
  add(100, "alice", "b.example", "DIRECT", 30);
  add(100, "bob", "a.example", "DIRECT", 60);
  add(102, "alice", "a.example", "outside", 900);
  return (params = "") => report(database, parseQuery(new URLSearchParams("from=100&to=102&" + params)), 0);
}

test("overview uses core traffic, an equal preceding window and zero-filled missing minutes", t => {
  const result = fixture(t)();
  assert.deepEqual(result.current, { down: 500, up: 50, users: 2, sites: 2, records: 4, hits: 4 });
  assert.deepEqual(result.previous, { down: 80, up: 8, users: 1, sites: 1, records: 1, hits: 1 });
  assert.deepEqual(result.points, [
    { minute: 100, down: 500, up: 50, users: 2 },
    { minute: 101, down: 0, up: 0, users: 0 },
  ]);
  assert.deepEqual(result.nodes, ["DIRECT", "proxy"]);
  assert.equal(result.directBytes, 209); // (100+30+60) * 1.1
  assert.equal(result.proxyBytes, 44);   // 40 * 1.1
  assert.equal(result.coverage?.coreBytes, 550);
  assert.equal(result.coverage?.activityBytes, 253);
  assert.equal(result.coverage?.unattributedBytes, 297);
  assert.equal(result.heatmap?.length, 168);
});

test("the node filter applies to both periods, trends and distinct peers in rankings", t => {
  const result = fixture(t)("node=DIRECT");
  assert.deepEqual(result.current, { down: 190, up: 19, users: 2, sites: 2, hits: 3, records: 3 });
  assert.equal(result.previous.down, 20);
  assert.deepEqual(result.points[0], { minute: 100, down: 190, up: 19, users: 2 });
  assert.deepEqual(result.users.map(row => [row.user, row.down, row.peers]), [["alice", 130, 2], ["bob", 60, 1]]);
  assert.deepEqual(result.sites.map(row => [row.host, row.down, row.peers]), [["a.example", 160, 2], ["b.example", 30, 1]]);
});

test("logs intersect user, host, node and case-insensitive search filters", t => {
  const read = fixture(t);
  const query = "view=logs&user=alice&host=a.example&node=DIRECT";
  const result = read(query + "&search=EXAMPLE");
  assert.equal(result.count, 1);
  assert.deepEqual(result.logs.map(row => [row.user, row.host, row.outbound, row.down]),
    [["alice", "a.example", "DIRECT", 100]]);
  assert.equal(result.current.down, 100);
  assert.equal(result.points[0].down, 100);
  assert.equal(read(query + "&search=bob").count, 0);
});

test("paging uses deterministic ordering while exports start at the first matching record", t => {
  const { database, activity } = memoryStore(t);
  for (let i = 0; i <= pageSize; i++) {
    activity.run(100, "alice", "a.example", `192.0.2.${i}`, "TCP", "DIRECT", i, 0, 1, 100 * 60_000);
  }
  const query = parseQuery(new URLSearchParams("view=logs&from=100&to=102&page=2&sort=total&node=DIRECT"));
  const result = report(database, query, 0);
  assert.equal(result.count, pageSize + 1);
  assert.deepEqual(result.logs.map(row => row.down), [0]);
  const exported = listRows(database, query, 0, "logs", 50001);
  assert.equal(exported.length, pageSize + 1);
  assert.equal(exported[0].down, pageSize);
});

test("invalid query options, pages and oversized custom ranges fall back to safe defaults", () => {
  const query = parseQuery(new URLSearchParams("view=constructor&range=bad&sort=toString&page=-3&from=1&to=600000"));
  assert.deepEqual(query, parseQuery(new URLSearchParams()));
});

test("hourly rollup union transparently combines rolled-up hourly data and live minute data", t => {
  const { database, traffic, activity, ruleActivity } = memoryStore(t);
  // Hour 10 = minutes 600..659, Hour 11 = minutes 660..719
  traffic.run(605, 1000, 100);
  traffic.run(670, 500, 50);
  activity.run(605, "alice", "youtube.com", "10.0.0.1", "TCP", "HK-01", 1000, 100, 2, 605 * 60_000);
  activity.run(670, "bob", "github.com", "10.0.0.2", "TCP", "JP-01", 500, 50, 3, 670 * 60_000);
  ruleActivity.run(605, "GEOSITE", "youtube", "流媒体", "HK-01", "alice", "youtube.com", 1000, 100, 2, 605 * 60_000);
  ruleActivity.run(670, "MATCH", "", "漏网之鱼", "JP-01", "bob", "github.com", 500, 50, 3, 670 * 60_000);

  // Roll up everything before minute 660 into hourly tables
  rollup(database, 660);

  const overview = report(database, parseQuery(new URLSearchParams("from=600&to=720&view=overview")), 0);
  assert.equal(overview.current.down, 1500);
  assert.equal(overview.current.up, 150);
  assert.equal(overview.current.users, 2);
  assert.equal(overview.current.sites, 2);
  assert.equal(overview.current.hits, 5);
  assert.deepEqual(overview.nodes, ["HK-01", "JP-01"]);

  const rules = report(database, parseQuery(new URLSearchParams("from=600&to=720&view=rules")), 0);
  assert.equal(rules.ruleRows?.length, 2);
  assert.equal(rules.leakCount, 1);
  assert.equal(rules.leakBytes, 550);
});

test("billing cycle window clamps month length and respects timezone offset", () => {
  // 2026-03-10 10:00 UTC+8 (= 2026-03-10 02:00 UTC)
  const nowMar10 = Date.UTC(2026, 2, 10, 2, 0, 0);
  const query = parseQuery(new URLSearchParams("range=billing&tzOffset=-480"));
  // Billing day 31 clamps to Feb 28 in 2026
  const winClamped = windowFor(query, nowMar10, 31);
  const expectedFeb28Utc = Date.UTC(2026, 1, 28, 0, 0, 0) + (-480) * 60_000;
  assert.equal(winClamped.start, Math.floor(expectedFeb28Utc / 60_000));
  assert.equal(winClamped.end, Math.floor(nowMar10 / 60_000) + 1);

  // Billing day 5 on Mar 10 -> starts Mar 5 00:00 UTC+8
  const winSameMonth = windowFor(query, nowMar10, 5);
  const expectedMar5Utc = Date.UTC(2026, 2, 5, 0, 0, 0) + (-480) * 60_000;
  assert.equal(winSameMonth.start, Math.floor(expectedMar5Utc / 60_000));
});

test("excludeNode, excludeUser, direction, minBytes and rule filters narrow results accurately", t => {
  const { database, activity, ruleActivity } = memoryStore(t);
  activity.run(200, "alice", "upload.example", "10.0.0.1", "TCP", "HK-01", 100, 900, 2, 200 * 60_000);
  activity.run(200, "alice", "direct.example", "10.0.0.1", "TCP", "DIRECT", 5000, 100, 5, 200 * 60_000);
  activity.run(200, "bob", "small.example", "10.0.0.2", "TCP", "HK-01", 50, 10, 1, 200 * 60_000);
  activity.run(200, "carol", "big.example", "10.0.0.3", "TCP", "JP-01", 2000, 100, 4, 200 * 60_000);
  ruleActivity.run(200, "MATCH", "", "漏网之鱼", "HK-01", "alice", "upload.example", 100, 900, 2, 200 * 60_000);
  ruleActivity.run(200, "GEOSITE", "youtube", "流媒体", "JP-01", "carol", "big.example", 2000, 100, 4, 200 * 60_000);

  const proxyOnly = report(database, parseQuery(new URLSearchParams("from=200&to=202&view=logs&excludeNode=DIRECT")), 0);
  assert.equal(proxyOnly.count, 3);
  assert.ok(proxyOnly.logs.every(r => r.outbound !== "DIRECT"));

  const multiExclude = report(database, parseQuery(new URLSearchParams("from=200&to=202&view=logs&excludeNode=DIRECT,JP-01&excludeUser=bob")), 0);
  assert.equal(multiExclude.count, 1);
  assert.equal(multiExclude.logs[0].user, "alice");
  assert.equal(multiExclude.logs[0].host, "upload.example");

  const upGtDown = report(database, parseQuery(new URLSearchParams("from=200&to=202&view=logs&direction=up_gt_down")), 0);
  assert.equal(upGtDown.count, 1);
  assert.equal(upGtDown.logs[0].host, "upload.example");

  const minBytes = report(database, parseQuery(new URLSearchParams("from=200&to=202&view=logs&minBytes=2000")), 0);
  assert.equal(minBytes.count, 2);

  const byRule = report(database, parseQuery(new URLSearchParams("from=200&to=202&view=logs&rule=GEOSITE:youtube")), 0);
  assert.equal(byRule.count, 1);
  assert.equal(byRule.logs[0].host, "big.example");
  assert.equal(byRule.logs[0].rule, "GEOSITE");
  assert.equal(byRule.logs[0].rulePayload, "youtube");

  const byMatch = report(database, parseQuery(new URLSearchParams("from=200&to=202&view=logs&rule=MATCH")), 0);
  assert.equal(byMatch.count, 1);
  assert.equal(byMatch.logs[0].host, "upload.example");
});

test("device aliases merge multiple members into one logical entity and support alias filtering", t => {
  const { database, activity } = memoryStore(t);
  activity.run(300, "192.168.1.10", "github.com", "192.168.1.10", "TCP", "JP-01", 400, 40, 2, 300 * 60_000);
  activity.run(300, "192.168.1.11", "github.com", "192.168.1.11", "TCP", "JP-01", 300, 30, 3, 300 * 60_000);
  activity.run(300, "192.168.1.11", "openai.com", "192.168.1.11", "TCP", "SG-01", 200, 20, 1, 301 * 60_000);
  activity.run(300, "bob", "github.com", "192.168.1.20", "TCP", "DIRECT", 100, 10, 1, 300 * 60_000);

  const aliases: DeviceAlias[] = [
    { id: "dev-mac", name: "MacBook Pro", group: "工作设备", icon: "laptop", members: ["192.168.1.10", "192.168.1.11"], updatedAt: 1 },
  ];

  const usersView = report(database, parseQuery(new URLSearchParams("from=300&to=302&view=users")), 0, { aliases });
  assert.equal(usersView.current.users, 2); // MacBook Pro (merged) + bob
  assert.equal(usersView.count, 2);
  assert.equal(usersView.users.length, 2);
  assert.equal(usersView.users[0].aliasId, "dev-mac");
  assert.equal(usersView.users[0].aliasName, "MacBook Pro");
  assert.equal(usersView.users[0].aliasGroup, "工作设备");
  assert.equal(usersView.users[0].down, 900);
  assert.equal(usersView.users[0].up, 90);
  assert.equal(usersView.users[0].hits, 6);
  assert.equal(usersView.users[0].peers, 2); // github.com + openai.com unioned
  assert.equal(usersView.users[0].ip, "2 个 IP");

  // Filter by alias name or alias id matches both IPs
  const byAliasName = report(database, parseQuery(new URLSearchParams("from=300&to=302&view=logs&user=MacBook+Pro")), 0, { aliases });
  assert.equal(byAliasName.count, 3);
  assert.equal(byAliasName.logs[0].aliasName, "MacBook Pro");

  const byAliasId = report(database, parseQuery(new URLSearchParams("from=300&to=302&view=logs&user=dev-mac")), 0, { aliases });
  assert.equal(byAliasId.count, 3);

  // Exclude by alias removes all members
  const excluded = report(database, parseQuery(new URLSearchParams("from=300&to=302&view=users&excludeUser=MacBook+Pro")), 0, { aliases });
  assert.equal(excluded.users.length, 1);
  assert.equal(excluded.users[0].user, "bob");
});

test("domain grouping aggregates by root domain and service category and computes category breakdown", t => {
  const { database, activity } = memoryStore(t);
  activity.run(400, "alice", "rr3---sn-abc.googlevideo.com", "10.0.0.1", "UDP", "HK-01", 800, 80, 4, 400 * 60_000);
  activity.run(400, "bob", "rr5---sn-xyz.googlevideo.com", "10.0.0.2", "UDP", "HK-01", 400, 40, 2, 400 * 60_000);
  activity.run(400, "alice", "api.openai.com", "10.0.0.1", "TCP", "SG-01", 300, 100, 3, 400 * 60_000);
  activity.run(400, "alice", "api.github.com", "10.0.0.1", "TCP", "JP-01", 200, 50, 2, 400 * 60_000);

  const byRoot = report(database, parseQuery(new URLSearchParams("from=400&to=402&view=sites&group=root")), 0);
  assert.equal(byRoot.count, 3);
  assert.equal(byRoot.sites[0].host, "googlevideo.com");
  assert.equal(byRoot.sites[0].down, 1200);
  assert.equal(byRoot.sites[0].peers, 2); // alice + bob
  assert.equal(byRoot.sites[0].category, "video");
  assert.equal(byRoot.categories?.length, 3);
  assert.equal(byRoot.categories?.[0].category, "video");
  assert.equal(byRoot.categories?.[0].sites, 2);

  const byCategory = report(database, parseQuery(new URLSearchParams("from=400&to=402&view=sites&group=category")), 0);
  assert.equal(byCategory.count, 3);
  assert.equal(byCategory.sites[0].category, "video");
  assert.equal(byCategory.sites[0].down, 1200);
  assert.equal(byCategory.sites[0].peers, 2);
});

test("nodeRows include primary policy group, ruleRows flag MATCH leaks, and series compute breakdown/compare", t => {
  const { database, activity, ruleActivity } = memoryStore(t);
  // 2026-03-02 00:00 UTC is Monday (minute = Date.UTC(2026, 2, 2, 0, 0) / 60000)
  const mon00Utc = Math.floor(Date.UTC(2026, 2, 2, 0, 0) / 60_000);
  activity.run(mon00Utc, "alice", "youtube.com", "10.0.0.1", "TCP", "HK-01", 1000, 100, 2, mon00Utc * 60_000);
  activity.run(mon00Utc + 1, "bob", "random.xyz", "10.0.0.2", "TCP", "JP-02", 600, 60, 1, (mon00Utc + 1) * 60_000);
  activity.run(mon00Utc + 1, "alice", "bilibili.com", "10.0.0.1", "TCP", "DIRECT", 300, 30, 1, (mon00Utc + 1) * 60_000);

  ruleActivity.run(mon00Utc, "GEOSITE", "youtube", "📺 流媒体", "HK-01", "alice", "youtube.com", 1000, 100, 2, mon00Utc * 60_000);
  ruleActivity.run(mon00Utc + 1, "MATCH", "", "🐟 漏网之鱼", "JP-02", "bob", "random.xyz", 600, 60, 1, (mon00Utc + 1) * 60_000);
  ruleActivity.run(mon00Utc + 1, "MATCH", "", "🎯 全球直连", "DIRECT", "alice", "bilibili.com", 300, 30, 1, (mon00Utc + 1) * 60_000);

  const nodesView = report(database, parseQuery(new URLSearchParams(`from=${mon00Utc}&to=${mon00Utc + 2}&view=nodes&breakdown=nodes`)), 0);
  assert.equal(nodesView.nodeRows?.length, 3);
  assert.equal(nodesView.nodeRows?.[0].node, "HK-01");
  assert.equal(nodesView.nodeRows?.[0].group, "📺 流媒体");
  assert.equal(nodesView.nodeRows?.[0].isDirect, false);
  const directRow = nodesView.nodeRows?.find(r => r.node === "DIRECT");
  assert.equal(directRow?.isDirect, true);
  assert.equal(nodesView.series?.length, 3);
  assert.deepEqual(nodesView.series?.[0], { key: "HK-01", label: "HK-01", values: [1100, 0], total: 1100 });

  const rulesView = report(database, parseQuery(new URLSearchParams(`from=${mon00Utc}&to=${mon00Utc + 2}&view=rules`)), 0);
  assert.equal(rulesView.leakCount, 1); // Only MATCH -> JP-02 is a leak, MATCH -> DIRECT is NOT a leak
  assert.equal(rulesView.leakBytes, 660);
  assert.equal(rulesView.ruleRows?.find(r => r.outbound === "JP-02")?.isLeak, true);
  assert.equal(rulesView.ruleRows?.find(r => r.outbound === "DIRECT")?.isLeak, false);

  // Compare two users explicitly
  const compared = report(database, parseQuery(new URLSearchParams(`from=${mon00Utc}&to=${mon00Utc + 2}&view=users&compare=bob,alice`)), 0);
  assert.equal(compared.series?.length, 2);
  assert.deepEqual(compared.series?.map(s => [s.key, s.values]), [
    ["bob", [0, 660]],
    ["alice", [1100, 330]],
  ]);

  // Heatmap in UTC+8 (tzOffset=-480): Monday 00:00 UTC -> Monday 08:00 UTC+8 (day=0, hour=8)
  const overview = report(database, parseQuery(new URLSearchParams(`from=${mon00Utc}&to=${mon00Utc + 2}&view=overview&tzOffset=-480`)), 0);
  const mon8 = overview.heatmap?.find(c => c.day === 0 && c.hour === 8);
  assert.ok(mon8);
  assert.equal(mon8.down + mon8.up, 0); // traffic table empty in this fixture; verify filtered heatmap uses activity
  const filteredOverview = report(
    database,
    parseQuery(new URLSearchParams(`from=${mon00Utc}&to=${mon00Utc + 2}&view=overview&tzOffset=-480&excludeNode=DIRECT`)),
    0,
  );
  const filteredMon8 = filteredOverview.heatmap?.find(c => c.day === 0 && c.hour === 8);
  assert.equal(filteredMon8?.down, 1600);
  assert.equal(filteredMon8?.up, 160);
});

test("mergeReports combines multi-instance reports and populates instanceShares", t => {
  const s1 = memoryStore(t);
  const s2 = memoryStore(t);
  s1.traffic.run(500, 1000, 100);
  s1.activity.run(500, "alice", "youtube.com", "10.0.0.1", "TCP", "HK-01", 1000, 100, 2, 500 * 60_000);
  s1.ruleActivity.run(500, "MATCH", "", "漏网之鱼", "HK-01", "alice", "youtube.com", 1000, 100, 2, 500 * 60_000);

  s2.traffic.run(500, 400, 40);
  s2.activity.run(500, "alice", "youtube.com", "10.0.0.9", "TCP", "DIRECT", 400, 40, 1, 500 * 60_000);
  s2.activity.run(500, "bob", "github.com", "10.0.0.8", "TCP", "HK-01", 200, 20, 1, 500 * 60_000);

  const q = parseQuery(new URLSearchParams("from=500&to=502&view=overview&breakdown=nodes"));
  const r1 = report(s1.database, q, 0);
  const r2 = report(s2.database, q, 0);
  const merged = mergeReports(
    [
      { id: "home", name: "家中", report: r1 },
      { id: "office", name: "办公室", report: r2 },
    ],
    q,
  );

  assert.equal(merged.current.down, 1400);
  assert.equal(merged.current.up, 140);
  assert.equal(merged.points[0].down, 1400);
  assert.deepEqual(merged.nodes, ["DIRECT", "HK-01"]);
  assert.equal(merged.directBytes, 440);
  assert.equal(merged.proxyBytes, 1320);
  assert.equal(merged.leakCount, 1);
  assert.equal(merged.leakBytes, 1100);
  assert.equal(merged.users[0].user, "alice");
  assert.equal(merged.users[0].down, 1400);
  assert.equal(merged.users[0].ip, "2 个 IP");
  assert.deepEqual(merged.instanceShares, [
    { id: "home", name: "家中", down: 1000, up: 100, users: 1, hits: 2 },
    { id: "office", name: "办公室", down: 400, up: 40, users: 2, hits: 2 },
  ]);
});

test("exportCsv supports nodes, rules, root/category sites and rejects live/alerts/settings", t => {
  const { database, activity, ruleActivity } = memoryStore(t);
  activity.run(100, "=alice", "api.github.com", "10.0.0.1", "TCP", "HK-01", 500, 50, 2, 100 * 60_000);
  ruleActivity.run(100, "MATCH", "", "漏网之鱼", "HK-01", "=alice", "api.github.com", 500, 50, 2, 100 * 60_000);

  const nodesCsv = new TextDecoder().decode(exportCsv(database, parseQuery(new URLSearchParams("from=100&to=102&view=nodes")), 0)!);
  assert.match(nodesCsv, /"出站节点"/);
  assert.match(nodesCsv, /"HK-01","漏网之鱼","代理"/);

  const rulesCsv = new TextDecoder().decode(exportCsv(database, parseQuery(new URLSearchParams("from=100&to=102&view=rules")), 0)!);
  assert.match(rulesCsv, /"规则类型"/);
  assert.match(rulesCsv, /"MATCH","","漏网之鱼","HK-01","是"/);

  const rootSitesCsv = new TextDecoder().decode(exportCsv(database, parseQuery(new URLSearchParams("from=100&to=102&view=sites&group=root")), 0)!);
  assert.match(rootSitesCsv, /"主域名"/);
  assert.match(rootSitesCsv, /"github\.com"/);

  const catSitesCsv = new TextDecoder().decode(exportCsv(database, parseQuery(new URLSearchParams("from=100&to=102&view=sites&group=category")), 0)!);
  assert.match(catSitesCsv, /"服务分类"/);
  assert.match(catSitesCsv, /"开发与代码"/);

  for (const view of ["settings", "live", "alerts"]) {
    assert.throws(() => exportCsv(database, parseQuery(new URLSearchParams(`view=${view}`)), 0));
  }
});

test("category host filter applies consistently to series, heatmap, rules and node exports", t => {
  const { database, activity, ruleActivity } = memoryStore(t);
  const minute = 200;
  const last = minute * 60000;
  activity.run(minute, "alice", "www.youtube.com", "10.0.0.1", "TCP", "HK-1", 500, 100, 2, last);
  activity.run(minute, "alice", "api.github.com", "10.0.0.1", "TCP", "JP-1", 900, 200, 3, last);
  ruleActivity.run(minute, "GEOSITE", "youtube", "📺 流媒体", "HK-1", "alice", "www.youtube.com", 500, 100, 2, last);
  ruleActivity.run(minute, "GEOSITE", "github", "🚀 节点选择", "JP-1", "alice", "api.github.com", 900, 200, 3, last);

  const overview = report(database, parseQuery(new URLSearchParams("from=200&to=202&view=overview&group=category&host=video&breakdown=nodes")), 0);
  assert.equal(overview.current.down + overview.current.up, 600);
  assert.equal(overview.series?.reduce((sum, s) => sum + s.total, 0), 600);
  assert.deepEqual(overview.series?.map(s => s.key), ["HK-1"]);
  assert.equal(overview.heatmap?.reduce((sum, c) => sum + c.down + c.up, 0), 600);

  const rulesReport = report(database, parseQuery(new URLSearchParams("from=200&to=202&view=rules&group=category&host=video")), 0);
  assert.equal(rulesReport.ruleRows?.length, 1);
  assert.equal(rulesReport.ruleRows?.[0].payload, "youtube");

  const nodesCsv = new TextDecoder().decode(exportCsv(database, parseQuery(new URLSearchParams("from=200&to=202&view=nodes&group=category&host=video")), 0)!);
  assert.match(nodesCsv, /"HK-1"/);
  assert.doesNotMatch(nodesCsv, /"JP-1"/);
});
