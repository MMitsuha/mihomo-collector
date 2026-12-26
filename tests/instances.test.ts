import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test, type TestContext } from "node:test";
import { setImmediate } from "node:timers/promises";
import { Collectors } from "../lib/collector.ts";
import { loadConfig } from "../lib/config.ts";
import { openStore } from "../lib/database.ts";
import { parseQuery } from "../lib/model.ts";
import { dashboardReport } from "../lib/reader.ts";

const home = { id: "home", endpoint: "http://home.test", secret: "key-home", intervalMs: 1000 };
const office = { id: "office", endpoint: "https://office.test/proxy", secret: "key-office", retentionDays: 1 };

function fixture(t: TestContext) {
  const root = mkdtempSync(join(tmpdir(), "mihomo-test-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const file = join(root, "config.json");
  function configure(instances: unknown[]) {
    writeFileSync(file, JSON.stringify({ dataDir: "db", instances }));
    return loadConfig(root);
  }
  return { root, file, configure };
}

test("configuration is optional, honors legacy settings and prefers config.json", t => {
  const { root, configure } = fixture(t);
  const demo = new Collectors(loadConfig(root));
  assert.equal(demo.ready(), false);
  assert.deepEqual(demo.health(Date.now()), { ready: false, lastSample: null, instances: [] });
  demo.close();

  mkdirSync(join(root, "data"));
  writeFileSync(join(root, "data/settings.json"), JSON.stringify({
    endpoint: "http://HOME.test:80/", interval: 3000, retention: 15, secret: "old",
  }));
  assert.deepEqual(loadConfig(root).instances, [{
    id: "default", name: "默认实例", endpoint: home.endpoint, secret: "old", intervalMs: 3000, retentionDays: 15,
  }]);
  const config = configure([{ id: "office", endpoint: "https://OFFICE.test:443/proxy///" }]);
  assert.equal(config.dataDir, join(root, "db"));
  assert.deepEqual(config.instances, [{
    id: "office", name: "office", endpoint: office.endpoint, intervalMs: 2000, retentionDays: 90, secret: "",
  }]);
});

test("malformed configuration fails without exposing secrets or starting duplicate collectors", t => {
  const { root, file, configure } = fixture(t);
  writeFileSync(file, '{"secret":"do-not-log",}');
  assert.throws(() => loadConfig(root), (error: Error) => error.message.includes("JSON") && !error.message.includes("do-not-log"));
  assert.throws(() => configure([]), /instances/);
  assert.throws(() => configure([home, { ...office, id: home.id }]), /id 重复/);
  assert.throws(() => configure([home, { ...office, endpoint: "http://HOME.test:80/" }]), /endpoint 重复/);
  for (const invalid of [
    { id: "../db" }, { name: " " }, { secret: "x\ny" }, { intervalMs: 999 }, { retentionDays: 1.5 },
    { endpoint: "http://user:password@test" }, { endpoint: "file:///tmp/file" }, { endpoint: "http://test?key=1" },
  ]) assert.throws(() => configure([{ ...home, ...invalid }]), /instances\[0\]/);
});

test("invalid migration fields are rejected before opening or pruning any store", t => {
  const { root, file, configure } = fixture(t);
  const config = configure([home]);
  const store = openStore(home.endpoint, config.dataDir);
  store.traffic.run(Math.floor(Date.now() / 60000) - 100 * 1440, 30, 40);
  store.database.close();
  const fetch = t.mock.method(globalThis, "fetch", async () => Response.json({}));
  for (const [field, hint] of [["retention", "retentionDays"], ["interval", "intervalMs"], ["retentionsDays", "retentionsDays"]]) {
    assert.throws(() => new Collectors(configure([home, { ...office, [field]: 365 }])), new RegExp(hint));
  }
  writeFileSync(file, JSON.stringify({ dataPath: "db", instances: [home] }));
  assert.throws(() => loadConfig(root), /dataPath/);
  assert.equal(fetch.mock.callCount(), 0);
  const reopened = openStore(home.endpoint, config.dataDir);
  assert.equal(reopened.database.prepare("SELECT sum(down) AS n FROM traffic").get()?.n, 30);
  reopened.database.close();
});

test("parallel controllers keep independent counters, intervals, authorization, history and retention", async t => {
  const { configure } = fixture(t);
  const config = configure([home, office]);
  const now = 100 * 86400000;
  t.mock.timers.enable({ apis: ["Date", "setTimeout"], now });
  for (const instance of config.instances) {
    const store = openStore(instance.endpoint, config.dataDir);
    store.traffic.run(now / 60000 - 2 * 1440, 30, 40);
    store.database.close();
  }
  const requests: [string, string | null][] = [];
  t.mock.method(globalThis, "fetch", async (url: string, init: RequestInit) => {
    requests.push([url, new Headers(init.headers).get("Authorization")]);
    const local = url.startsWith(home.endpoint);
    const download = (local ? 100 : 500) + (Date.now() - now) / (local ? 10 : 100);
    return Response.json({
      downloadTotal: download, uploadTotal: 0,
      connections: [{ id: "same", start: "same", download, upload: 0, chains: [local ? "DIRECT" : "proxy"],
        metadata: { inboundUser: local ? "alice" : "bob", host: "test.example" } }],
    });
  });
  const collectors = new Collectors(config);
  await setImmediate();
  assert.equal(collectors.ready(), true);
  assert.equal(collectors.read("", now)?.instance, home.id);
  assert.equal(collectors.read("unknown", now), undefined);
  assert.deepEqual(requests, [
    ["http://home.test/connections", "Bearer key-home"],
    ["https://office.test/proxy/connections", "Bearer key-office"],
  ]);
  for (const id of [home.id, office.id]) {
    const db = collectors.read(id, now)!.database;
    assert.equal(db.prepare("SELECT sum(down) AS bytes FROM traffic").get()?.bytes, id === home.id ? 30 : 0);
  }
  t.mock.timers.tick(1000);
  await setImmediate();
  assert.equal(requests.length, 3);
  t.mock.timers.tick(1000);
  await setImmediate();
  assert.equal(requests.length, 5);
  for (const [id, bytes, user, node] of [["home", 200, "alice", "DIRECT"], ["office", 20, "bob", "proxy"]] as const) {
    const connection = collectors.liveSnapshot(id, Date.now())!.connections[0];
    assert.equal(connection.start, now);
    assert.equal(connection.durationSec, 2);
    const query = parseQuery(new URLSearchParams({ instance: id }));
    const data = await dashboardReport(collectors.read(query.instance, Date.now())!, query, Date.now());
    assert.equal(data.instance, id);
    assert.equal(data.current.down, bytes);
    assert.deepEqual(data.nodes, [node]);
    assert.deepEqual(data.users.map(row => [row.user, row.down]), [[user, bytes]]);
    assert.doesNotMatch(JSON.stringify(data), /key-home|key-office/);
  }
  assert.equal(collectors.health(Date.now()).ready, true);
  assert.equal(collectors.health(Date.now() + 15001).ready, false);
  collectors.close();
  const reopened = new Collectors(configure([office, { ...home, id: "renamed" }]));
  assert.equal(reopened.read("renamed", Date.now())!.database.prepare("SELECT sum(down) AS bytes FROM traffic").get()?.bytes, 230);
  reopened.close();
});

test("an offline instance retries without delaying a healthy controller or blocking history", async t => {
  t.mock.timers.enable({ apis: ["Date", "setTimeout"], now: 1700000000000 });
  let fail = true;
  t.mock.method(globalThis, "fetch", async (url: string) => {
    if (url.startsWith(office.endpoint) && fail) return new Response(null, { status: 401 });
    return Response.json({ downloadTotal: 10, uploadTotal: 1, connections: null });
  });
  const collectors = new Collectors(fixture(t).configure([home, office]));
  await setImmediate();
  assert.equal(collectors.ready(), true);
  assert.equal(collectors.health(Date.now()).ready, false);
  assert.deepEqual(collectors.read("", Date.now())?.instances.map(item => item.mode), ["live", "offline"]);
  fail = false;
  t.mock.timers.tick(1000);
  await setImmediate();
  assert.equal(collectors.read(home.id, Date.now())?.status.lastSample, Date.now());
  assert.equal(collectors.read(office.id, Date.now())?.status.lastSample, null);
  t.mock.timers.tick(4000);
  await setImmediate();
  assert.equal(collectors.health(Date.now()).ready, true);
  collectors.close();
});

test("rich connection metadata, live speeds, aliases, killConnection and readAll work across instances", async t => {
  const { configure } = fixture(t);
  const config = configure([home, office]);
  const now = 200 * 86400000;
  t.mock.timers.enable({ apis: ["Date", "setTimeout"], now });

  const deletedUrls: string[] = [];
  t.mock.method(globalThis, "fetch", async (url: string, init?: RequestInit) => {
    if (init?.method === "DELETE") {
      deletedUrls.push(url);
      return new Response(null, { status: 204 });
    }
    const isHome = url.startsWith(home.endpoint);
    const elapsedSec = Math.round((Date.now() - now) / 1000);
    const down = isHome ? 1000 + elapsedSec * 2000 : 500 + elapsedSec * 500;
    const up = isHome ? 100 + elapsedSec * 400 : 50 + elapsedSec * 100;
    return Response.json({
      downloadTotal: down,
      uploadTotal: up,
      memory: isHome ? 64_000_000 : 32_000_000,
      connections: [
        {
          id: isHome ? "conn-home-1" : "conn-office-1",
          start: new Date(now - 30_000).toISOString(),
          download: down,
          upload: up,
          chains: isHome ? ["香港 01", "📺 流媒体", "Proxy"] : ["DIRECT", "🎯 全球直连"],
          rule: isHome ? "GEOSITE" : "MATCH",
          rulePayload: isHome ? "youtube" : "",
          metadata: {
            inboundUser: isHome ? "ethan" : "bob",
            sourceIP: isHome ? "192.168.1.10" : "10.0.0.2",
            host: isHome ? "rr1.googlevideo.com" : "example.org",
            network: "tcp",
            destinationPort: "443",
            type: "Mixed",
            process: isHome ? "Chrome" : "curl",
          },
        },
      ],
    });
  });

  const collectors = new Collectors(config);
  t.after(() => collectors.close());
  collectors.meta.upsertAlias({ id: "al-ethan", name: "MacBook Pro", group: "Work", members: ["ethan"] });

  await setImmediate();
  t.mock.timers.tick(1000);
  await setImmediate();
  t.mock.timers.tick(1000);
  await setImmediate();

  // Check rule_activity persisted with rich fields
  const homeDb = collectors.read(home.id, Date.now())!.database;
  const ruleRow = homeDb.prepare("SELECT rule, payload, chain, outbound FROM rule_activity LIMIT 1").get() as Record<string, string>;
  assert.deepEqual({ ...ruleRow }, { rule: "GEOSITE", payload: "youtube", chain: "📺 流媒体 / Proxy", outbound: "香港 01" });

  // Check liveSnapshot on single instance (speeds, aliases, memory, rich fields)
  const homeLive = collectors.liveSnapshot(home.id, Date.now())!;
  assert.equal(homeLive.instance, "home");
  assert.equal(homeLive.memoryBytes, 64_000_000);
  assert.equal(homeLive.downSpeed, 2000);
  assert.equal(homeLive.upSpeed, 400);
  assert.equal(homeLive.connections.length, 1);
  assert.equal(homeLive.connections[0].downSpeed, 2000);
  assert.equal(homeLive.connections[0].upSpeed, 400);
  assert.equal(homeLive.connections[0].aliasName, "MacBook Pro");
  assert.equal(homeLive.connections[0].rule, "GEOSITE");
  assert.equal(homeLive.connections[0].rulePayload, "youtube");
  assert.equal(homeLive.connections[0].chain, "📺 流媒体 / Proxy");
  assert.equal(homeLive.connections[0].process, "Chrome");
  assert.equal(homeLive.connections[0].dstPort, "443");
  assert.equal(homeLive.connections[0].inboundType, "Mixed");
  assert.ok(homeLive.connections[0].durationSec >= 30);

  // Check liveSnapshot("all") merges both instances
  const allLive = collectors.liveSnapshot("all", Date.now())!;
  assert.equal(allLive.instance, "all");
  assert.equal(allLive.totalConnections, 2);
  assert.equal(allLive.downSpeed, 2500);
  assert.equal(allLive.memoryBytes, 96_000_000);
  assert.equal(collectors.liveSnapshot("missing", Date.now()), undefined);

  // Check readAll
  const all = collectors.readAll(Date.now());
  assert.equal(all.instance, "all");
  assert.equal(all.sources.length, 2);
  assert.equal(all.status.mode, "live");
  assert.equal(all.status.memoryBytes, 96_000_000);

  // Check killConnection via single id and via "all"
  const killed = await collectors.killConnection("all", "conn-home-1");
  assert.deepEqual(killed, { ok: true });
  assert.deepEqual(deletedUrls, ["http://home.test/connections/conn-home-1"]);
  assert.equal(collectors.liveSnapshot(home.id, Date.now())!.totalConnections, 0);
});

test("WebSocket transport ingests samples and auto transport falls back to HTTP on socket error", async t => {
  const { configure } = fixture(t);
  const now = 210 * 86400000;
  t.mock.timers.enable({ apis: ["Date", "setTimeout"], now });

  const sockets: Array<{ url: string; listeners: Map<string, Array<(ev: unknown) => void>>; closed: boolean }> = [];
  class FakeWebSocket {
    readonly url: string;
    readonly listeners = new Map<string, Array<(ev: unknown) => void>>();
    closed = false;
    constructor(url: string) {
      this.url = url;
      sockets.push(this);
    }
    addEventListener(type: string, cb: (ev: unknown) => void) {
      const list = this.listeners.get(type) ?? [];
      list.push(cb);
      this.listeners.set(type, list);
    }
    emit(type: string, ev: unknown = {}) {
      for (const cb of this.listeners.get(type) ?? []) cb(ev);
    }
    close() {
      this.closed = true;
    }
  }

  const origWs = globalThis.WebSocket;
  (globalThis as unknown as { WebSocket: unknown }).WebSocket = FakeWebSocket;
  t.after(() => {
    (globalThis as unknown as { WebSocket: unknown }).WebSocket = origWs;
  });

  const httpRequests: string[] = [];
  t.mock.method(globalThis, "fetch", async (url: string) => {
    httpRequests.push(url);
    return Response.json({ downloadTotal: 500, uploadTotal: 50, connections: [] });
  });

  const config = configure([
    { ...home, transport: "ws" },
    { ...office, transport: "auto" },
  ]);
  const collectors = new Collectors(config);
  t.after(() => collectors.close());

  assert.equal(sockets.length, 2);
  assert.equal(sockets[0].url, "ws://home.test/connections?interval=1000&token=key-home");
  assert.equal(sockets[1].url, "wss://office.test/proxy/connections?interval=2000&token=key-office");

  // Emit open + two WS messages on home
  const homeSocket = sockets[0] as unknown as FakeWebSocket;
  homeSocket.emit("open");
  homeSocket.emit("message", {
    data: JSON.stringify({
      downloadTotal: 1000,
      uploadTotal: 200,
      memory: 50_000_000,
      connections: [{ id: "w1", start: new Date(now).toISOString(), download: 1000, upload: 200, chains: ["HK"], metadata: { host: "a.com", sourceIP: "1.1.1.1" } }],
    }),
  });
  t.mock.timers.tick(1000);
  homeSocket.emit("message", {
    data: JSON.stringify({
      downloadTotal: 4000,
      uploadTotal: 500,
      memory: 51_000_000,
      connections: [{ id: "w1", start: new Date(now).toISOString(), download: 4000, upload: 500, chains: ["HK"], metadata: { host: "a.com", sourceIP: "1.1.1.1" } }],
    }),
  });

  assert.equal(collectors.read(home.id, Date.now())!.status.activeTransport, "ws");
  assert.equal(collectors.read(home.id, Date.now())!.status.memoryBytes, 51_000_000);
  assert.equal(collectors.liveSnapshot(home.id, Date.now())!.downSpeed, 3000);

  // Trigger WS error on office ("auto") -> should fall back to HTTP polling
  const officeSocket = sockets[1] as unknown as FakeWebSocket;
  officeSocket.emit("error");
  await setImmediate();
  assert.deepEqual(httpRequests, ["https://office.test/proxy/connections"]);
  assert.equal(collectors.read(office.id, Date.now())!.status.activeTransport, "http");
  assert.equal(collectors.read(office.id, Date.now())!.status.mode, "live");

  // Trigger WS close on home ("ws") -> enters offline and reconnects after backoff
  homeSocket.emit("close");
  assert.equal(collectors.read(home.id, Date.now())!.status.mode, "offline");
  t.mock.timers.tick(2000);
  assert.equal(sockets.length, 3);
  assert.equal(sockets[2].url, "ws://home.test/connections?interval=1000&token=key-home");
});

test("collector evaluates enabled alert rules on poll without touching fetch when none enabled", async t => {
  const { configure } = fixture(t);
  const now = 250 * 86400000;
  t.mock.timers.enable({ apis: ["Date", "setTimeout"], now });

  let users = ["alice"];
  t.mock.method(globalThis, "fetch", async () =>
    Response.json({
      downloadTotal: 100,
      uploadTotal: 10,
      connections: users.map((u, idx) => ({
        id: `c-${idx}`,
        start: "s1",
        download: 50,
        upload: 5,
        chains: ["DIRECT"],
        metadata: { inboundUser: u, sourceIP: `10.0.0.${idx + 1}`, host: "example.com" },
      })),
    }));

  const collectors = new Collectors(configure([home]));
  t.after(() => collectors.close());

  // Enable new_device alert rule before first poll resolves
  collectors.meta.upsertAlertRule({
    id: "live-new-device",
    name: "New Device Alert",
    instance: "home",
    type: "new_device",
    thresholdMB: 0,
    windowMinutes: 60,
    cooldownMinutes: 15,
  });

  // 1st poll seeds alice silently
  await setImmediate();
  await setImmediate();
  assert.equal(collectors.meta.listAlertEvents({ instance: "home" }).length, 0);
  assert.equal(collectors.meta.listKnownDevices("home").length, 1);

  // 2nd poll introduces new device bob -> triggers alert event
  users = ["alice", "bob"];
  t.mock.timers.tick(1000);
  await setImmediate();
  await setImmediate();
  const events = collectors.meta.listAlertEvents({ instance: "home" });
  assert.equal(events.length, 1);
  assert.equal(events[0].type, "new_device");
  assert.match(events[0].title, /bob/);
});

test("providers TTL cache, lazy fetchMemory, rollupAfterDays, storage maintenance and prometheusMetrics", async t => {
  const { root, configure } = fixture(t);
  const now = 300 * 86400000;
  t.mock.timers.enable({ apis: ["Date", "setTimeout"], now });

  const config = configure([{ ...home, rollupAfterDays: 7, billingDay: 15 }]);
  // Pre-seed old traffic (10 days old -> rolled up into hourly, NOT pruned because retentionDays = 90)
  const seeded = openStore(home.endpoint, config.dataDir);
  const oldMin = Math.floor(now / 60000) - 10 * 1440;
  seeded.traffic.run(oldMin, 700, 70);
  seeded.activity.run(oldMin, "alice", "a.com", "10.0.0.1", "TCP", "香港 01", 700, 70, 2, oldMin * 60000);
  seeded.database.close();

  const fetchedPaths: string[] = [];
  t.mock.method(globalThis, "fetch", async (url: string) => {
    fetchedPaths.push(new URL(url).pathname);
    if (url.endsWith("/connections")) {
      return Response.json({
        downloadTotal: 1000,
        uploadTotal: 100,
        connections: [{ id: "c1", start: "s1", download: 1000, upload: 100, chains: ["香港 01"], metadata: { inboundUser: "alice", host: "a.com", sourceIP: "10.0.0.1" } }],
      });
    }
    if (url.endsWith("/providers/proxies")) {
      return Response.json({
        providers: {
          MainSub: {
            name: "MainSub",
            vehicleType: "HTTP",
            updatedAt: "2026-01-01T00:00:00Z",
            subscriptionInfo: { Upload: 100, Download: 900, Total: 10000, Expire: 1900000000 },
            proxies: [{ name: "香港 01", type: "Trojan", alive: true, history: [{ delay: 35 }] }],
          },
        },
      });
    }
    if (url.endsWith("/proxies")) {
      return Response.json({ proxies: { "香港 01": { type: "Trojan", alive: true, history: [{ delay: 35 }] } } });
    }
    if (url.endsWith("/rules")) {
      return Response.json({ rules: [{ type: "DOMAIN-SUFFIX", payload: "openai.com", proxy: "AI" }] });
    }
    if (url.endsWith("/memory")) {
      return new Response('{"inuse":48000000,"oslimit":0}\n', { status: 200 });
    }
    return new Response(null, { status: 404 });
  });

  const collectors = new Collectors(config);
  t.after(() => collectors.close());
  await setImmediate();

  // Startup poll MUST ONLY call /connections!
  assert.deepEqual(fetchedPaths, ["/connections"]);

  // Verify automatic rollupAfterDays=7 rolled oldMin into traffic_hourly
  const statsList = collectors.storage(home.id, now)!;
  assert.equal(statsList.length, 1);
  assert.equal(statsList[0].rollupAfterDays, 7);
  assert.equal(statsList[0].billingDay, 15);
  assert.equal(statsList[0].hourlyTrafficRows, 1);
  assert.equal(statsList[0].hourlyActivityRows, 1);

  // Lazy providers fetch + 60s TTL cache
  const p1 = (await collectors.providers(home.id, now))!;
  assert.equal(p1.providers.length, 1);
  assert.equal(p1.providers[0].name, "MainSub");
  assert.equal(p1.providers[0].avgDelay, 35);
  assert.equal(p1.configuredRules.length, 1);
  assert.equal(p1.billingDay, 15);
  assert.equal(fetchedPaths.filter(p => p === "/rules").length, 1);

  // Second call within 60s uses cache
  await collectors.providers(home.id, now + 30_000);
  assert.equal(fetchedPaths.filter(p => p === "/rules").length, 1);

  // Force refresh bypasses cache
  await collectors.providers(home.id, now + 30_000, true);
  assert.equal(fetchedPaths.filter(p => p === "/rules").length, 2);

  // Lazy memory fetch
  const mem = await collectors.fetchMemory(home.id, now);
  assert.equal(mem, 48_000_000);
  assert.equal(collectors.read(home.id, now)!.status.memoryBytes, 48_000_000);

  // Storage maintenance: vacuum, rollupNow, backup
  assert.equal(collectors.vacuum(home.id).ok, true);
  assert.equal(collectors.rollupNow(home.id, now).ok, true);
  const backupPath = join(root, "backups", "home.sqlite");
  assert.equal(collectors.backup(home.id, backupPath).ok, true);

  // Digest & Prometheus metrics
  const digest = collectors.digest(home.id, "week", 0, now)!;
  assert.equal(digest.instance, home.id);
  assert.match(digest.markdown, /Mihomo 流量周报/);

  const prom = collectors.prometheusMetrics(now);
  for (const metric of [
    "mihomo_collector_up",
    "mihomo_collector_last_sample_timestamp_seconds",
    "mihomo_collector_active_connections",
    "mihomo_collector_memory_bytes",
    "mihomo_collector_traffic_download_bytes_total",
    "mihomo_collector_traffic_upload_bytes_total",
    "mihomo_collector_node_traffic_bytes",
    "mihomo_collector_attribution_coverage_ratio",
    "mihomo_collector_db_size_bytes",
    "mihomo_collector_alerts_unread",
  ]) {
    assert.match(prom, new RegExp(`# TYPE ${metric} `));
  }
  assert.match(prom, /mihomo_collector_memory_bytes\{instance="home",name="home"\} 48000000/);
});

test("demo mode exposes pre-seeded meta, liveSnapshot, providers, digest and prometheusMetrics", async t => {
  const { root } = fixture(t);
  const demo = new Collectors(loadConfig(root));
  t.after(() => demo.close());
  const now = Date.UTC(2026, 2, 18, 12, 0);

  assert.ok(demo.meta.listAliases().length > 0);
  assert.ok(demo.meta.listAlertRules("demo").length > 0);
  assert.ok(demo.meta.countUnreadAlerts("demo") > 0);

  const live = demo.liveSnapshot("", now)!;
  assert.equal(live.instance, "demo");
  assert.ok(live.connections.length > 0);
  assert.ok(live.connections.some(c => Boolean(c.aliasName)));
  assert.deepEqual(await demo.killConnection("demo", "demo-conn-1"), { ok: false, error: "演示模式不支持断开连接。" });

  const prov = (await demo.providers("demo", now))!;
  assert.ok(prov.providers.length >= 2);
  assert.ok(prov.configuredRules.length > 0);
  assert.ok(prov.proxyDailyRateBytes > 0);

  const dig = demo.digest("demo", "week", 0, now)!;
  assert.ok(dig.current.down > 0);
  assert.ok(dig.topUsers.length > 0);
  assert.ok(dig.topRules.length > 0);

  const prom = demo.prometheusMetrics(now);
  assert.match(prom, /mihomo_collector_up\{instance="demo",name="演示数据"\} 1/);
  assert.match(prom, /mihomo_collector_alerts_unread\{instance="demo",name="演示数据"\} 2/);
});
