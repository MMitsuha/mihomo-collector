import { join } from "node:path";
import type { DatabaseSync } from "node:sqlite";
import { Worker } from "node:worker_threads";
import { assertExportableView, exportCsv } from "./csv.ts";
import type { MetaStore } from "./meta.ts";
import type { DashboardReport, InstanceSummary, Query, Status } from "./model.ts";
import { readAllSources, REPORT_WORKER } from "./report-worker.ts";
import { report, type ReportOptions, type ReportSource } from "./report.ts";

export type SingleSource = Pick<DashboardReport, "status" | "instance" | "instances"> & {
  database: DatabaseSync;
  billingDay?: number;
  meta?: MetaStore;
};

export type AllSource = {
  sources: Array<{
    id: string;
    name: string;
    database: DatabaseSync;
    status: Status;
    billingDay?: number;
  }>;
  status: Status;
  instance: "all";
  instances: InstanceSummary[];
  meta?: MetaStore;
};

export type ReadMode = "report" | "csv";
type Result = ReturnType<typeof report> | ReturnType<typeof exportCsv>;
type FileSource = Omit<ReportSource, "database"> & { file: string };

export type ReadJob = {
  key: string;
  query: Query;
  now: number;
  mode: ReadMode;
  options: ReportOptions;
} & ({ file: string } | { sources: FileSource[] });

export type ReadReply = { key: string } & ({ result: Result } | { error: Error });

const SHELL_VIEWS = new Set<Query["view"]>(["settings", "live", "alerts"]);

// A single worker serializes expensive reads and bounds concurrent CSV allocations.
function createReader() {
  const worker = new Worker(join(process.cwd(), "lib", "report-worker.ts"), { workerData: REPORT_WORKER });
  const pending = new Map<string, PromiseWithResolvers<Result>>();
  worker.on("message", (reply: ReadReply) => {
    const job = pending.get(reply.key);
    if (!job) return;
    pending.delete(reply.key);
    if ("error" in reply) job.reject(reply.error);
    else job.resolve(reply.result);
    if (!pending.size) worker.unref();
  });
  function failed(error: Error) {
    if (runtime.mihomoReader === submit) runtime.mihomoReader = undefined;
    for (const job of pending.values()) job.reject(error);
    pending.clear();
  }
  worker.once("error", failed);
  worker.once("exit", () => failed(new Error("报表线程已退出。")));

  function submit(job: ReadJob) {
    const existing = pending.get(job.key);
    if (existing) return existing.promise;
    if (pending.size >= 32) throw new Error("报表查询繁忙，请稍后重试。");
    const request = Promise.withResolvers<Result>();
    worker.postMessage(job);
    worker.ref();
    pending.set(job.key, request);
    return request.promise;
  }
  return submit;
}

const runtime = globalThis as typeof globalThis & { mihomoReader?: ReturnType<typeof createReader> };

function submitRead(
  target: { file: string } | { sources: FileSource[] },
  query: Query,
  now: number,
  mode: ReadMode,
  options: ReportOptions,
) {
  const submit = runtime.mihomoReader ??= createReader();
  const aliases = options.aliases?.map(a => [a.id, a.updatedAt]);
  const key = JSON.stringify([target, query, Math.floor(now / 60000), mode, { ...options, aliases }]);
  return submit({ key, ...target, query, now, mode, options });
}

function readDatabase(
  database: DatabaseSync,
  query: Query,
  now: number,
  mode: ReadMode,
  options: ReportOptions,
): Result | Promise<Result> {
  const file = database.location();
  // Demo data lives only in this connection. No controllers are polled in demo mode.
  if (!file) {
    if (mode === "csv") return exportCsv(database, query, now, options);
    return report(database, query, now, options);
  }
  return submitRead({ file }, query, now, mode, options);
}

function resolveOptions(meta: MetaStore | undefined, instance: string, billingDay?: number): {
  options: ReportOptions;
  unreadAlerts: number;
  billingDay: number;
} {
  const aliases = meta ? meta.listAliases() : [];
  const effectiveBillingDay =
    billingDay ?? (meta && instance && instance !== "all" ? meta.getInstancePrefs(instance).billingDay : 1);
  const unreadAlerts = meta ? meta.countUnreadAlerts(instance === "all" ? undefined : instance) : 0;
  return {
    options: {
      ...(aliases.length ? { aliases } : {}),
      billingDay: effectiveBillingDay,
    },
    unreadAlerts,
    billingDay: effectiveBillingDay,
  };
}

