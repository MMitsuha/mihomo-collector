import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test, type TestContext } from "node:test";
import { formatListRowsCsv, MAX_CSV_ROWS } from "../lib/csv.ts";
import { openStore, type Store } from "../lib/database.ts";
import { MetaStore } from "../lib/meta.ts";
import { parseQuery, type Query, type Row, type Status } from "../lib/model.ts";
import { dashboardCsvAll, dashboardReportAll, type AllSource } from "../lib/reader.ts";
import { mergeReports, report } from "../lib/report.ts";

const status: Status = {
  mode: "demo", endpoint: "", hasSecret: false, managed: false, interval: 1000,
  retention: 90, lastSample: null, problem: "", connections: 0,
};
const now = Date.parse("2026-12-26T12:00:00+08:00");
const reset = Date.parse("2026-12-25T00:00:00+08:00") / 60000;

function fixture(t: TestContext, disk = false) {
  const directory = disk ? mkdtempSync(join(tmpdir(), "mihomo-multi-")) : undefined;
  const a = openStore(disk ? "a" : "", directory);
  const b = openStore(disk ? "b" : "", directory);
  t.after(() => {
    a.database.close();
    b.database.close();
    if (directory) rmSync(directory, { recursive: true, force: true });
  });
  const all: AllSource = {
    sources: [
      { id: "a", name: "A", database: a.database, status, billingDay: 1 },
      { id: "b", name: "B", database: b.database, status, billingDay: 25 },
    ],
    status, instance: "all", instances: [],
  };
  return { a, b, all, reversed: { ...all, sources: [...all.sources].reverse() } };
}

function add(store: Store, minute: number, down: number, user = "alice", host = "a.test", ip = "10.0.0.1") {
  store.traffic.run(minute, down, 0);
  store.activity.run(minute, user, host, ip, "TCP", "proxy", down, 0, 1, minute * 60000);
}

function query(params: string) {
  return parseQuery(new URLSearchParams("instance=all&tzOffset=-480&" + params));
}

async function csv(all: AllSource, q: Query) {
  const bytes = await dashboardCsvAll(all, q, now);
  assert.ok(bytes);
  return new TextDecoder().decode(bytes).split("\r\n").slice(1);
}

test("billing points, comparison series, rates and CSV use one grid regardless of source order", async t => {
  const { a, b, all, reversed } = fixture(t);
  add(a, reset - 1, 120);
  add(b, reset - 1, 999, "outside");
  for (let i = 15; i < 30; i++) add(b, reset + i, 60_000);
  const q = query("range=billing&breakdown=users&compare=alice");
  const first = await dashboardReportAll(all, q, now);
  const second = await dashboardReportAll(reversed, q, now);
  assert.equal(second.step, 240);
  assert.deepEqual(first, second);
  assert.equal(first.mixedBillingDays, true);
  assert.equal(first.billingDay, undefined);
  assert.equal(first.current.down, 900_120);
  assert.equal(first.points[0].minute, Date.parse("2026-12-01T00:00:00+08:00") / 60000);
  assert.equal(first.end, now / 60000 + 1);
  assert.ok(first.points.every((point, i) => point.minute === first.points[0].minute + i * first.step));
  const index = first.points.findIndex(p => p.minute === reset);
  assert.equal(first.points[index - 1].down, 120);
  assert.equal(first.points[index].down / (first.step * 60), 62.5);
  assert.deepEqual(first.series?.[0].values, first.points.map(p => p.down));
  assert.equal(first.series?.[0].total, 900_120);
  const rows = await csv(all, q);
  assert.deepEqual(rows, await csv(reversed, q));
  assert.equal(rows.length, first.points.length);
  assert.equal(rows[index], '"2026-12-24T16:00:00.000Z","900000","0","1"');
});

