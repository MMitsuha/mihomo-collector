import { DatabaseSync } from "node:sqlite";
import { createHash } from "node:crypto";
import { mkdirSync, rmSync, statSync } from "node:fs";
import { dirname, join } from "node:path";
import type { Coverage, Row, Traffic } from "./model.ts";

export type SampleFlow = Omit<Row, "hits" | "last" | "peers"> & {
  rule?: string;
  rulePayload?: string;
  chain?: string;
  process?: string;
  dstPort?: string;
  inboundType?: string;
  start?: number;
};

export type Sample = {
  totals: Traffic;
  flows: Map<string, SampleFlow>;
};

export type StoreStorageStats = {
  dbSizeBytes: number;
  walSizeBytes: number;
  trafficRows: number;
  activityRows: number;
  ruleRows: number;
  hourlyTrafficRows: number;
  hourlyActivityRows: number;
  earliestMinute: number | null;
  latestMinute: number | null;
  coverage: Coverage;
};

export function openStore(endpoint: string, directory = join(process.cwd(), "data")) {
  if (endpoint) mkdirSync(directory, { recursive: true, mode: 0o700 });
  const id = createHash("sha256").update(endpoint).digest("hex").slice(0, 16);
  const database = new DatabaseSync(endpoint ? join(directory, `${id}.sqlite`) : ":memory:");
  database.exec(`
    PRAGMA busy_timeout = 5000;
    PRAGMA journal_mode = WAL;
    PRAGMA synchronous = NORMAL;
    CREATE TABLE IF NOT EXISTS traffic (
      minute INTEGER PRIMARY KEY, down INTEGER NOT NULL, up INTEGER NOT NULL
    );
    CREATE TABLE IF NOT EXISTS activity (
      minute INTEGER NOT NULL, user TEXT NOT NULL, host TEXT NOT NULL, ip TEXT NOT NULL,
      network TEXT NOT NULL, outbound TEXT NOT NULL, down INTEGER NOT NULL, up INTEGER NOT NULL,
      hits INTEGER NOT NULL, last INTEGER NOT NULL,
      PRIMARY KEY (minute, user, host, ip, network, outbound)
    ) WITHOUT ROWID;
    CREATE INDEX IF NOT EXISTS by_user ON activity(user, minute);
    CREATE INDEX IF NOT EXISTS by_host ON activity(host, minute);
    CREATE INDEX IF NOT EXISTS by_outbound ON activity(outbound, minute);

    CREATE TABLE IF NOT EXISTS rule_activity (
      minute INTEGER NOT NULL, rule TEXT NOT NULL, payload TEXT NOT NULL, chain TEXT NOT NULL,
      outbound TEXT NOT NULL, user TEXT NOT NULL, host TEXT NOT NULL,
      down INTEGER NOT NULL, up INTEGER NOT NULL, hits INTEGER NOT NULL, last INTEGER NOT NULL,
      PRIMARY KEY (minute, rule, payload, chain, outbound, user, host)
    ) WITHOUT ROWID;
    CREATE INDEX IF NOT EXISTS by_rule ON rule_activity(rule, minute);
    CREATE INDEX IF NOT EXISTS by_rule_outbound ON rule_activity(outbound, minute);
    CREATE INDEX IF NOT EXISTS by_rule_chain ON rule_activity(chain, minute);

    CREATE TABLE IF NOT EXISTS traffic_hourly (
      hour INTEGER PRIMARY KEY, down INTEGER NOT NULL, up INTEGER NOT NULL
    );
    CREATE TABLE IF NOT EXISTS activity_hourly (
      hour INTEGER NOT NULL, user TEXT NOT NULL, host TEXT NOT NULL, ip TEXT NOT NULL,
      network TEXT NOT NULL, outbound TEXT NOT NULL, down INTEGER NOT NULL, up INTEGER NOT NULL,
      hits INTEGER NOT NULL, last INTEGER NOT NULL,
      PRIMARY KEY (hour, user, host, ip, network, outbound)
    ) WITHOUT ROWID;
    CREATE INDEX IF NOT EXISTS by_user_hourly ON activity_hourly(user, hour);
    CREATE INDEX IF NOT EXISTS by_host_hourly ON activity_hourly(host, hour);
    CREATE INDEX IF NOT EXISTS by_outbound_hourly ON activity_hourly(outbound, hour);

    CREATE TABLE IF NOT EXISTS rule_activity_hourly (
      hour INTEGER NOT NULL, rule TEXT NOT NULL, payload TEXT NOT NULL, chain TEXT NOT NULL,
      outbound TEXT NOT NULL, user TEXT NOT NULL, host TEXT NOT NULL,
      down INTEGER NOT NULL, up INTEGER NOT NULL, hits INTEGER NOT NULL, last INTEGER NOT NULL,
      PRIMARY KEY (hour, rule, payload, chain, outbound, user, host)
    ) WITHOUT ROWID;
    CREATE INDEX IF NOT EXISTS by_rule_hourly ON rule_activity_hourly(rule, hour);
  `);
  const traffic = database.prepare(`INSERT INTO traffic VALUES (?, ?, ?)
    ON CONFLICT DO UPDATE SET down=down+excluded.down, up=up+excluded.up`);
  const activity = database.prepare(`INSERT INTO activity VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    ON CONFLICT DO UPDATE SET down=down+excluded.down, up=up+excluded.up, hits=hits+excluded.hits,
    last=max(last, excluded.last)`);
  const ruleActivity = database.prepare(`INSERT INTO rule_activity VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    ON CONFLICT DO UPDATE SET down=down+excluded.down, up=up+excluded.up, hits=hits+excluded.hits,
    last=max(last, excluded.last)`);
  return { database, traffic, activity, ruleActivity };
}

