import assert from "node:assert/strict";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { test } from "node:test";
import { loadConfig } from "../lib/config.ts";
import { backupStore, openStore, record, rollup, storageStats, vacuumStore, type Sample } from "../lib/database.ts";
import { demoConfiguredRules, demoLiveSnapshot, demoProviders, populateDemo } from "../lib/demo.ts";
import { memoryStore } from "./store.ts";

const minute = 60_000;
const flow = { user: "alice", host: "example.org", ip: "192.0.2.1", network: "TCP", outbound: "DIRECT" };

function sample(down: number, up: number, ...flows: [string, number, number][]): Sample {
  return {
    totals: { down, up },
    flows: new Map(flows.map(([key, down, up]) => [key, { ...flow, down, up }])),
  };
}

test("the first sample sets a baseline, including already open connections", t => {
  const store = memoryStore(t);
  const first = sample(500, 200, ["existing", 100, 50]);
  record(store, first, undefined, minute);
  assert.deepEqual({ ...store.database.prepare("SELECT down, up FROM traffic").get() }, { down: 0, up: 0 });
  assert.equal(store.database.prepare("SELECT count(*) AS n FROM activity").get()?.n, 0);

  record(store, sample(530, 211, ["existing", 118, 54]), first, minute + 1000);
  assert.deepEqual({ ...store.database.prepare("SELECT down, up FROM traffic").get() }, { down: 30, up: 11 });
  assert.deepEqual({ ...store.database.prepare("SELECT down, up, hits FROM activity").get() },
    { down: 18, up: 4, hits: 0 });
});

test("connections sharing a minute and destination merge without recounting unchanged samples", t => {
  const store = memoryStore(t);
  const first = sample(15, 6, ["a", 10, 4], ["b", 5, 2]);
  const next = sample(23, 7, ["a", 18, 5], ["b", 5, 2]);
  record(store, first, sample(0, 0), minute);
  record(store, next, first, minute + 1500);
  record(store, next, next, minute + 3000);
  record(store, sample(32, 9, ["a", 27, 7]), next, 2 * minute);

  const rows = store.database.prepare("SELECT minute, down, up, hits, last FROM activity ORDER BY minute").all();
  assert.deepEqual(rows.map(row => ({ ...row })), [
    { minute: 1, down: 23, up: 7, hits: 2, last: minute + 1500 },
    { minute: 2, down: 9, up: 2, hits: 0, last: 2 * minute },
  ]);
});

test("a core restart counts both global directions and connections with a new start time", t => {
  const store = memoryStore(t);
  const previous = sample(500, 20, ['["id","before"]', 100, 10]);
  record(store, sample(12, 25, ['["id","after"]', 8, 15]), previous, minute);
  assert.deepEqual({ ...store.database.prepare("SELECT down, up FROM traffic").get() }, { down: 12, up: 25 });
  assert.deepEqual({ ...store.database.prepare("SELECT down, up, hits FROM activity").get() },
    { down: 8, up: 15, hits: 1 });
});

test("resetting global counters preserves the baseline of a surviving connection", t => {
  const store = memoryStore(t);
  const previous = sample(2000, 100, ["same", 1000, 30]);
  record(store, sample(10, 2, ["same", 1010, 32]), previous, minute);
  assert.deepEqual({ ...store.database.prepare("SELECT down, up FROM traffic").get() }, { down: 10, up: 2 });
  assert.deepEqual({ ...store.database.prepare("SELECT down, up, hits FROM activity").get() },
    { down: 10, up: 2, hits: 0 });
});

test("the demo retains only the last 60 days in both tables", t => {
  const store = memoryStore(t);
  populateDemo(store, 2 * minute, 1);
  const end = 60 * 1440 + 1;
  populateDemo(store, end * minute, end);
  for (const table of ["traffic", "activity", "rule_activity"]) {
    const rows = store.database.prepare(`SELECT DISTINCT minute FROM ${table} ORDER BY minute`).all();
    assert.deepEqual(rows.map(row => row.minute), [2, end]);
  }
});

test("a single flow counter can reset without resetting its peer direction or global totals", t => {
  const store = memoryStore(t);
  record(store, sample(120, 80, ["a", 3, 12]), sample(100, 70, ["a", 28, 9]), minute);
  assert.deepEqual({ ...store.database.prepare("SELECT down, up FROM traffic").get() }, { down: 20, up: 10 });
  assert.deepEqual({ ...store.database.prepare("SELECT down, up, hits FROM activity").get() },
    { down: 3, up: 3, hits: 0 });
});

test("retention drops older minutes from both tables and keeps the cutoff minute", t => {
  const store = memoryStore(t);
  for (const m of [1, 2, 3]) {
    record(store, sample(10, 2, ["a", 10, 2]), sample(0, 0), m * minute, m === 3 ? 2 : undefined);
  }
  for (const table of ["traffic", "activity"]) {
    const rows = store.database.prepare(`SELECT minute FROM ${table} ORDER BY minute`).all();
    assert.deepEqual(rows.map(row => row.minute), [2, 3]);
  }
});