test("billing zoom and drill-down intersect each source cycle even for empty or partial overlaps", async t => {
  const { a, b, all } = fixture(t, true);
  add(a, reset - 1, 20);
  add(b, reset - 1, 500, "outside");
  add(b, reset, 10);
  add(b, reset + 1, 800);
  const q = query(`range=billing&view=logs&billingScope=true&from=${reset - 240}&to=${reset}`);
  const logs = await dashboardReportAll(all, q, now);
  assert.equal(logs.count, 1);
  assert.deepEqual(logs.logs.map(r => [r.instance, r.down]), [["a", 20]]);
  assert.equal(logs.current.down, 20);
  assert.equal((await csv(all, q)).length, 1);
  const zoom = { ...q, view: "overview" as const, to: reset + 1, breakdown: "users" as const, compare: "alice" };
  const report = await dashboardReportAll(all, zoom, now);
  assert.equal(report.current.down, 30);
  assert.equal(report.points.at(-1)?.down, 10);
  assert.equal(report.series?.[0].total, 30);
  assert.equal(report.coverage?.activityBytes, 30);
  assert.equal((await dashboardReportAll(all, { ...q, billingScope: false }, now)).current.down, 520);
});

function rankingFixture(t: TestContext, disk = false) {
  const data = fixture(t, disk);
  for (const [id, store] of [["a", data.a], ["b", data.b]] as const) {
    for (let i = 0; i < 12; i++) {
      add(store, reset, (112 - i) * 1_000_000, id + i, id + i + ".test");
    }
    add(store, reset, 90_000_000, "shared", "shared.test");
  }
  return data;
}

for (const view of ["users", "sites"] as const) {
  test(`global ${view} ranking includes local #13, with stable counts and CSV matching all pages`, async t => {
    const { all, reversed } = rankingFixture(t, view === "sites");
    const q = query(`range=billing&view=${view}&sort=down`);
    const rows: Row[] = [];
    for (const page of [1, 2, 3]) {
      const result = await dashboardReportAll(all, { ...q, page }, now);
      assert.equal(result.count, 25);
      assert.equal(result.current[view], 25);
      assert.equal(result[view].length, page === 3 ? 1 : 12);
      assert.deepEqual(result[view], (await dashboardReportAll(reversed, { ...q, page }, now))[view]);
      rows.push(...result[view]);
    }
    assert.equal(new Set(rows.map(row => row.user || row.host)).size, 25);
    assert.equal(rows[0].user || rows[0].host, view === "users" ? "shared" : "shared.test");
    assert.equal(rows[0].down, 180_000_000);
    assert.equal(rows[0].peers, 1);
    assert.deepEqual(await dashboardCsvAll(reversed, { ...q, page: 3 }, now), formatListRowsCsv(rows, q));
  });
}

test("overview rankings and automatic breakdown choose the global top five before reading their series", async t => {
  const { all, reversed } = rankingFixture(t);
  for (const breakdown of ["users", "sites"] as const) {
    const q = query(`range=billing&breakdown=${breakdown}`);
    const data = await dashboardReportAll(all, q, now);
    const key = breakdown === "users" ? "shared" : "shared.test";
    assert.equal(data[breakdown].length, 5);
    assert.equal(data[breakdown][0].user || data[breakdown][0].host, key);
    assert.equal(data.series?.[0].key, key);
    assert.equal(data.series?.[0].total, 180_000_000);
    assert.deepEqual(data.series, (await dashboardReportAll(reversed, q, now)).series);
  }
});

test("automatic series keep the ranking tie order for equal totals", async t => {
  const { a, b, all } = fixture(t);
  add(a, reset, 25, "Zoe");
  add(b, reset, 25, "alice");
  const data = await dashboardReportAll(all, query("range=billing&breakdown=users"), now);
  assert.deepEqual(data.series?.map(s => s.key), data.users.map(row => row.user));
});

