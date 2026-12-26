import { DatabaseSync } from "node:sqlite";
import { parentPort, workerData } from "node:worker_threads";
import {
  exportCsv,
  formatListRowsCsv,
  formatNodesCsv,
  formatOverviewCsv,
  formatRulesCsv,
  MAX_CSV_ROWS,
} from "./csv.ts";
import type { Query } from "./model.ts";
import type { ReadJob, ReadMode, ReadReply } from "./reader.ts";
import { listRowsAll, report, reportAll, type ReportOptions, type ReportSource } from "./report.ts";

export const REPORT_WORKER = "mihomo-report";

// Shared by the in-memory demo and the file-backed worker. Only the requested
// page or the encoded export crosses the thread boundary.
export function readAllSources(
  sources: ReportSource[],
  query: Query,
  now: number,
  mode: ReadMode,
  options: ReportOptions,
) {
  if (mode === "report") return reportAll(sources, query, now, options);
  if (query.view === "users" || query.view === "sites" || query.view === "logs") {
    const rows = listRowsAll(sources, query, now, options, MAX_CSV_ROWS);
    return rows && formatListRowsCsv(rows, query, query.view === "logs");
  }
  // Overview, nodes and rules exports never include the side rankings or the
  // optional comparison series. Skip those scans, keeping the same filters.
  const merged = reportAll(sources, query, now, { ...options, rowLimit: 0, seriesKeys: [] });
  if (query.view === "overview") return formatOverviewCsv(merged.points);
  if (query.view === "nodes") return formatNodesCsv(merged.nodeRows ?? []);
  return formatRulesCsv(merged.ruleRows ?? []);
}

function run(job: ReadJob) {
  const databases: DatabaseSync[] = [];
  function open(file: string) {
    const database = new DatabaseSync(file, { readOnly: true });
    databases.push(database);
    // Keep each WAL snapshot through ranking, totals and any subsequent series reads.
    database.exec("PRAGMA busy_timeout = 5000; BEGIN");
    return database;
  }
  const { query, now, mode, options } = job;
  try {
    if ("sources" in job) {
      const sources = job.sources.map(({ file, ...src }) => ({ ...src, database: open(file) }));
      return readAllSources(sources, query, now, mode, options);
    }
    const database = open(job.file);
    return mode === "csv" ? exportCsv(database, query, now, options) : report(database, query, now, options);
  } finally {
    for (const database of databases) database.close();
  }
}

const port = workerData === REPORT_WORKER ? parentPort : null;
port?.on("message", (job: ReadJob) => {
  const { key } = job;
  try {
    const result = run(job);
    const transfer = result instanceof Uint8Array && result.buffer instanceof ArrayBuffer ? [result.buffer] : [];
    port.postMessage({ key, result } satisfies ReadReply, transfer);
  } catch (error) {
    port.postMessage({ key, error: error instanceof Error ? error : new Error("报表查询失败。") } satisfies ReadReply);
  }
});
