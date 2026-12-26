import assert from "node:assert/strict";
import { test } from "node:test";
import { nextQuery } from "../components/filters.ts";
import { nextHeatCell, trendDrilldown, trendLabel } from "../components/trend-interactions.ts";
import { parseQuery } from "../lib/model.ts";
import { report } from "../lib/report.ts";
import { memoryStore } from "./store.ts";

test("trend drilldown keeps the comparison dimension and values in logs", t => {
  const { database, activity } = memoryStore(t);
  activity.run(100, "Ethan", "a.example", "192.0.2.1", "TCP", "HK", 100, 20, 1, 6_000_000);
  activity.run(110, "Alice", "b.example", "192.0.2.2", "TCP", "JP", 200, 10, 1, 6_600_000);

  for (const [view, compare] of [["users", "Ethan,Alice"], ["sites", "a.example,b.example"], ["nodes", "HK,JP"]]) {
    const query = parseQuery(new URLSearchParams({ view, compare }));
    const logs = nextQuery(query, trendDrilldown(query, 100, 10, 120));
    assert.equal(logs.view, "logs");
    assert.equal(logs.sort, "total");
    assert.deepEqual(report(database, logs, 0).series?.map(s => s.total), [120, 0], view);
    assert.equal(logs.breakdown, view);
    assert.equal(logs.compare, compare);
    const next = nextQuery(logs, trendDrilldown(logs, 100, 1, 110));
    assert.equal(next.breakdown, view);
  }
});

test("drilldown from a category search retains the matching traffic in both logs and curves", t => {
  const { database, activity } = memoryStore(t);
  activity.run(100, "Ethan", "youtube.com", "ip", "TCP", "HK", 100, 20, 1, 6_000_000);
  activity.run(100, "Alice", "github.com", "ip", "TCP", "JP", 200, 10, 1, 6_000_000);
  const query = parseQuery(new URLSearchParams("view=sites&group=category&compare=video&search=流媒体视频"));
  const logs = nextQuery(query, trendDrilldown(query, 100, 10, 120));
  const data = report(database, logs, 0);
  assert.deepEqual(data.logs.map(row => row.host), ["youtube.com"]);
  assert.deepEqual(data.series?.map(s => s.total), [120]);
});

test("drilldown respects an explicit dimension, a partial last bucket and ordinary traffic", () => {
  const query = parseQuery(new URLSearchParams("view=overview&breakdown=sites&group=category&compare=video,other"));
  const logs = nextQuery(query, trendDrilldown(query, 110, 10, 113));
  assert.equal(logs.breakdown, "sites");
  assert.equal(logs.group, "category");
  assert.deepEqual([logs.from, logs.to], [110, 113]);
  const plain = parseQuery(new URLSearchParams("view=users"));
  const ordinary = nextQuery(plain, trendDrilldown(plain, 100, 10, 120));
  assert.equal(ordinary.breakdown, "");
});

test("legend identifies users alongside device names without duplicating names or exposing category IDs", () => {
  assert.equal(trendLabel("users", { key: "Ethan", label: "MacBook Pro (Ethan)" }), "MacBook Pro (Ethan)");
  assert.equal(trendLabel("users", { key: "Alice", label: "手机" }), "手机 (Alice)");
  assert.equal(trendLabel("sites", { key: "video", label: "流媒体视频" }), "流媒体视频");
});

test("heatmap arrows change the hour or weekday without wrapping at the edges", () => {
  // Saturday at noon.
  assert.equal(nextHeatCell(132, "ArrowLeft"), 131);
  assert.equal(nextHeatCell(132, "ArrowRight"), 133);
  assert.equal(nextHeatCell(132, "ArrowUp"), 108);
  assert.equal(nextHeatCell(132, "ArrowDown"), 156);
  assert.equal(nextHeatCell(132, "Home"), 120);
  assert.equal(nextHeatCell(132, "End"), 143);
  assert.equal(nextHeatCell(120, "ArrowLeft"), 120);
  assert.equal(nextHeatCell(143, "ArrowRight"), 143);
  assert.equal(nextHeatCell(12, "ArrowUp"), 12);
  assert.equal(nextHeatCell(156, "ArrowDown"), 156);
  assert.equal(nextHeatCell(132, "Tab"), null);
  assert.equal(nextHeatCell(132, "Enter"), null);
});
