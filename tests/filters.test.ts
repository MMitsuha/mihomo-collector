import assert from "node:assert/strict";
import { test } from "node:test";
import {
  clearFilters, excludeNode, nextQuery, proxyOnly, selectNode, trafficFilter,
} from "../components/filters.ts";
import { exportCsv } from "../lib/csv.ts";
import { rollup } from "../lib/database.ts";
import { parseQuery, type Query } from "../lib/model.ts";
import { report, reportAll } from "../lib/report.ts";
import { memoryStore } from "./store.ts";

function read(params = "") {
  return parseQuery(new URLSearchParams(`from=600&to=720&${params}`));
}

test("category labels, IDs and partial host names use the same scope for totals, charts, tables and CSV", t => {
  const store = memoryStore(t);
  const { database, activity, ruleActivity } = store;
  for (const [minute, host, down] of [[615, "tv.apple.com", 100], [665, "youtube.com", 80], [670, "github.com", 900]] as const) {
    activity.run(minute, "Alice", host, "ip", "TCP", "HK", down, 5, 4, minute * 60000);
    ruleActivity.run(minute, "GEOSITE", host, "Proxy", "HK", "Alice", host, down, 5, 4, minute * 60000);
  }
  rollup(database, 660);
  for (const search of ["流媒体视频", "VIDEO", "流媒", "YOUT", "无此分类"]) {
    const query = read(`view=sites&group=category&breakdown=sites&search=${search}`);
    const expected = search === "无此分类" ? 0 : search === "YOUT" ? 80 : 180;
    const data = report(database, query, 0);
    assert.equal(data.current.down, expected, search);
    assert.equal(data.current.hits, expected === 180 ? 8 : expected === 80 ? 4 : 0);
    assert.equal(data.sites[0]?.down ?? 0, expected);
    assert.equal(data.categories?.[0]?.down ?? 0, expected);
    assert.equal(data.series?.[0]?.total ?? 0, expected + data.current.up);
    const csv = new TextDecoder().decode(exportCsv(database, query, 0)!);
    assert.doesNotMatch(csv, /开发与代码/);
    assert.equal(csv.includes("流媒体视频"), expected > 0);
    const all = reportAll([{ id: "a", name: "A", database, billingDay: 1 }], query, 0, {});
    assert.equal(all.sites[0]?.down ?? 0, expected);
    assert.equal(all.current.down, expected);
  }
  assert.equal(report(database, read("view=sites&group=category&host=dev&search=流媒体"), 0).count, 0);
});

test("direct category includes all recognized names, exact nodes remain precise, proxy exclusions compose", t => {
  const { database, traffic, activity, ruleActivity } = memoryStore(t);
  for (const [i, node] of ["DIRECT", "直连", "🎯 全球直连", "HK", "JP"].entries()) {
    const down = [10, 80, 10, 10, 40][i];
    const minute = i === 0 ? 605 : 669;
    traffic.run(minute, down, 0);
    activity.run(minute, "user", "host", "ip", "TCP", node, down, 0, 1, minute * 60000);
    ruleActivity.run(minute, "MATCH", "", "chain", node, "user", "host", down, 0, 1, minute * 60000);
  }
  rollup(database, 660);
  const q = read("view=nodes&excludeNode=DIRECT,HK");
  assert.ok(proxyOnly(q));
  const selected = nextQuery(q, selectNode(q, "JP"));
  assert.ok(proxyOnly(selected));
  const toggled = nextQuery(selected, trafficFilter(selected, "proxy", true));
  assert.equal(toggled.node, "JP");
  assert.equal(toggled.excludeNode, "HK");
  const proxyOff = nextQuery(q, trafficFilter(q, "proxy", true));
  assert.equal(proxyOff.excludeNode, "HK");
  const proxyOn = nextQuery(proxyOff, trafficFilter(proxyOff, "proxy", true));
  assert.equal(proxyOn.excludeNode, "DIRECT,HK");
  assert.equal(report(database, proxyOn, 0).current.down, 40);
  const direct = nextQuery(q, trafficFilter(q, "direct", true));
  assert.equal(direct.excludeNode, "HK");
  assert.ok(direct.directOnly);
  assert.equal(report(database, direct, 0).current.down, 100);
  const overview = report(database, read("directOnly=true"), 0);
  assert.equal(overview.current.down, 100);
  assert.equal(overview.heatmap!.reduce((sum, x) => sum + x.down, 0), 100);
  assert.equal(overview.points.reduce((sum, x) => sum + x.down, 0), 100);
  assert.equal(report(database, nextQuery(direct, selectNode(direct, "DIRECT")), 0).current.down, 10);
  assert.equal(report(database, nextQuery(direct, excludeNode(direct, "直连")), 0).current.down, 40);
  for (const view of ["logs", "nodes", "rules"] as const) {
    const csv = new TextDecoder().decode(exportCsv(database, { ...direct, view }, 0)!);
    assert.match(csv, /全球直连/);
    assert.doesNotMatch(csv, /"JP"|"HK"/);
  }
});

test("sorting preserves rule searches and a reset clears the filters without changing the time window", t => {
  const { database, ruleActivity } = memoryStore(t);
  for (const name of ["github", "youtube"]) {
    ruleActivity.run(610, "GEOSITE", name, "stream", "HK", "Alice", name + ".com", 90, 5, 3, 610 * 60000);
  }
  const initial = read("view=rules&search=GitHub&excludeNode=DIRECT&excludeUser=Bob");
  const query = nextQuery(initial, { sort: "down" });
  assert.equal(query.search, "GitHub");
  assert.equal(report(database, query, 0).ruleRows?.length, 1);
  const csv = new TextDecoder().decode(exportCsv(database, query, 0)!);
  assert.match(csv, /"github"/);
  assert.doesNotMatch(csv, /youtube/);
  assert.deepEqual(nextQuery(query, clearFilters), read("view=rules&sort=down"));
});

test("per-instance billing scopes follow chart zooms and drilldowns but not custom date selection", () => {
  const billing = parseQuery(new URLSearchParams("range=billing&instance=all"));
  const span = { from: 600, to: 720 };
  const zoom = nextQuery(billing, span);
  assert.ok(zoom.billingScope);
  assert.ok(nextQuery(zoom, { view: "logs", from: 610, to: 620 }).billingScope);
  const custom = nextQuery(billing, { ...span, billingScope: false });
  assert.ok(!nextQuery(custom, { from: 610, to: 620 }).billingScope);
  assert.ok(!nextQuery(zoom, { from: 0, to: 0 }).billingScope);
  const restored: Query = read("range=billing&instance=all&billingScope=true");
  assert.deepEqual(zoom, restored);
});