test("failed activity writes roll back totals and the next sample can still commit", t => {
  const store = memoryStore(t);
  const next = sample(10, 2, ["a", 10, 2]);
  store.database.exec("CREATE TRIGGER fail BEFORE INSERT ON activity BEGIN SELECT RAISE(ABORT, 'write failed'); END");
  assert.throws(() => record(store, next, sample(0, 0), minute), /write failed/);
  store.database.exec("DROP TRIGGER fail");
  record(store, next, sample(0, 0), minute);
  assert.deepEqual({ ...store.database.prepare("SELECT down, up FROM traffic").get() }, { down: 10, up: 2 });
});

test("rule_activity records flows with rule or chain and prunes alongside activity", t => {
  const store = memoryStore(t);
  const base: Sample = { totals: { down: 0, up: 0 }, flows: new Map() };
  const s1: Sample = {
    totals: { down: 100, up: 40 },
    flows: new Map([
      ["f1", { ...flow, host: "api.openai.com", outbound: "新加坡 01", rule: "DOMAIN-SUFFIX", rulePayload: "openai.com", chain: "🤖 AI 服务", down: 60, up: 20 }],
      ["f2", { ...flow, host: "plain.example", down: 40, up: 20 }],
    ]),
  };
  const s2: Sample = {
    totals: { down: 150, up: 55 },
    flows: new Map([
      ["f1", { ...flow, host: "api.openai.com", outbound: "新加坡 01", rule: "DOMAIN-SUFFIX", rulePayload: "openai.com", chain: "🤖 AI 服务", down: 90, up: 35 }],
    ]),
  };
  record(store, s1, base, 10 * minute);
  record(store, s2, s1, 10 * minute + 5000);
  const rows = store.database.prepare("SELECT minute, rule, payload, chain, outbound, user, host, down, up, hits, last FROM rule_activity").all();
  assert.deepEqual(rows.map(r => ({ ...r })), [{
    minute: 10,
    rule: "DOMAIN-SUFFIX",
    payload: "openai.com",
    chain: "🤖 AI 服务",
    outbound: "新加坡 01",
    user: "alice",
    host: "api.openai.com",
    down: 90,
    up: 35,
    hits: 1,
    last: 10 * minute + 5000,
  }]);

  // Prune cutoff 11 removes minute 10 from rule_activity too
  record(store, { totals: { down: 160, up: 60 }, flows: new Map() }, s2, 12 * minute, 11);
  assert.equal(store.database.prepare("SELECT count(*) AS n FROM rule_activity").get()?.n, 0);
});

test("rollup aggregates older minutes into hourly tables incrementally and enforces hourly retention", t => {
  const store = memoryStore(t);
  const empty: Sample = { totals: { down: 0, up: 0 }, flows: new Map() };
  const withRule = (d: number, u: number): Sample => ({
    totals: { down: d, up: u },
    flows: new Map([
      ["k1", { ...flow, outbound: "香港 01", rule: "MATCH", rulePayload: "", chain: "🐟 漏网之鱼", down: d, up: u }],
    ]),
  });

  // Hour 1 (minutes 60, 61), Hour 2 (minutes 120, 125), Hour 3 (minute 180)
  record(store, withRule(100, 10), empty, 60 * minute);
  record(store, withRule(200, 20), empty, 61 * minute);
  record(store, withRule(300, 30), empty, 120 * minute);
  record(store, withRule(400, 40), empty, 125 * minute);
  record(store, withRule(500, 50), empty, 180 * minute);

  // First incremental rollup before minute 122 (all of hour 1 + partial hour 2)
  rollup(store.database, 122);
  assert.deepEqual(
    store.database.prepare("SELECT minute FROM traffic ORDER BY minute").all().map(r => r.minute),
    [125, 180],
  );
  assert.deepEqual(
    store.database.prepare("SELECT hour, down, up FROM traffic_hourly ORDER BY hour").all().map(r => ({ ...r })),
    [
      { hour: 1, down: 300, up: 30 },
      { hour: 2, down: 300, up: 30 },
    ],
  );

  // Second rollup before minute 180 merges remaining minute 125 into hour 2 without double counting
  rollup(store.database, 180);
  assert.deepEqual(
    store.database.prepare("SELECT hour, down, up FROM traffic_hourly ORDER BY hour").all().map(r => ({ ...r })),
    [
      { hour: 1, down: 300, up: 30 },
      { hour: 2, down: 700, up: 70 },
    ],
  );
  const hourlyAct = store.database.prepare("SELECT hour, down, up, hits, last FROM activity_hourly ORDER BY hour").all();
  assert.deepEqual(hourlyAct.map(r => ({ ...r })), [
    { hour: 1, down: 300, up: 30, hits: 2, last: 61 * minute },
    { hour: 2, down: 700, up: 70, hits: 2, last: 125 * minute },
  ]);
  const hourlyRule = store.database.prepare("SELECT hour, rule, chain, down, up, hits FROM rule_activity_hourly ORDER BY hour").all();
  assert.deepEqual(hourlyRule.map(r => ({ ...r })), [
    { hour: 1, rule: "MATCH", chain: "🐟 漏网之鱼", down: 300, up: 30, hits: 2 },
    { hour: 2, rule: "MATCH", chain: "🐟 漏网之鱼", down: 700, up: 70, hits: 2 },
  ]);

  // Retention before minute 120 (hour 2) removes hour 1 from all hourly tables
  rollup(store.database, 180, 120);
  for (const table of ["traffic_hourly", "activity_hourly", "rule_activity_hourly"]) {
    const hours = store.database.prepare(`SELECT hour FROM ${table} ORDER BY hour`).all().map(r => r.hour);
    assert.deepEqual(hours, [2]);
  }
});

