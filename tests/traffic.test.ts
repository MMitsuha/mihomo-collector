import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test, type TestContext } from "node:test";
import { GET } from "../app/api/traffic/route.ts";
import { Collectors } from "../lib/collector.ts";
import { pageParams, parseQuery } from "../lib/model.ts";

function fixture(t: TestContext) {
  const dataDir = mkdtempSync(join(tmpdir(), "mihomo-route-"));
  t.mock.method(globalThis, "fetch", async () => new Response(null, { status: 503 }));
  const instances = ["home", "office"].map(id => ({
    id, name: id, endpoint: `http://${id}.test`, secret: "private-key", intervalMs: 5000, retentionDays: 90,
  }));
  const sources = new Collectors({ dataDir, managed: true, instances });
  const runtime = globalThis as typeof globalThis & { mihomoCollector?: Collectors };
  runtime.mihomoCollector = sources;
  t.after(() => {
    delete runtime.mihomoCollector;
    sources.close();
    rmSync(dataDir, { recursive: true, force: true });
  });
  for (const { id } of instances) {
    const { database } = sources.read(id, Date.now())!;
    database.prepare("INSERT INTO traffic VALUES (100, ?, ?)").run(id === "home" ? 200 : 100, id === "home" ? 20 : 10);
    database.prepare("INSERT INTO activity VALUES (100, ?, ?, 'ip', 'TCP', 'DIRECT', 10, 5, 1, 6000000)")
      .run("=" + id, id + ".example");
  }
  return sources;
}

function request(params: string) {
  return GET(new Request(`http://localhost/api/traffic?from=100&to=101&${params}`));
}

test("the page and API use the first occurrence of each filter", () => {
  const page = pageParams({ instance: ["office", "home"], view: ["logs", "sites"], node: ["", "DIRECT"] });
  const api = new URLSearchParams("instance=office&instance=home&view=logs&view=sites&node=&node=DIRECT");
  assert.deepEqual(parseQuery(page), parseQuery(api));
});

test("concurrent worker reads and exports remain scoped to each instance", async t => {
  fixture(t);
  const [office, home, csv] = await Promise.all([
    request("instance=office&instance=home&view=logs"), request("instance=home&view=logs"),
    request("instance=office&view=logs&export=csv"),
  ]);
  const first = await office.json();
  assert.equal(first.logs[0].host, "office.example");
  assert.doesNotMatch(JSON.stringify(first), /private-key/);
  assert.equal((await home.json()).logs[0].host, "home.example");
  assert.match(csv.headers.get("content-disposition")!, /mihomo-office-logs/);
  const text = await csv.text();
  assert.match(text, /"'=office"/);
  assert.doesNotMatch(text, /home|private-key/);
  assert.equal((await request("instance=missing")).status, 404);
});

test("settings, live and alerts skip aggregation and reject CSV exports", async t => {
  const sources = fixture(t);
  sources.read("home", Date.now())!.database.exec("DROP TABLE activity");
  for (const view of ["settings", "live", "alerts"]) {
    const data = await (await request(`view=${view}&user=a`)).json();
    assert.equal(data.instances.length, 2);
    assert.deepEqual(data.points, []);
    assert.equal(typeof data.unreadAlerts, "number");
    assert.equal((await request(`view=${view}&export=csv`)).status, 400);
  }
});

test("instance=all aggregates multi-instance reports and CSV exports cleanly", async t => {
  const sources = fixture(t);
  sources.meta.addAlertEvent({
    ruleId: "r1",
    ruleName: "rule",
    instance: "home",
    type: "spike_user",
    severity: "warn",
    title: "Spike",
    detail: "Detail",
  });
  const overviewRes = await request("instance=all&view=overview");
  assert.equal(overviewRes.status, 200);
  const overview = await overviewRes.json();
  assert.equal(overview.instance, "all");
  assert.equal(overview.current.down, 300);
  assert.equal(overview.current.up, 30);
  assert.equal(overview.unreadAlerts, 1);
  assert.equal(overview.instanceShares.length, 2);
  assert.equal(overview.instanceShares[0].id, "home");

  const logsCsvRes = await request("instance=all&view=logs&export=csv");
  assert.equal(logsCsvRes.status, 200);
  assert.match(logsCsvRes.headers.get("content-disposition")!, /mihomo-all-logs/);
  const csvText = await logsCsvRes.text();
  assert.match(csvText, /"home"/);
  assert.match(csvText, /"office"/);
  assert.equal((await request("instance=all&view=live&export=csv")).status, 400);
});

test("read-only report workers apply category and direct filters across files, including CSV", async t => {
  fixture(t);
  const params = "instance=all&view=sites&group=category&search=其他服务&directOnly=true";
  const [result, csv] = await Promise.all([request(params), request(`${params}&export=csv`)]);
  assert.equal(result.status, 200);
  assert.equal(csv.status, 200);
  const data = await result.json();
  assert.equal(data.count, 1);
  assert.equal(data.current.users, 2);
  assert.equal(data.current.down, 20);
  assert.equal(data.sites[0].up, 10);
  const rows = (await csv.text()).trim().split(/\r?\n/);
  assert.equal(rows.length, 2);
  assert.match(rows[1], /其他服务/);
});

test("large exports are rejected without blocking the status endpoint", async t => {
  const sources = fixture(t);
  sources.read("home", Date.now())!.database.exec(`
    WITH RECURSIVE n(i) AS (SELECT 1 UNION ALL SELECT i+1 FROM n WHERE i<50000)
    INSERT INTO activity SELECT 100, 'a', 'site'||i, 'ip', 'TCP', 'proxy', 10, 0, 1, 6000000 FROM n`);
  const exporting = request("view=logs&export=csv");
  const first = await Promise.race([exporting, request("view=settings")]);
  assert.equal(first.status, 200);
  assert.equal((await exporting).status, 413);
});