test("aliases, IPs and peers are deduplicated across sources for users, roots and categories", async t => {
  const { a, b, all } = fixture(t);
  const meta = new MetaStore();
  t.after(() => meta.close());
  meta.upsertAlias({ id: "laptop", name: "Laptop", members: ["one", "two"] });
  add(a, reset, 10, "one", "api.github.com", "10.0.0.1");
  add(a, reset, 20, "one", "www.github.com", "10.0.0.2");
  add(b, reset, 30, "two", "api.github.com", "10.0.0.2");
  add(b, reset, 40, "two", "api.github.com", "10.0.0.3");
  for (const view of ["users", "sites&group=root", "sites&group=category"]) {
    const q = query(`range=billing&view=${view}`);
    const data = await dashboardReportAll(all, q, now, meta);
    const rows = q.view === "users" ? data.users : data.sites;
    assert.equal(data.count, 1);
    assert.equal(rows[0].down, 100);
    assert.equal(rows[0].peers, q.view === "users" ? 2 : 1);
    if (q.view === "users") {
      assert.equal(rows[0].aliasId, "laptop");
      assert.equal(rows[0].ip, "3 个 IP");
    }
    assert.deepEqual(await dashboardCsvAll(all, q, now, meta), formatListRowsCsv(rows, q));
  }
});

test("filtered users and sites sort on the merged metric and export in page order", async t => {
  const { a, b, all, reversed } = fixture(t);
  for (const store of [a, b]) {
    for (const [user, down, up, hits, age] of [
      ["download", 100, 0, 1, 3], ["upload", 0, 80, 1, 3], ["total", 70, 70, 1, 3],
      ["hits", 1, 1, 12, 1], ["last", 1, 1, 2, 0],
    ] as const) {
      store.activity.run(reset, user, user + ".test", "", "TCP", "proxy", down, up, hits, now - age);
    }
    store.activity.run(reset, "filtered", "filtered.test", "", "TCP", "DIRECT", 2000, 2000, 99, now);
  }
  for (const view of ["users", "sites"] as const) {
    for (const sort of ["total", "down", "up", "hits", "last"]) {
      const q = query(`view=${view}&sort=${sort}&node=proxy&range=billing`);
      const data = await dashboardReportAll(all, q, now);
      const first = data[view][0];
      assert.equal(data.count, 5);
      assert.equal(first.user || first.host.split(".")[0], sort === "down" ? "download" : sort === "up" ? "upload" : sort);
      assert.deepEqual(await dashboardCsvAll(reversed, q, now), formatListRowsCsv(data[view], q));
    }
  }
});

test("large rule-filtered log exports retain the page IP and network fields", async t => {
  const { a, b, all, reversed } = fixture(t);
  for (const store of [a, b]) {
    for (let i = 0; i < 51; i++) {
      add(store, reset + i, 1);
      store.ruleActivity.run(reset + i, "MATCH", "", "Proxy", "proxy", "alice", "a.test", 1, 0, 1, now);
    }
  }
  const q = query("view=logs&range=billing&rule=MATCH");
  const first = await dashboardReportAll(all, q, now);
  assert.equal(first.count, 102);
  assert.equal(first.logs[0].ip, "10.0.0.1");
  assert.equal(first.logs[0].network, "TCP");
  const rows = await csv(reversed, q);
  assert.equal(rows.length, 102);
  assert.ok(rows.every(row => row.includes('"10.0.0.1","a.test","TCP"')));
});

test("tied log rows have one total order across sources, pages and CSV", async t => {
  const { a, b, all, reversed } = fixture(t, true);
  for (let i = 0; i < 17; i++) {
    for (const store of [a, b]) add(store, reset + i, 1, `user${i}`);
  }
  const q = query("view=logs&range=billing&sort=hits");
  const rows: Row[] = [];
  for (const page of [1, 2, 3]) {
    const data = await dashboardReportAll(all, { ...q, page }, now);
    assert.equal(data.count, 34);
    assert.deepEqual(data.logs, (await dashboardReportAll(reversed, { ...q, page }, now)).logs);
    rows.push(...data.logs);
  }
  assert.equal(new Set(rows.map(r => r.instance + "/" + r.user)).size, 34);
  assert.deepEqual(await dashboardCsvAll(reversed, q, now), formatListRowsCsv(rows, q, true));
});