test("storageStats, vacuumStore and backupStore work on disk-backed databases", t => {
  const dir = mkdtempSync(join(tmpdir(), "mihomo-db-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const store = openStore("http://stats.test", dir);
  t.after(() => store.database.close());

  store.traffic.run(1000, 800, 200);
  store.activity.run(1000, "alice", "github.com", "192.0.2.1", "TCP", "香港 01", 600, 150, 2, 1000 * minute);
  store.ruleActivity.run(1000, "GEOSITE", "github", "🚀 节点选择", "香港 01", "alice", "github.com", 600, 150, 2, 1000 * minute);
  store.traffic.run(200, 100, 0);
  rollup(store.database, 500);

  const stats = storageStats(store.database);
  assert.ok(stats.dbSizeBytes > 0);
  assert.equal(stats.trafficRows, 1);
  assert.equal(stats.activityRows, 1);
  assert.equal(stats.ruleRows, 1);
  assert.equal(stats.hourlyTrafficRows, 1);
  assert.equal(stats.hourlyActivityRows, 0);
  assert.equal(stats.earliestMinute, 180); // hour 3 * 60
  assert.equal(stats.latestMinute, 1000);
  assert.deepEqual(stats.coverage, {
    coreBytes: 1100,
    activityBytes: 750,
    unattributedBytes: 350,
    ratio: 750 / 1100,
  });

  vacuumStore(store.database);
  const backupPath = join(dir, "backups", "snapshot.sqlite");
  backupStore(store.database, backupPath);
  const restored = new DatabaseSync(backupPath, { readOnly: true });
  t.after(() => restored.close());
  assert.equal(restored.prepare("SELECT sum(down) AS n FROM traffic").get()?.n, 800);
  assert.equal(restored.prepare("SELECT count(*) AS n FROM rule_activity").get()?.n, 1);
});

test("demo data includes rule_activity leaks, live snapshot, providers and configured rules", t => {
  const store = memoryStore(t);
  const now = 1_750_000_000_000;
  populateDemo(store, now, Math.floor(now / 60000) - 180);
  const leaks = store.database
    .prepare("SELECT count(*) AS n FROM rule_activity WHERE rule = 'MATCH' AND outbound != 'DIRECT'")
    .get() as { n: number };
  assert.ok(leaks.n > 0);

  const live = demoLiveSnapshot(now);
  assert.equal(live.instance, "demo");
  assert.equal(live.totalConnections, live.connections.length);
  assert.ok(live.connections.length >= 10);
  assert.ok(live.downSpeed > 0);

  const providers = demoProviders(now);
  assert.ok(providers.length >= 2);
  assert.ok(providers.every(p => p.nodeCount === p.proxies.length && p.aliveCount <= p.nodeCount));

  const rules = demoConfiguredRules();
  assert.ok(rules.some(r => r.type === "MATCH"));
  assert.ok(rules.some(r => r.payload === "dropbox.com"));
});

test("config validates optional transport, rollupAfterDays and billingDay without polluting defaults", t => {
  const dir = mkdtempSync(join(tmpdir(), "mihomo-cfg-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const write = (instances: unknown[]) => {
    writeFileSync(join(dir, "config.json"), JSON.stringify({ instances }));
    return loadConfig(dir);
  };

  const full = write([{
    id: "main", endpoint: "http://main.test", transport: "ws", rollupAfterDays: 7, billingDay: 15,
  }]);
  assert.equal(full.instances[0].transport, "ws");
  assert.equal(full.instances[0].rollupAfterDays, 7);
  assert.equal(full.instances[0].billingDay, 15);

  const minimal = write([{ id: "min", endpoint: "http://min.test" }]);
  assert.equal(Object.hasOwn(minimal.instances[0], "transport"), false);
  assert.equal(Object.hasOwn(minimal.instances[0], "rollupAfterDays"), false);
  assert.equal(Object.hasOwn(minimal.instances[0], "billingDay"), false);

  for (const bad of [
    { transport: "grpc" },
    { transport: null },
    { rollupAfterDays: -1 },
    { rollupAfterDays: 1.5 },
    { rollupAfterDays: 4000 },
    { billingDay: 0 },
    { billingDay: 32 },
    { billingDay: "1" },
  ]) {
    assert.throws(() => write([{ id: "bad", endpoint: "http://bad.test", ...bad }]), /instances\[0\]/);
  }
});
