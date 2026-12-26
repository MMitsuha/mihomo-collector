import type { DatabaseSync } from "node:sqlite";
import { categoryLabel } from "./domains.ts";
import type { NodeRow, Point, Query, Row, RuleRow } from "./model.ts";
import { listNodeRows, listRows, listRuleRows, report, type ReportOptions } from "./report.ts";

export const MAX_CSV_ROWS = 50000;

export function encodeCsv(rows: (number | string)[][]): Uint8Array<ArrayBuffer> {
  const text = "\ufeff" + rows.map(row => row.map(value => {
    const cell = typeof value === "string" && /^\s*[=+@-]/.test(value) ? `'${value}` : String(value);
    return `"${cell.replaceAll('"', '""')}"`;
  }).join(",")).join("\r\n");
  return new TextEncoder().encode(text);
}

export function assertExportableView(view: Query["view"]) {
  if (view === "settings") throw new Error("采集设置不支持导出。");
  if (view === "live" || view === "alerts") throw new Error("当前视图不支持导出。");
}

function isoTime(ms: number): string {
  return ms > 0 ? new Date(ms).toISOString() : "";
}

export function formatOverviewCsv(points: Point[]): Uint8Array<ArrayBuffer> {
  const rows: (string | number)[][] = [["开始时间 (UTC)", "下载 (B)", "上传 (B)", "活跃用户"]];
  for (const point of points) {
    rows.push([new Date(point.minute * 60000).toISOString(), point.down, point.up, point.users]);
  }
  return encodeCsv(rows);
}

export function formatNodesCsv(nodeRows: NodeRow[]): Uint8Array<ArrayBuffer> | null {
  if (nodeRows.length > MAX_CSV_ROWS) return null;
  const rows: (string | number)[][] = [
    ["出站节点", "策略组", "类型", "用户数", "网站数", "下载 (B)", "上传 (B)", "连接次数", "最后访问 (UTC)"],
  ];
  for (const row of nodeRows) {
    rows.push([
      row.node,
      row.group,
      row.isDirect ? "直连" : "代理",
      row.users,
      row.sites,
      row.down,
      row.up,
      row.hits,
      isoTime(row.last),
    ]);
  }
  return encodeCsv(rows);
}

export function formatRulesCsv(ruleRows: RuleRow[]): Uint8Array<ArrayBuffer> | null {
  if (ruleRows.length > MAX_CSV_ROWS) return null;
  const rows: (string | number)[][] = [
    ["规则类型", "规则内容", "策略组", "出站节点", "是否偷跑", "用户数", "网站数", "下载 (B)", "上传 (B)", "连接次数", "最后访问 (UTC)"],
  ];
  for (const row of ruleRows) {
    rows.push([
      row.rule,
      row.payload,
      row.chain,
      row.outbound,
      row.isLeak ? "是" : "否",
      row.users,
      row.sites,
      row.down,
      row.up,
      row.hits,
      isoTime(row.last),
    ]);
  }
  return encodeCsv(rows);
}

export function formatListRowsCsv(result: Row[], query: Query, includeInstance = false): Uint8Array<ArrayBuffer> | null {
  if (result.length > MAX_CSV_ROWS) return null;
  const rows: (string | number)[][] = [];
  const view = query.view;

  if (view === "logs") {
    const header = includeInstance
      ? ["实例", "用户", "来源 IP", "网站", "协议", "出站", "下载 (B)", "上传 (B)", "连接次数", "最后访问 (UTC)"]
      : ["用户", "来源 IP", "网站", "协议", "出站", "下载 (B)", "上传 (B)", "连接次数", "最后访问 (UTC)"];
    rows.push(header);
    for (const row of result) {
      const prefix = includeInstance
        ? [row.instance ?? "", row.user, row.ip, row.host, row.network, row.outbound]
        : [row.user, row.ip, row.host, row.network, row.outbound];
      rows.push([...prefix, row.down, row.up, row.hits, isoTime(row.last)]);
    }
    return encodeCsv(rows);
  }

  if (view === "users") {
    const hasAlias = result.some(row => Boolean(row.aliasName));
    rows.push(
      hasAlias
        ? ["用户", "设备别名", "分组", "来源 IP", "网站数", "下载 (B)", "上传 (B)", "连接次数", "最后访问 (UTC)"]
        : ["用户", "来源 IP", "网站数", "下载 (B)", "上传 (B)", "连接次数", "最后访问 (UTC)"],
    );
    for (const row of result) {
      const prefix = hasAlias
        ? [row.user, row.aliasName ?? "", row.aliasGroup ?? "", row.ip, row.peers]
        : [row.user, row.ip, row.peers];
      rows.push([...prefix, row.down, row.up, row.hits, isoTime(row.last)]);
    }
    return encodeCsv(rows);
  }

  if (view === "sites") {
    if (query.group === "category") {
      rows.push(["服务分类", "用户数", "下载 (B)", "上传 (B)", "连接次数", "最后访问 (UTC)"]);
      for (const row of result) {
        rows.push([row.host, row.peers, row.down, row.up, row.hits, isoTime(row.last)]);
      }
    } else {
      const label = query.group === "root" ? "主域名" : "网站";
      rows.push([label, "分类", "用户数", "下载 (B)", "上传 (B)", "连接次数", "最后访问 (UTC)"]);
      for (const row of result) {
        rows.push([row.host, categoryLabel(row.category ?? "other"), row.peers, row.down, row.up, row.hits, isoTime(row.last)]);
      }
    }
    return encodeCsv(rows);
  }

  throw new Error("当前视图不支持导出。");
}

export function exportCsv(database: DatabaseSync, query: Query, now: number, options?: ReportOptions): Uint8Array<ArrayBuffer> | null {
  const view = query.view;
  assertExportableView(view);
  if (view === "overview") {
    const { points } = report(database, query, now, options);
    return formatOverviewCsv(points);
  }
  if (view === "nodes") {
    const nodeRows = listNodeRows(database, query, now, options);
    return formatNodesCsv(nodeRows);
  }
  if (view === "rules") {
    const ruleRows = listRuleRows(database, query, now, options);
    return formatRulesCsv(ruleRows);
  }
  if (view === "users" || view === "sites" || view === "logs") {
    const result = listRows(database, query, now, view, MAX_CSV_ROWS + 1, options);
    return formatListRowsCsv(result, query);
  }
  throw new Error("当前视图不支持导出。");
}