test("merging independently bucketed reports coarsens both points and series", t => {
  const { a, b, all } = fixture(t);
  add(a, reset + 2, 10);
  add(b, reset + 15, 90);
  const q = query("range=billing&breakdown=nodes&compare=proxy");
  const entries = all.sources.map(({ id, name, database, billingDay }) => ({
    id, name, report: report(database, q, now, { billingDay }),
  }));
  const merged = mergeReports(entries, q);
  const index = merged.points.findIndex(p => p.minute === reset);
  assert.equal(merged.points[index].down, 100);
  assert.equal(merged.series?.[0].values[index], 100);
  assert.equal(merged.points[index + 1].minute, reset + 240);
  assert.deepEqual(merged, mergeReports([...entries].reverse(), q));
});

test("automatic node ranking includes shared nodes and resolves policy group ties consistently", async t => {
  const { a, b, all, reversed } = fixture(t);
  for (const [name, store] of [["a", a], ["b", b]] as const) {
    for (let i = 0; i < 5; i++) {
      store.activity.run(reset, "alice", "a.test", "", "TCP", name + i, 101, 0, 1, now);
    }
    store.activity.run(reset, "alice", "a.test", "", "TCP", "shared", 80, 0, 1, now);
    store.ruleActivity.run(reset, "MATCH", "", name, "shared", "alice", "a.test", 80, 0, 1, now);
  }
  const q = query("range=billing&view=nodes&breakdown=nodes");
  const data = await dashboardReportAll(all, q, now);
  assert.equal(data.series?.[0].key, "shared");
  assert.equal(data.series?.[0].total, 160);
  assert.deepEqual(data.nodeRows, (await dashboardReportAll(reversed, q, now)).nodeRows);
  assert.deepEqual(await csv(all, q), await csv(reversed, q));
});

test("overlapping users are counted once per bucket, including across a partial billing boundary", async t => {
  const { a, b, all } = fixture(t);
  add(a, reset - 1, 20);
  add(a, reset + 1, 30);
  add(b, reset - 1, 100, "outside");
  add(b, reset + 1, 40);
  const q = query(`range=billing&billingScope=true&from=${reset - 2}&to=${reset + 200}&breakdown=sites&group=root`);
  const data = await dashboardReportAll(all, q, now);
  assert.equal(data.step, 5);
  assert.deepEqual(data.points[0], { minute: reset - 2, down: 90, up: 0, users: 1 });
  assert.equal(data.series?.[0].values[0], 90);
  assert.equal(data.current.users, 1);
  assert.match((await csv(all, q))[0], /,"90","0","1"$/);
});

test("overview compares distinct active users on the same basis across both periods", async t => {
  const { a, b, all } = fixture(t);
  for (const store of [a, b]) {
    add(store, reset - 1, 20);
    add(store, reset, 30);
  }
  const data = await dashboardReportAll(all, query(`from=${reset}&to=${reset + 60}`), now);
  assert.equal(data.current.users, 1);
  assert.equal(data.previous.users, 1);
  assert.equal(data.previous.down, 40);
  assert.equal(data.current.down, 60);
});

test("CSV row cap is applied to distinct global results and never limits report pages", async t => {
  const { a, b, all } = fixture(t, true);
  a.database.exec(`WITH RECURSIVE n(i) AS (
    VALUES(1) UNION ALL SELECT i + 1 FROM n WHERE i < ${MAX_CSV_ROWS}
  ) INSERT INTO activity SELECT ${reset}, 'u' || i, 'a.test', '', 'TCP', 'proxy', i, 0, 1, ${now} FROM n`);
  add(b, reset, 1, "extra");
  const q = query("view=users&range=billing&sort=down");
  assert.equal(await dashboardCsvAll(all, q, now), null);
  const last = await dashboardReportAll(all, { ...q, page: 4167 }, now);
  assert.equal(last.count, 50_001);
  assert.equal(last.users.length, 9);
  const bySite = query("view=sites&range=billing");
  assert.equal((await csv(all, bySite)).length, 1);
});