function shellReport(
  status: Status,
  instance: string,
  instances: InstanceSummary[],
  unreadAlerts: number,
  billingDay?: number,
): DashboardReport {
  const empty = { down: 0, up: 0, users: 0, sites: 0, hits: 0 };
  return {
    status,
    instance,
    instances,
    current: empty,
    previous: empty,
    count: 0,
    points: [],
    nodes: [],
    users: [],
    sites: [],
    logs: [],
    step: 0,
    end: 0,
    unreadAlerts,
    billingDay,
  };
}

export async function dashboardReport(
  source: SingleSource,
  query: Query,
  now: number,
  metaFallback?: MetaStore,
): Promise<DashboardReport> {
  const { status, instance, instances } = source;
  const meta = source.meta ?? metaFallback;
  const { options, unreadAlerts, billingDay } = resolveOptions(meta, instance, source.billingDay);
  if (SHELL_VIEWS.has(query.view)) {
    return shellReport(status, instance, instances, unreadAlerts, billingDay);
  }
  const data = await readDatabase(source.database, query, now, "report", options);
  if (!data || data instanceof Uint8Array) throw new Error("报表数据格式错误。");
  return { ...data, status, instance, instances, unreadAlerts, billingDay };
}

export async function dashboardCsv(
  source: SingleSource,
  query: Query,
  now: number,
  metaFallback?: MetaStore,
): Promise<Uint8Array<ArrayBuffer> | null> {
  assertExportableView(query.view);
  const meta = source.meta ?? metaFallback;
  const { options } = resolveOptions(meta, source.instance, source.billingDay);
  const data = await readDatabase(source.database, query, now, "csv", options);
  if (data !== null && !(data instanceof Uint8Array)) throw new Error("导出数据格式错误。");
  return data;
}

function readDatabases(
  sources: AllSource["sources"],
  days: number[],
  query: Query,
  now: number,
  mode: ReadMode,
  options: ReportOptions,
) {
  const inputs = sources.map(({ id, name, database }, i) => ({ id, name, database, billingDay: days[i] }))
    .sort((a, b) => a.id.localeCompare(b.id));
  if (!inputs.length) return readAllSources(inputs, query, now, mode, options);
  const files: FileSource[] = [];
  for (const { id, name, database, billingDay } of inputs) {
    const file = database.location();
    if (!file) return readAllSources(inputs, query, now, mode, options);
    files.push({ id, name, file, billingDay });
  }
  return submitRead({ sources: files }, query, now, mode, options);
}

function billingDays(sources: AllSource["sources"], meta?: MetaStore) {
  return sources.map(src => src.billingDay ?? meta?.getInstancePrefs(src.id).billingDay ?? src.status.billingDay ?? 1);
}

export async function dashboardReportAll(
  allSource: AllSource,
  query: Query,
  now: number,
  metaFallback?: MetaStore,
): Promise<DashboardReport> {
  const { sources, instances } = allSource;
  const meta = allSource.meta ?? metaFallback;
  const days = billingDays(sources, meta);
  const mixedBillingDays = new Set(days).size > 1;
  const billingDay = mixedBillingDays ? undefined : days[0] ?? 1;
  const status = { ...allSource.status, billingDay };
  const { options, unreadAlerts } = resolveOptions(meta, "all", billingDay);
  if (SHELL_VIEWS.has(query.view)) {
    return { ...shellReport(status, "all", instances, unreadAlerts, billingDay), mixedBillingDays };
  }

  const merged = await readDatabases(sources, days, query, now, "report", options);
  if (!merged || merged instanceof Uint8Array) throw new Error("报表数据格式错误。");
  return { ...merged, status, instance: "all", instances, unreadAlerts, billingDay, mixedBillingDays };
}

export async function dashboardCsvAll(
  allSource: AllSource,
  query: Query,
  now: number,
  metaFallback?: MetaStore,
): Promise<Uint8Array<ArrayBuffer> | null> {
  assertExportableView(query.view);
  const { sources } = allSource;
  const meta = allSource.meta ?? metaFallback;
  const options = { aliases: meta?.listAliases() };
  const data = await readDatabases(sources, billingDays(sources, meta), query, now, "csv", options);
  if (data !== null && !(data instanceof Uint8Array)) throw new Error("导出数据格式错误。");
  return data;
}