export type Store = ReturnType<typeof openStore>;

function difference(value: number, prior: number) {
  return value < prior ? value : value - prior;
}

export function prune(database: DatabaseSync, before: number) {
  database.prepare("DELETE FROM traffic WHERE minute < ?").run(before);
  database.prepare("DELETE FROM activity WHERE minute < ?").run(before);
  database.prepare("DELETE FROM rule_activity WHERE minute < ?").run(before);
}

export function record(store: Store, sample: Sample, previous: Sample | undefined, now: number, pruneBefore?: number) {
  const minute = Math.floor(now / 60000);
  const { database, traffic, activity, ruleActivity } = store;
  const { down, up } = sample.totals;
  const reset = previous && (down < previous.totals.down || up < previous.totals.up);
  database.exec("BEGIN IMMEDIATE");
  try {
    traffic.run(minute, previous ? reset ? down : down - previous.totals.down : 0,
      previous ? reset ? up : up - previous.totals.up : 0);
    for (const [key, flow] of previous ? sample.flows : []) {
      // Resetting global counters does not necessarily close existing connections.
      const prior = previous?.flows.get(key);
      const download = difference(flow.down, prior?.down ?? 0);
      const upload = difference(flow.up, prior?.up ?? 0);
      if (!prior || download || upload) {
        const hits = prior ? 0 : 1;
        activity.run(minute, flow.user, flow.host, flow.ip, flow.network, flow.outbound, download, upload, hits, now);
        if (flow.rule || flow.chain) {
          ruleActivity.run(
            minute,
            flow.rule || "",
            flow.rulePayload || "",
            flow.chain || "",
            flow.outbound,
            flow.user,
            flow.host,
            download,
            upload,
            hits,
            now,
          );
        }
      }
    }
    if (pruneBefore !== undefined) prune(database, pruneBefore);
    database.exec("COMMIT");
  } catch (error) {
    database.exec("ROLLBACK");
    throw error;
  }
}

export function rollup(database: DatabaseSync, rollupBeforeMinute: number, retentionBeforeMinute?: number) {
  database.exec("BEGIN IMMEDIATE");
  try {
    database.prepare(`
      INSERT INTO traffic_hourly (hour, down, up)
      SELECT CAST(minute / 60 AS INTEGER) AS hour, sum(down), sum(up)
      FROM traffic WHERE minute < ?
      GROUP BY 1
      ON CONFLICT(hour) DO UPDATE SET down = down + excluded.down, up = up + excluded.up
    `).run(rollupBeforeMinute);
    database.prepare("DELETE FROM traffic WHERE minute < ?").run(rollupBeforeMinute);

    database.prepare(`
      INSERT INTO activity_hourly (hour, user, host, ip, network, outbound, down, up, hits, last)
      SELECT CAST(minute / 60 AS INTEGER) AS hour, user, host, ip, network, outbound,
        sum(down), sum(up), sum(hits), max(last)
      FROM activity WHERE minute < ?
      GROUP BY 1, user, host, ip, network, outbound
      ON CONFLICT(hour, user, host, ip, network, outbound) DO UPDATE SET
        down = down + excluded.down, up = up + excluded.up,
        hits = hits + excluded.hits, last = max(last, excluded.last)
    `).run(rollupBeforeMinute);
    database.prepare("DELETE FROM activity WHERE minute < ?").run(rollupBeforeMinute);

    database.prepare(`
      INSERT INTO rule_activity_hourly (hour, rule, payload, chain, outbound, user, host, down, up, hits, last)
      SELECT CAST(minute / 60 AS INTEGER) AS hour, rule, payload, chain, outbound, user, host,
        sum(down), sum(up), sum(hits), max(last)
      FROM rule_activity WHERE minute < ?
      GROUP BY 1, rule, payload, chain, outbound, user, host
      ON CONFLICT(hour, rule, payload, chain, outbound, user, host) DO UPDATE SET
        down = down + excluded.down, up = up + excluded.up,
        hits = hits + excluded.hits, last = max(last, excluded.last)
    `).run(rollupBeforeMinute);
    database.prepare("DELETE FROM rule_activity WHERE minute < ?").run(rollupBeforeMinute);

    if (retentionBeforeMinute !== undefined) {
      const retentionHour = Math.floor(retentionBeforeMinute / 60);
      database.prepare("DELETE FROM traffic_hourly WHERE hour < ?").run(retentionHour);
      database.prepare("DELETE FROM activity_hourly WHERE hour < ?").run(retentionHour);
      database.prepare("DELETE FROM rule_activity_hourly WHERE hour < ?").run(retentionHour);
      if (retentionBeforeMinute > rollupBeforeMinute) {
        prune(database, retentionBeforeMinute);
      }
    }
    database.exec("COMMIT");
  } catch (error) {
    database.exec("ROLLBACK");
    throw error;
  }
}

function fileSize(path: string): number {
  try {
    return statSync(path).size;
  } catch {
    return 0;
  }
}

function tableCount(database: DatabaseSync, table: string): number {
  try {
    const row = database.prepare(`SELECT count(*) AS n FROM ${table}`).get() as { n?: number } | undefined;
    return Number(row?.n ?? 0);
  } catch {
    return 0;
  }
}

function sumBytes(database: DatabaseSync, sql: string, ...args: number[]): number {
  try {
    const row = database.prepare(sql).get(...args) as { total?: number } | undefined;
    return Number(row?.total ?? 0);
  } catch {
    return 0;
  }
}

export function storageStats(database: DatabaseSync, filePath?: string | null): StoreStorageStats {
  const location = filePath !== undefined ? filePath : database.location();
  let dbSizeBytes = 0;
  let walSizeBytes = 0;
  if (location && location !== ":memory:") {
    dbSizeBytes = fileSize(location);
    walSizeBytes = fileSize(`${location}-wal`);
  } else {
    const pageCount = Number((database.prepare("PRAGMA page_count").get() as { page_count?: number } | undefined)?.page_count ?? 0);
    const pageSize = Number((database.prepare("PRAGMA page_size").get() as { page_size?: number } | undefined)?.page_size ?? 0);
    dbSizeBytes = pageCount * pageSize;
  }

  const trafficRows = tableCount(database, "traffic");
  const activityRows = tableCount(database, "activity");
  const ruleRows = tableCount(database, "rule_activity");
  const hourlyTrafficRows = tableCount(database, "traffic_hourly");
  const hourlyActivityRows = tableCount(database, "activity_hourly");

  const minMaxMinute = database.prepare("SELECT min(minute) AS lo, max(minute) AS hi FROM traffic").get() as
    | { lo: number | null; hi: number | null }
    | undefined;
  let minMaxHour: { lo: number | null; hi: number | null } | undefined;
  try {
    minMaxHour = database.prepare("SELECT min(hour) AS lo, max(hour) AS hi FROM traffic_hourly").get() as
      | { lo: number | null; hi: number | null }
      | undefined;
  } catch {
    minMaxHour = undefined;
  }

  const earliestCandidates: number[] = [];
  if (minMaxMinute?.lo !== null && minMaxMinute?.lo !== undefined) earliestCandidates.push(Number(minMaxMinute.lo));
  if (minMaxHour?.lo !== null && minMaxHour?.lo !== undefined) earliestCandidates.push(Number(minMaxHour.lo) * 60);
  const earliestMinute = earliestCandidates.length ? Math.min(...earliestCandidates) : null;

  const latestCandidates: number[] = [];
  if (minMaxMinute?.hi !== null && minMaxMinute?.hi !== undefined) latestCandidates.push(Number(minMaxMinute.hi));
  if (minMaxHour?.hi !== null && minMaxHour?.hi !== undefined) latestCandidates.push(Number(minMaxHour.hi) * 60 + 59);
  const latestMinute = latestCandidates.length ? Math.max(...latestCandidates) : null;

  const endMinute = latestMinute !== null ? latestMinute + 1 : Math.floor(Date.now() / 60000) + 1;
  const startMinute = endMinute - 1440;
  const startHour = Math.floor(startMinute / 60);
  const endHour = Math.ceil(endMinute / 60);

  const coreBytes =
    sumBytes(database, "SELECT coalesce(sum(down + up), 0) AS total FROM traffic WHERE minute >= ? AND minute < ?", startMinute, endMinute) +
    sumBytes(database, "SELECT coalesce(sum(down + up), 0) AS total FROM traffic_hourly WHERE hour >= ? AND hour < ?", startHour, endHour);

  const activityBytes =
    sumBytes(database, "SELECT coalesce(sum(down + up), 0) AS total FROM activity WHERE minute >= ? AND minute < ?", startMinute, endMinute) +
    sumBytes(database, "SELECT coalesce(sum(down + up), 0) AS total FROM activity_hourly WHERE hour >= ? AND hour < ?", startHour, endHour);

  const unattributedBytes = Math.max(0, coreBytes - activityBytes);
  const ratio = coreBytes > 0 ? Math.min(1, activityBytes / coreBytes) : (activityBytes > 0 ? 1 : 0);

  return {
    dbSizeBytes,
    walSizeBytes,
    trafficRows,
    activityRows,
    ruleRows,
    hourlyTrafficRows,
    hourlyActivityRows,
    earliestMinute,
    latestMinute,
    coverage: { coreBytes, activityBytes, unattributedBytes, ratio },
  };
}

export function vacuumStore(database: DatabaseSync) {
  database.exec("PRAGMA wal_checkpoint(TRUNCATE)");
  database.exec("VACUUM");
}

export function backupStore(database: DatabaseSync, destination: string) {
  mkdirSync(dirname(destination), { recursive: true, mode: 0o700 });
  rmSync(destination, { force: true });
  const escaped = destination.replaceAll("'", "''");
  database.exec(`VACUUM INTO '${escaped}'`);
}
