import { DatabaseSync, type SQLInputValue, type StatementSync } from "node:sqlite";
import { categoryLabel, categoryLabels, rootDomain, serviceCategory } from "./domains.ts";
import {
  isDirectNode,
  pageSize,
  periods,
  type CategoryRow,
  type Coverage,
  type DeviceAlias,
  type HeatmapCell,
  type InstanceShare,
  type NodeRow,
  type Point,
  type Query,
  type Report,
  type Row,
  type RuleRow,
  type Totals,
  type TrendSeries,
} from "./model.ts";

export type ReportOptions = {
  aliases?: DeviceAlias[];
  billingDay?: number;
  rowLimit?: number;
  // Each source keeps its own SQL bounds even when it shares a chart axis.
  buckets?: { start: number; step: number };
  seriesKeys?: string[];
};

export type ReportSource = {
  id: string;
  name: string;
  database: DatabaseSync;
  billingDay: number;
};

type TableFlags = {
  traffic: boolean;
  activity: boolean;
  trafficHourly: boolean;
  activityHourly: boolean;
  ruleActivity: boolean;
  ruleActivityHourly: boolean;
};

type AliasIndex = {
  aliases: DeviceAlias[];
  byId: Map<string, DeviceAlias>;
  byName: Map<string, DeviceAlias>;
  byNameLower: Map<string, DeviceAlias>;
  byMember: Map<string, DeviceAlias>;
  useSqlCase: boolean;
};

type SqlFragment = {
  sql: string;
  args: SQLInputValue[];
};

const HOUR_SHIFT_OFFSET = 52_560_000; // 876,000 hours (~100 years) to keep integer division strictly floor
const HOUR_SHIFT_HOURS = 876_000;
const BUCKET_STEPS = [1, 5, 10, 15, 30, 60, 120, 240, 360, 720, 1440, 4320];

const SUM_SQL = "coalesce(sum(down),0) AS down, coalesce(sum(up),0) AS up";
const ORDER_AGG = { total: "(sum(down)+sum(up))", down: "down", up: "up", hits: "hits", last: "last" } as const;
const ORDER_ROW = { total: "(down+up)", down: "down", up: "up", hits: "hits", last: "last" } as const;

function splitCsv(value: string): string[] {
  if (!value) return [];
  return value.split(",").map(item => item.trim()).filter(Boolean);
}

function clampBillingDay(value?: number): number {
  if (typeof value !== "number" || !Number.isFinite(value)) return 1;
  return Math.min(31, Math.max(1, Math.trunc(value)));
}

function daysInMonth(year: number, monthZeroBased: number): number {
  return new Date(Date.UTC(year, monthZeroBased + 1, 0)).getUTCDate();
}

export function windowFor(query: Query, now: number, billingDay?: number) {
  const nowEnd = Math.floor(now / 60000) + 1;
  const end = query.to ? (query.billingScope ? Math.min(query.to, nowEnd) : query.to) : nowEnd;
  let start: number;
  if (query.from && !query.billingScope) {
    start = query.from;
  } else if (query.range === "billing" || query.billingScope) {
    const daySetting = clampBillingDay(billingDay);
    const localDate = new Date(now - query.tzOffset * 60000);
    let year = localDate.getUTCFullYear();
    let month = localDate.getUTCMonth();
    const currentDay = localDate.getUTCDate();
    const thisMonthCycleDay = Math.min(daySetting, daysInMonth(year, month));
    if (currentDay < thisMonthCycleDay) {
      month -= 1;
      if (month < 0) {
        month = 11;
        year -= 1;
      }
    }
    const cycleDay = Math.min(daySetting, daysInMonth(year, month));
    const startLocalMs = Date.UTC(year, month, cycleDay, 0, 0, 0, 0);
    const startUtcMs = startLocalMs + query.tzOffset * 60000;
    const cycleStart = Math.floor(startUtcMs / 60000);
    // A drilled interval may end before this instance's cycle even begins.
    start = Math.min(end, query.from ? Math.max(query.from, cycleStart) : cycleStart);
  } else {
    start = end - periods[query.range];
  }
  const duration = end - start;
  const step = BUCKET_STEPS.find(size => duration <= size * 180) ?? 10080;
  return { start, end, step, duration };
}

function tableHasRows(database: DatabaseSync, tables: Set<string>, name: string): boolean {
  if (!tables.has(name)) return false;
  try {
    return Boolean(database.prepare(`SELECT 1 FROM ${name} LIMIT 1`).get());
  } catch {
    return false;
  }
}

function inspectTables(database: DatabaseSync): TableFlags {
  registerFilters(database);
  const rows = database.prepare("SELECT name FROM sqlite_master WHERE type = 'table'").all() as Array<{ name: string }>;
  const names = new Set(rows.map(row => row.name));
  return {
    traffic: names.has("traffic"),
    activity: names.has("activity"),
    trafficHourly: tableHasRows(database, names, "traffic_hourly"),
    activityHourly: tableHasRows(database, names, "activity_hourly"),
    ruleActivity: names.has("rule_activity"),
    ruleActivityHourly: tableHasRows(database, names, "rule_activity_hourly"),
  };
}

function buildAliasIndex(aliases?: DeviceAlias[]): AliasIndex {
  const list = aliases?.filter(a => a.members.length > 0) ?? [];
  const byId = new Map<string, DeviceAlias>();
  const byName = new Map<string, DeviceAlias>();
  const byNameLower = new Map<string, DeviceAlias>();
  const byMember = new Map<string, DeviceAlias>();
  let totalMembers = 0;
  for (const alias of list) {
    byId.set(alias.id, alias);
    byName.set(alias.name, alias);
    const lower = alias.name.toLowerCase();
    if (!byNameLower.has(lower)) byNameLower.set(lower, alias);
    for (const member of alias.members) {
      if (!byMember.has(member)) byMember.set(member, alias);
      totalMembers++;
    }
  }
  return {
    aliases: list,
    byId,
    byName,
    byNameLower,
    byMember,
    useSqlCase: list.length > 0 && totalMembers <= 2000,
  };
}

function findAliasForTerm(index: AliasIndex, term: string): DeviceAlias | undefined {
  return index.byId.get(term) ?? index.byName.get(term) ?? index.byMember.get(term) ?? index.byNameLower.get(term.toLowerCase());
}

function resolveRowAlias(index: AliasIndex, user: string, ip?: string): DeviceAlias | undefined {
  if (!index.aliases.length) return undefined;
  return index.byMember.get(user) ?? (ip ? index.byMember.get(ip) : undefined);
}

function entityKeyExpression(index: AliasIndex, includeIp: boolean): SqlFragment {
  if (!index.useSqlCase) {
    return { sql: "user", args: [] };
  }
  const cases: string[] = [];
  const args: SQLInputValue[] = [];
  for (const alias of index.aliases) {
    const placeholders = alias.members.map(() => "?").join(",");
    if (includeIp) {
      cases.push(`WHEN user IN (${placeholders}) OR ip IN (${placeholders}) THEN ?`);
      args.push(...alias.members, ...alias.members, `alias:${alias.id}`);
    } else {
      cases.push(`WHEN user IN (${placeholders}) THEN ?`);
      args.push(...alias.members, `alias:${alias.id}`);
    }
  }
  return { sql: `CASE ${cases.join(" ")} ELSE 'raw:' || user END`, args };
}

function hourBounds(start: number, end: number): [number, number] {
  return [Math.ceil(start / 60), Math.ceil(end / 60)];
}

function trafficSource(flags: TableFlags, start: number, end: number): SqlFragment {
  if (!flags.traffic) {
    return { sql: "(SELECT 0 AS minute, 0 AS down, 0 AS up WHERE 0)", args: [] };
  }
  if (!flags.trafficHourly) {
    return {
      sql: "(SELECT minute, down, up FROM traffic WHERE minute >= ? AND minute < ?)",
      args: [start, end],
    };
  }
  const [startHour, endHour] = hourBounds(start, end);
  return {
    sql: `(SELECT minute, down, up FROM traffic WHERE minute >= ? AND minute < ?
      UNION ALL
      SELECT hour * 60 AS minute, down, up FROM traffic_hourly WHERE hour >= ? AND hour < ?)`,
    args: [start, end, startHour, endHour],
  };
}

function parseRuleFilter(rule: string): { type: string; payload: string | null } | null {
  const trimmed = rule.trim();
  if (!trimmed) return null;
  const colon = trimmed.indexOf(":");
  if (colon > 0) {
    return { type: trimmed.slice(0, colon).trim(), payload: trimmed.slice(colon + 1).trim() };
  }
  return { type: trimmed, payload: null };
}

// Use the same classifiers in SQL and in the UI. This also works for rule-only
// and rolled-up rows, without creating a variable-length IN list of domains.
const configuredConnections = new WeakSet<DatabaseSync>();

function registerFilters(database: DatabaseSync) {
  if (configuredConnections.has(database)) return;
  const options = { deterministic: true, directOnly: true };
  database.function("mc_category", options, host => serviceCategory(String(host)).id);
  database.function("mc_direct", options, node => Number(isDirectNode(String(node))));
  configuredConnections.add(database);
}

function buildFilterWhere(
  query: Query,
  index: AliasIndex,
  mode: "activity" | "rule",
  options?: {
    ignoreUser?: boolean;
    ignoreHost?: boolean;
    ignoreNode?: boolean;
    searchMode?: Query["view"];
  },
): SqlFragment {
  const clauses: string[] = [];
  const args: SQLInputValue[] = [];
  const includeIp = mode === "activity";

  if (query.user && !options?.ignoreUser) {
    const alias = findAliasForTerm(index, query.user);
    if (alias) {
      const members = Array.from(new Set([...alias.members, query.user]));
      const placeholders = members.map(() => "?").join(",");
      if (includeIp) {
        clauses.push(`(user IN (${placeholders}) OR ip IN (${placeholders}))`);
        args.push(...members, ...members);
      } else {
        clauses.push(`user IN (${placeholders})`);
        args.push(...members);
      }
    } else {
      clauses.push("user = ?");
      args.push(query.user);
    }
  }

  if (query.host && !options?.ignoreHost) {
    if (query.group === "root") {
      clauses.push("(lower(host) = lower(?) OR lower(host) LIKE '%.' || lower(?))");
      args.push(query.host, query.host);
    } else if (query.group === "category" && Object.hasOwn(categoryLabels, query.host)) {
      clauses.push("mc_category(host) = ?");
      args.push(query.host);
    } else {
      clauses.push("host = ?");
      args.push(query.host);
    }
  }

  if (query.node && !options?.ignoreNode) {
    clauses.push("outbound = ?");
    args.push(query.node);
  }

  if (query.directOnly) clauses.push("mc_direct(outbound) = 1");
  if (query.excludeNode) {
    const excluded = splitCsv(query.excludeNode);
    if (excluded.some(isDirectNode)) clauses.push("mc_direct(outbound) = 0");
    const exact = excluded.filter(node => !isDirectNode(node));
    if (exact.length) {
      clauses.push(`outbound NOT IN (${exact.map(() => "?").join(",")})`);
      args.push(...exact);
    }
  }

  if (query.excludeUser) {
    const terms = splitCsv(query.excludeUser);
    const excludedMembers = new Set<string>();
    const excludedAliasMembers = new Set<string>();
    for (const term of terms) {
      const alias = findAliasForTerm(index, term);
      if (alias) {
        for (const member of alias.members) {
          excludedMembers.add(member);
          excludedAliasMembers.add(member);
        }
      } else {
        excludedMembers.add(term);
      }
    }
    if (excludedMembers.size) {
      const list = Array.from(excludedMembers);
      const placeholders = list.map(() => "?").join(",");
      clauses.push(`user NOT IN (${placeholders})`);
      args.push(...list);
    }
    if (includeIp && excludedAliasMembers.size) {
      const list = Array.from(excludedAliasMembers);
      const placeholders = list.map(() => "?").join(",");
      clauses.push(`ip NOT IN (${placeholders})`);
      args.push(...list);
    }
  }

  if (query.direction === "up_gt_down") {
    clauses.push("up > down");
  }

  if (query.minBytes > 0) {
    clauses.push("(down + up) >= ?");
    args.push(query.minBytes);
  }

  if (mode === "rule" && query.rule) {
    const parsed = parseRuleFilter(query.rule);
    if (parsed) {
      if (parsed.payload !== null) {
        clauses.push("upper(rule) = upper(?) AND lower(payload) = lower(?)");
        args.push(parsed.type, parsed.payload);
      } else {
        clauses.push("upper(rule) = upper(?)");
        args.push(parsed.type);
      }
    }
  }

  if (query.search) {
    const view = options?.searchMode ?? query.view;
    const columns =
      mode === "rule"
        ? view === "rules"
          ? ["rule", "payload", "chain", "outbound"]
          : view === "users"
            ? ["user"]
            : view === "sites"
              ? ["host"]
              : ["user", "host", "outbound", "rule", "payload", "chain"]
        : view === "users"
          ? ["user", "ip"]
          : view === "sites"
            ? ["host"]
            : view === "nodes"
              ? ["outbound"]
              : ["user", "host", "ip", "outbound"];

    const searchParts = columns.map(column => `instr(lower(${column}), lower(?))`);
    const searchArgs: SQLInputValue[] = columns.map(() => query.search);

    if ((view === "sites" || view === "logs") && query.group === "category") {
      const needle = query.search.toLowerCase();
      const matches = Object.keys(categoryLabels).filter(id =>
        id.includes(needle) || categoryLabel(id).toLowerCase().includes(needle),
      );
      if (matches.length) {
        searchParts.push(`mc_category(host) IN (${matches.map(() => "?").join(",")})`);
        searchArgs.push(...matches);
      }
    }

    // Allow searching by device alias name or group!
    if ((view === "users" || view === "logs" || view === "overview") && index.aliases.length) {
      const needle = query.search.toLowerCase();
      const matchedMembers: string[] = [];
      for (const alias of index.aliases) {
        if (alias.name.toLowerCase().includes(needle) || alias.group.toLowerCase().includes(needle)) {
          matchedMembers.push(...alias.members);
        }
      }
      if (matchedMembers.length) {
        const unique = Array.from(new Set(matchedMembers));
        const placeholders = unique.map(() => "?").join(",");
        if (includeIp) {
          searchParts.push(`user IN (${placeholders})`, `ip IN (${placeholders})`);
          searchArgs.push(...unique, ...unique);
        } else {
          searchParts.push(`user IN (${placeholders})`);
          searchArgs.push(...unique);
        }
      }
    }

    clauses.push(`(${searchParts.join(" OR ")})`);
    args.push(...searchArgs);
  }

  return {
    sql: clauses.length ? clauses.join(" AND ") : "1 = 1",
    args,
  };
}

function activitySource(flags: TableFlags, start: number, end: number, where: SqlFragment): SqlFragment {
  if (!flags.activity) {
    return {
      sql: "(SELECT 0 AS minute, '' AS user, '' AS host, '' AS ip, '' AS network, '' AS outbound, 0 AS down, 0 AS up, 0 AS hits, 0 AS last WHERE 0)",
      args: [],
    };
  }
  const extra = where.sql === "1 = 1" ? "" : ` AND ${where.sql}`;
  if (!flags.activityHourly) {
    return {
      sql: `(SELECT minute, user, host, ip, network, outbound, down, up, hits, last
        FROM activity WHERE minute >= ? AND minute < ?${extra})`,
      args: [start, end, ...where.args],
    };
  }
  const [startHour, endHour] = hourBounds(start, end);
  return {
    sql: `(SELECT minute, user, host, ip, network, outbound, down, up, hits, last
      FROM activity WHERE minute >= ? AND minute < ?${extra}
      UNION ALL
      SELECT hour * 60 AS minute, user, host, ip, network, outbound, down, up, hits, last
      FROM activity_hourly WHERE hour >= ? AND hour < ?${extra})`,
    args: [start, end, ...where.args, startHour, endHour, ...where.args],
  };
}

function ruleSource(flags: TableFlags, start: number, end: number, where: SqlFragment): SqlFragment {
  if (!flags.ruleActivity) {
    return {
      sql: "(SELECT 0 AS minute, '' AS rule, '' AS payload, '' AS chain, '' AS outbound, '' AS user, '' AS host, 0 AS down, 0 AS up, 0 AS hits, 0 AS last WHERE 0)",
      args: [],
    };
  }
  const extra = where.sql === "1 = 1" ? "" : ` AND ${where.sql}`;
  if (!flags.ruleActivityHourly) {
    return {
      sql: `(SELECT minute, rule, payload, chain, outbound, user, host, down, up, hits, last
        FROM rule_activity WHERE minute >= ? AND minute < ?${extra})`,
      args: [start, end, ...where.args],
    };
  }
  const [startHour, endHour] = hourBounds(start, end);
  return {
    sql: `(SELECT minute, rule, payload, chain, outbound, user, host, down, up, hits, last
      FROM rule_activity WHERE minute >= ? AND minute < ?${extra}
      UNION ALL
      SELECT hour * 60 AS minute, rule, payload, chain, outbound, user, host, down, up, hits, last
      FROM rule_activity_hourly WHERE hour >= ? AND hour < ?${extra})`,
    args: [start, end, ...where.args, startHour, endHour, ...where.args],
  };
}

function primaryActivitySource(
  flags: TableFlags,
  query: Query,
  index: AliasIndex,
  start: number,
  end: number,
  filterOpts?: Parameters<typeof buildFilterWhere>[3],
): { source: SqlFragment; fromRuleTable: boolean } {
  if (query.rule) {
    const where = buildFilterWhere(query, index, "rule", filterOpts);
    const src = ruleSource(flags, start, end, where);
    return {
      source: {
        sql: `(SELECT minute, user, host, '' AS ip, '' AS network, outbound, down, up, hits, last, rule, payload, chain FROM ${src.sql})`,
        args: src.args,
      },
      fromRuleTable: true,
    };
  }
  const where = buildFilterWhere(query, index, "activity", filterOpts);
  return { source: activitySource(flags, start, end, where), fromRuleTable: false };
}

function distinctNodes(database: DatabaseSync, flags: TableFlags, start: number, end: number): string[] {
  if (!flags.activity) return [];
  if (!flags.activityHourly) {
    return database
      .prepare("SELECT DISTINCT outbound FROM activity WHERE minute >= ? AND minute < ? ORDER BY outbound")
      .all(start, end)
      .map(row => String(row.outbound));
  }
  const [startHour, endHour] = hourBounds(start, end);
  return database
    .prepare(`SELECT DISTINCT outbound FROM (
      SELECT outbound FROM activity WHERE minute >= ? AND minute < ?
      UNION
      SELECT outbound FROM activity_hourly WHERE hour >= ? AND hour < ?
    ) ORDER BY outbound`)
    .all(start, end, startHour, endHour)
    .map(row => String(row.outbound));
}

function sortMetric(row: { down: number; up: number; hits: number; last: number }, sort: Query["sort"]): number {
  switch (sort) {
    case "down": return row.down;
    case "up": return row.up;
    case "hits": return row.hits;
    case "last": return row.last;
    default: return row.down + row.up;
  }
}

function compareBySort<T extends { down: number; up: number; hits: number; last: number }>(
  sort: Query["sort"],
  tieKey: (row: T) => string,
) {
  return (a: T, b: T) => {
    const diff = sortMetric(b, sort) - sortMetric(a, sort);
    if (diff !== 0) return diff;
    return tieKey(a).localeCompare(tieKey(b));
  };
}

function decorateUserRow(
  raw: {
    entity_key: string;
    raw_user: string;
    ip: string;
    peers: number;
    down: number;
    up: number;
    hits: number;
    last: number;
  },
  index: AliasIndex,
): Row {
  const key = String(raw.entity_key);
  if (index.useSqlCase && key.startsWith("alias:")) {
    const alias = index.byId.get(key.slice(6));
    if (alias) {
      return {
        user: alias.members[0] || String(raw.raw_user),
        host: "",
        ip: String(raw.ip),
        network: "",
        outbound: "",
        down: Number(raw.down),
        up: Number(raw.up),
        hits: Number(raw.hits),
        last: Number(raw.last),
        peers: Number(raw.peers),
        aliasId: alias.id,
        aliasName: alias.name,
        aliasGroup: alias.group,
      };
    }
  }
  const user = index.useSqlCase && key.startsWith("raw:") ? key.slice(4) : String(raw.raw_user);
  return {
    user,
    host: "",
    ip: String(raw.ip),
    network: "",
    outbound: "",
    down: Number(raw.down),
    up: Number(raw.up),
    hits: Number(raw.hits),
    last: Number(raw.last),
    peers: Number(raw.peers),
  };
}

function listUsersInternal(
  database: DatabaseSync,
  flags: TableFlags,
  query: Query,
  index: AliasIndex,
  start: number,
  end: number,
  limit: number,
  offset: number,
): Row[] {
  const { source, fromRuleTable } = primaryActivitySource(flags, query, index, start, end, {
    searchMode: "users",
  });
  if (index.aliases.length && !index.useSqlCase) {
    // Fallback JS aggregation for extremely large alias sets (> 2000 members).
    const rawRows = database
      .prepare(`SELECT user, ip, host, down, up, hits, last FROM ${source.sql}`)
      .all(...source.args) as Array<{
        user: string; ip: string; host: string; down: number; up: number; hits: number; last: number;
      }>;
    const grouped = new Map<string, {
      user: string; alias?: DeviceAlias; ips: Set<string>; hosts: Set<string>;
      down: number; up: number; hits: number; last: number;
    }>();
    for (const row of rawRows) {
      const alias = resolveRowAlias(index, row.user, fromRuleTable ? undefined : row.ip);
      const key = alias ? `alias:${alias.id}` : `raw:${row.user}`;
      let entry = grouped.get(key);
      if (!entry) {
        entry = {
          user: alias ? (alias.members[0] || row.user) : row.user,
          alias,
          ips: new Set(),
          hosts: new Set(),
          down: 0,
          up: 0,
          hits: 0,
          last: 0,
        };
        grouped.set(key, entry);
      }
      if (row.ip) entry.ips.add(row.ip);
      if (row.host) entry.hosts.add(row.host);
      entry.down += Number(row.down);
      entry.up += Number(row.up);
      entry.hits += Number(row.hits);
      entry.last = Math.max(entry.last, Number(row.last));
    }
    const rows: Row[] = Array.from(grouped.values()).map(entry => {
      const ip = entry.ips.size === 0 ? "" : entry.ips.size === 1 ? Array.from(entry.ips)[0] : `${entry.ips.size} 个 IP`;
      const base: Row = {
        user: entry.user,
        host: "",
        ip,
        network: "",
        outbound: "",
        down: entry.down,
        up: entry.up,
        hits: entry.hits,
        last: entry.last,
        peers: entry.hosts.size,
      };
      if (entry.alias) {
        base.aliasId = entry.alias.id;
        base.aliasName = entry.alias.name;
        base.aliasGroup = entry.alias.group;
      }
      return base;
    });
    rows.sort(compareBySort(query.sort, row => row.user));
    return rows.slice(offset, offset + limit);
  }

  const entity = entityKeyExpression(index, !fromRuleTable);
  const ipExpr = fromRuleTable
    ? "'' AS ip"
    : "CASE WHEN count(DISTINCT ip)=1 THEN min(ip) ELSE count(DISTINCT ip)||' 个 IP' END AS ip";
  const rows = database
    .prepare(`SELECT ${entity.sql} AS entity_key, min(user) AS raw_user, ${ipExpr},
      count(DISTINCT host) AS peers, ${SUM_SQL}, sum(hits) AS hits, max(last) AS last
      FROM ${source.sql}
      GROUP BY 1
      ORDER BY ${ORDER_AGG[query.sort]} DESC, raw_user
      LIMIT ? OFFSET ?`)
    .all(...entity.args, ...source.args, limit, offset) as Array<{
      entity_key: string; raw_user: string; ip: string; peers: number;
      down: number; up: number; hits: number; last: number;
    }>;
  return rows.map(row => decorateUserRow(row, index));
}

function listSitesInternal(
  database: DatabaseSync,
  flags: TableFlags,
  query: Query,
  index: AliasIndex,
  start: number,
  end: number,
  limit: number,
  offset: number,
): { rows: Row[]; totalGroups: number | null } {
  const { source, fromRuleTable } = primaryActivitySource(flags, query, index, start, end, {
    searchMode: "sites",
  });
  const entity = entityKeyExpression(index, !fromRuleTable);

  if (query.group === "host") {
    const rawRows = database
      .prepare(`SELECT host, '' AS user, '' AS ip, count(DISTINCT ${entity.sql}) AS peers,
        ${SUM_SQL}, sum(hits) AS hits, max(last) AS last, '' AS network, '' AS outbound
        FROM ${source.sql}
        GROUP BY host
        ORDER BY ${ORDER_AGG[query.sort]} DESC, host
        LIMIT ? OFFSET ?`)
      .all(...entity.args, ...source.args, limit, offset) as Row[];
    return {
      rows: rawRows.map(row => ({
        user: "",
        host: String(row.host),
        ip: "",
        network: "",
        outbound: "",
        down: Number(row.down),
        up: Number(row.up),
        hits: Number(row.hits),
        last: Number(row.last),
        peers: Number(row.peers),
        category: serviceCategory(String(row.host)).id,
      })),
      totalGroups: null,
    };
  }

  // Group by rootDomain or serviceCategory in JS so distinct users (peers) are exact.
  const pairs = database
    .prepare(`SELECT host, ${entity.sql} AS entity_key, ${SUM_SQL}, sum(hits) AS hits, max(last) AS last
      FROM ${source.sql}
      GROUP BY host, entity_key`)
    .all(...entity.args, ...source.args) as Array<{
      host: string; entity_key: string; down: number; up: number; hits: number; last: number;
    }>;

  const grouped = new Map<string, {
    host: string; category: string; users: Set<string>;
    down: number; up: number; hits: number; last: number;
  }>();

  for (const pair of pairs) {
    const cat = serviceCategory(pair.host);
    const key = query.group === "root" ? rootDomain(pair.host) : cat.id;
    const displayHost = query.group === "root" ? key : cat.label;
    let entry = grouped.get(key);
    if (!entry) {
      entry = { host: displayHost, category: cat.id, users: new Set(), down: 0, up: 0, hits: 0, last: 0 };
      grouped.set(key, entry);
    }
    entry.users.add(String(pair.entity_key));
    entry.down += Number(pair.down);
    entry.up += Number(pair.up);
    entry.hits += Number(pair.hits);
    entry.last = Math.max(entry.last, Number(pair.last));
  }

  const allRows: Row[] = Array.from(grouped.values()).map(entry => ({
    user: "",
    host: entry.host,
    ip: "",
    network: "",
    outbound: "",
    down: entry.down,
    up: entry.up,
    hits: entry.hits,
    last: entry.last,
    peers: entry.users.size,
    category: entry.category,
  }));

  allRows.sort(compareBySort(query.sort, row => row.host));
  return {
    rows: allRows.slice(offset, offset + limit),
    totalGroups: allRows.length,
  };
}

function listLogsInternal(
  database: DatabaseSync,
  flags: TableFlags,
  query: Query,
  index: AliasIndex,
  start: number,
  end: number,
  limit: number,
  offset: number,
): Row[] {
  const { source, fromRuleTable } = primaryActivitySource(flags, query, index, start, end, {
    searchMode: "logs",
  });
  const cursor = logCursor({ database, flags, source, fromRuleTable, index }, query.sort, limit, offset);
  return Array.from(cursor.rows, cursor.decorate);
}

type RawLog = Omit<Row, "peers"> & { minute: number; payload?: string };

function logCursor(
  { database, flags, source, fromRuleTable, index }: Omit<ListSource, "id">,
  sort: Query["sort"],
  limit?: number,
  offset = 0,
  exportRows = false,
) {
  const rows = database
    .prepare(`SELECT * FROM ${source.sql}
      ORDER BY ${ORDER_ROW[sort]} DESC, last DESC, minute DESC, user, host, ip, network, outbound
      ${fromRuleTable ? ", rule, payload, chain" : ""}, down DESC, up DESC, hits DESC
      ${limit === undefined ? "" : "LIMIT ? OFFSET ?"}`)
    .iterate(...source.args, ...(limit === undefined ? [] : [limit, offset])) as IterableIterator<RawLog>;

  // Rule labels are page-only. IP/network are also CSV fields, even for exports > 50 rows.
  const lookupRule = !fromRuleTable && flags.ruleActivity && !exportRows && (limit ?? pageSize) <= 50
    ? database.prepare(`SELECT rule, payload, chain FROM rule_activity
        WHERE minute = ? AND user = ? AND host = ? AND outbound = ?
        ORDER BY (down + up) DESC LIMIT 1`)
    : null;

  const lookupActivityMeta = fromRuleTable && flags.activity
    ? database.prepare(`SELECT ip, network FROM activity
        WHERE minute = ? AND user = ? AND host = ? AND outbound = ?
        ORDER BY (down + up) DESC, ip, network LIMIT 1`)
    : null;

  function decorate(raw: RawLog) {
    let ip = String(raw.ip || "");
    let network = String(raw.network || "");
    if (lookupActivityMeta && (!ip || !network)) {
      const match = lookupActivityMeta.get(raw.minute, raw.user, raw.host, raw.outbound) as
        | { ip?: string; network?: string }
        | undefined;
      if (match) {
        if (!ip && match.ip) ip = String(match.ip);
        if (!network && match.network) network = String(match.network);
      }
    }
    const row: Row = {
      user: String(raw.user),
      host: String(raw.host),
      ip,
      network,
      outbound: String(raw.outbound),
      down: Number(raw.down),
      up: Number(raw.up),
      hits: Number(raw.hits),
      last: Number(raw.last),
      peers: 0,
    };
    const alias = resolveRowAlias(index, row.user, row.ip);
    if (alias) {
      row.aliasId = alias.id;
      row.aliasName = alias.name;
      row.aliasGroup = alias.group;
    }
    if (fromRuleTable) {
      if (raw.rule) row.rule = String(raw.rule);
      if (raw.payload) row.rulePayload = String(raw.payload);
      if (raw.chain) row.chain = String(raw.chain);
    } else if (lookupRule) {
      const ruleHit = lookupRule.get(raw.minute, raw.user, raw.host, raw.outbound) as
        | { rule?: string; payload?: string; chain?: string }
        | undefined;
      if (ruleHit?.rule) {
        row.rule = String(ruleHit.rule);
        if (ruleHit.payload) row.rulePayload = String(ruleHit.payload);
        if (ruleHit.chain) row.chain = String(ruleHit.chain);
      }
    }
    return row;
  }
  return { rows, decorate };
}

function computeCategories(
  database: DatabaseSync,
  flags: TableFlags,
  query: Query,
  index: AliasIndex,
  start: number,
  end: number,
): CategoryRow[] {
  const ignoreCategoryHost = query.group === "category" && Boolean(query.host) && Object.hasOwn(categoryLabels, query.host);
  const { source } = primaryActivitySource(flags, query, index, start, end, {
    ignoreHost: ignoreCategoryHost,
  });
  const rows = database
    .prepare(`SELECT host, ${SUM_SQL}, coalesce(sum(hits), 0) AS hits FROM ${source.sql} GROUP BY host`)
    .all(...source.args) as Array<{ host: string; down: number; up: number; hits: number }>;

  const byCategory = new Map<string, CategoryRow>();
  for (const row of rows) {
    const { id, label } = serviceCategory(row.host);
    let entry = byCategory.get(id);
    if (!entry) {
      entry = { category: id, label, down: 0, up: 0, sites: 0, hits: 0 };
      byCategory.set(id, entry);
    }
    entry.down += Number(row.down);
    entry.up += Number(row.up);
    entry.sites += 1;
    entry.hits += Number(row.hits);
  }
  return Array.from(byCategory.values()).sort((a, b) => (b.down + b.up) - (a.down + a.up) || a.category.localeCompare(b.category));
}

function computeNodes(
  database: DatabaseSync,
  flags: TableFlags,
  query: Query,
  index: AliasIndex,
  start: number,
  end: number,
): { nodeRows: NodeRow[]; directBytes: number; proxyBytes: number } {
  const { source, fromRuleTable } = primaryActivitySource(flags, query, index, start, end);
  const entity = entityKeyExpression(index, !fromRuleTable);
  const rows = database
    .prepare(`SELECT outbound, ${SUM_SQL}, coalesce(sum(hits), 0) AS hits,
      count(DISTINCT ${entity.sql}) AS users, count(DISTINCT host) AS sites,
      coalesce(max(last), 0) AS last
      FROM ${source.sql}
      GROUP BY outbound`)
    .all(...entity.args, ...source.args) as Array<{
      outbound: string; down: number; up: number; hits: number; users: number; sites: number; last: number;
    }>;

  const primaryGroup = new Map<string, string>();
  if (flags.ruleActivity) {
    const ruleWhere = buildFilterWhere(query, index, "rule");
    const rSrc = ruleSource(flags, start, end, ruleWhere);
    const groupRows = database
      .prepare(`SELECT outbound, chain, sum(down + up) AS total FROM ${rSrc.sql}
        WHERE chain != '' GROUP BY outbound, chain ORDER BY outbound, total DESC`)
      .all(...rSrc.args) as Array<{ outbound: string; chain: string; total: number }>;
    for (const row of groupRows) {
      if (!primaryGroup.has(row.outbound)) primaryGroup.set(row.outbound, String(row.chain));
    }
  }

  let directBytes = 0;
  let proxyBytes = 0;
  const nodeRows: NodeRow[] = rows.map(row => {
    const node = String(row.outbound);
    const down = Number(row.down);
    const up = Number(row.up);
    const direct = isDirectNode(node);
    if (direct) directBytes += down + up;
    else proxyBytes += down + up;
    return {
      node,
      group: primaryGroup.get(node) ?? "",
      down,
      up,
      hits: Number(row.hits),
      users: Number(row.users),
      sites: Number(row.sites),
      last: Number(row.last),
      isDirect: direct,
    };
  });

  nodeRows.sort(compareBySort(query.sort, row => row.node));
  return { nodeRows, directBytes, proxyBytes };
}

function computeRules(
  database: DatabaseSync,
  flags: TableFlags,
  query: Query,
  index: AliasIndex,
  start: number,
  end: number,
): { ruleRows: RuleRow[]; leakCount: number; leakBytes: number } {
  if (!flags.ruleActivity) return { ruleRows: [], leakCount: 0, leakBytes: 0 };
  const ruleWhere = buildFilterWhere(query, index, "rule");
  const rSrc = ruleSource(flags, start, end, ruleWhere);
  const entity = entityKeyExpression(index, false);
  const rows = database
    .prepare(`SELECT rule, payload, chain, outbound, ${SUM_SQL}, coalesce(sum(hits), 0) AS hits,
      count(DISTINCT ${entity.sql}) AS users, count(DISTINCT host) AS sites, coalesce(max(last), 0) AS last
      FROM ${rSrc.sql}
      GROUP BY rule, payload, chain, outbound`)
    .all(...entity.args, ...rSrc.args) as Array<{
      rule: string; payload: string; chain: string; outbound: string;
      down: number; up: number; hits: number; users: number; sites: number; last: number;
    }>;

  let leakCount = 0;
  let leakBytes = 0;
  const ruleRows: RuleRow[] = rows.map(row => {
    const rule = String(row.rule);
    const outbound = String(row.outbound);
    const down = Number(row.down);
    const up = Number(row.up);
    const isLeak = rule.trim().toUpperCase() === "MATCH" && !isDirectNode(outbound);
    if (isLeak) {
      leakCount += 1;
      leakBytes += down + up;
    }
    return {
      rule,
      payload: String(row.payload),
      chain: String(row.chain),
      outbound,
      down,
      up,
      hits: Number(row.hits),
      users: Number(row.users),
      sites: Number(row.sites),
      last: Number(row.last),
      isLeak,
    };
  });

  ruleRows.sort(compareBySort(query.sort, row => `${row.rule}:${row.payload}:${row.outbound}`));
  return { ruleRows, leakCount, leakBytes };
}

function computeCoverage(database: DatabaseSync, flags: TableFlags, start: number, end: number): Coverage {
  const tSrc = trafficSource(flags, start, end);
  const aSrc = activitySource(flags, start, end, { sql: "1 = 1", args: [] });
  const coreRow = database.prepare(`SELECT coalesce(sum(down + up), 0) AS total FROM ${tSrc.sql}`).get(...tSrc.args) as
    | { total?: number }
    | undefined;
  const actRow = database.prepare(`SELECT coalesce(sum(down + up), 0) AS total FROM ${aSrc.sql}`).get(...aSrc.args) as
    | { total?: number }
    | undefined;
  const coreBytes = Number(coreRow?.total ?? 0);
  const activityBytes = Number(actRow?.total ?? 0);
  const unattributedBytes = Math.max(0, coreBytes - activityBytes);
  const ratio = coreBytes > 0 ? Math.min(1, activityBytes / coreBytes) : (activityBytes > 0 ? 1 : 0);
  return { coreBytes, activityBytes, unattributedBytes, ratio };
}

function computeHeatmap(
  database: DatabaseSync,
  flags: TableFlags,
  query: Query,
  index: AliasIndex,
  global: boolean,
  start: number,
  end: number,
): HeatmapCell[] {
  const cells: HeatmapCell[] = [];
  for (let day = 0; day < 7; day++) {
    for (let hour = 0; hour < 24; hour++) {
      cells.push({ day, hour, down: 0, up: 0 });
    }
  }

  let rows: Array<{ local_hour: number; down: number; up: number }>;
  const hourExpr = `CAST((minute - ? + ${HOUR_SHIFT_OFFSET}) / 60 AS INTEGER) - ${HOUR_SHIFT_HOURS}`;
  if (global) {
    const tSrc = trafficSource(flags, start, end);
    rows = database
      .prepare(`SELECT ${hourExpr} AS local_hour, ${SUM_SQL} FROM ${tSrc.sql} GROUP BY 1`)
      .all(query.tzOffset, ...tSrc.args) as Array<{ local_hour: number; down: number; up: number }>;
  } else {
    const { source } = primaryActivitySource(flags, query, index, start, end);
    rows = database
      .prepare(`SELECT ${hourExpr} AS local_hour, ${SUM_SQL} FROM ${source.sql} GROUP BY 1`)
      .all(query.tzOffset, ...source.args) as Array<{ local_hour: number; down: number; up: number }>;
  }

  for (const row of rows) {
    const d = new Date(Number(row.local_hour) * 3_600_000);
    const day = (d.getUTCDay() + 6) % 7; // 0=Mon..6=Sun
    const hour = d.getUTCHours();
    const cell = cells[day * 24 + hour];
    if (cell) {
      cell.down += Number(row.down);
      cell.up += Number(row.up);
    }
  }
  return cells;
}

function computeSeries(
  database: DatabaseSync,
  flags: TableFlags,
  query: Query,
  index: AliasIndex,
  start: number,
  end: number,
  bucketStart: number,
  step: number,
  pointCount: number,
  seriesKeys?: string[],
): TrendSeries[] {
  if (seriesKeys?.length === 0) return [];
  const compareKeys = seriesKeys ?? splitCsv(query.compare).slice(0, 5);
  const mode: "nodes" | "users" | "sites" | "" =
    query.breakdown ||
    (compareKeys.length
      ? query.view === "nodes"
        ? "nodes"
        : query.view === "users"
          ? "users"
          : query.view === "sites"
            ? "sites"
            : "nodes"
      : "");

  if (!mode || pointCount === 0) return [];

  const comparing = !seriesKeys && compareKeys.length > 0;
  const filterOpts = {
    ignoreNode: comparing && mode === "nodes",
    ignoreUser: comparing && mode === "users",
    ignoreHost: comparing && mode === "sites",
  };
  const { source, fromRuleTable } = primaryActivitySource(flags, query, index, start, end, filterOpts);
  const bucketExpr = "CAST((minute - ?) / ? AS INTEGER)";

  if (mode === "nodes") {
    let targetKeys = compareKeys;
    if (!targetKeys.length) {
      const top = database
        .prepare(`SELECT outbound, sum(down + up) AS total FROM ${source.sql} GROUP BY outbound ORDER BY total DESC, outbound LIMIT 5`)
        .all(...source.args) as Array<{ outbound: string; total: number }>;
      targetKeys = top.map(row => String(row.outbound));
    }
    if (!targetKeys.length) return [];
    const placeholders = targetKeys.map(() => "?").join(",");
    const bucketRows = database
      .prepare(`SELECT outbound AS k, ${bucketExpr} AS bucket, coalesce(sum(down + up), 0) AS total
        FROM ${source.sql} WHERE outbound IN (${placeholders}) GROUP BY 1, 2`)
      .all(bucketStart, step, ...source.args, ...targetKeys) as Array<{ k: string; bucket: number; total: number }>;
    const map = new Map<string, number[]>();
    for (const key of targetKeys) map.set(key, new Array<number>(pointCount).fill(0));
    for (const row of bucketRows) {
      const arr = map.get(String(row.k));
      const idx = Number(row.bucket);
      if (arr && idx >= 0 && idx < pointCount) arr[idx] += Number(row.total);
    }
    return targetKeys.map(key => {
      const values = map.get(key)!;
      return { key, label: key, values, total: values.reduce((acc, v) => acc + v, 0) };
    });
  }

  if (mode === "users") {
    const entity = entityKeyExpression(index, !fromRuleTable);
    type Target = { key: string; label: string; entityKey: string };
    let targets: Target[] = [];
    if (compareKeys.length) {
      targets = compareKeys.map(term => {
        const alias = findAliasForTerm(index, term);
        if (alias) {
          return {
            key: term,
            label: alias.name,
            entityKey: index.useSqlCase ? `alias:${alias.id}` : alias.members[0] || term,
          };
        }
        return {
          key: term,
          label: term,
          entityKey: index.useSqlCase ? `raw:${term}` : term,
        };
      });
    } else {
      const top = database
        .prepare(`SELECT ${entity.sql} AS entity_key, min(user) AS raw_user, sum(down + up) AS total
          FROM ${source.sql} GROUP BY 1 ORDER BY total DESC, raw_user LIMIT 5`)
        .all(...entity.args, ...source.args) as Array<{ entity_key: string; raw_user: string; total: number }>;
      targets = top.map(row => {
        const ek = String(row.entity_key);
        if (index.useSqlCase && ek.startsWith("alias:")) {
          const alias = index.byId.get(ek.slice(6));
          if (alias) return { key: alias.members[0] || String(row.raw_user), label: alias.name, entityKey: ek };
        }
        const user = index.useSqlCase && ek.startsWith("raw:") ? ek.slice(4) : String(row.raw_user);
        return { key: user, label: user, entityKey: ek };
      });
    }
    if (!targets.length) return [];
    const entityKeys = Array.from(new Set(targets.map(t => t.entityKey)));
    const placeholders = entityKeys.map(() => "?").join(",");
    const bucketRows = database
      .prepare(`SELECT entity_key AS k, bucket, coalesce(sum(total), 0) AS total FROM (
        SELECT ${entity.sql} AS entity_key, ${bucketExpr} AS bucket, (down + up) AS total FROM ${source.sql}
      ) WHERE entity_key IN (${placeholders}) GROUP BY 1, 2`)
      .all(...entity.args, bucketStart, step, ...source.args, ...entityKeys) as Array<{ k: string; bucket: number; total: number }>;
    const byEntity = new Map<string, number[]>();
    for (const ek of entityKeys) byEntity.set(ek, new Array<number>(pointCount).fill(0));
    for (const row of bucketRows) {
      const arr = byEntity.get(String(row.k));
      const idx = Number(row.bucket);
      if (arr && idx >= 0 && idx < pointCount) arr[idx] += Number(row.total);
    }
    return targets.map(target => {
      const values = [...(byEntity.get(target.entityKey) ?? new Array<number>(pointCount).fill(0))];
      return { key: target.key, label: target.label, values, total: values.reduce((acc, v) => acc + v, 0) };
    });
  }

  // mode === "sites"
  if (query.group === "host") {
    let targetKeys = compareKeys;
    if (!targetKeys.length) {
      const top = database
        .prepare(`SELECT host, sum(down + up) AS total FROM ${source.sql} GROUP BY host ORDER BY total DESC, host LIMIT 5`)
        .all(...source.args) as Array<{ host: string; total: number }>;
      targetKeys = top.map(row => String(row.host));
    }
    if (!targetKeys.length) return [];
    const placeholders = targetKeys.map(() => "?").join(",");
    const bucketRows = database
      .prepare(`SELECT host AS k, ${bucketExpr} AS bucket, coalesce(sum(down + up), 0) AS total
        FROM ${source.sql} WHERE host IN (${placeholders}) GROUP BY 1, 2`)
      .all(bucketStart, step, ...source.args, ...targetKeys) as Array<{ k: string; bucket: number; total: number }>;
    const map = new Map<string, number[]>();
    for (const key of targetKeys) map.set(key, new Array<number>(pointCount).fill(0));
    for (const row of bucketRows) {
      const arr = map.get(String(row.k));
      const idx = Number(row.bucket);
      if (arr && idx >= 0 && idx < pointCount) arr[idx] += Number(row.total);
    }
    return targetKeys.map(key => {
      const values = map.get(key)!;
      return { key, label: key, values, total: values.reduce((acc, v) => acc + v, 0) };
    });
  }

  // sites with group === "root" or "category"
  const bucketRows = database
    .prepare(`SELECT host, ${bucketExpr} AS bucket, coalesce(sum(down + up), 0) AS total
      FROM ${source.sql} GROUP BY host, bucket`)
    .iterate(bucketStart, step, ...source.args);

  const totalsByKey = new Map<string, { label: string; values: number[]; total: number }>();
  const targets = new Set(query.group === "root" ? compareKeys.map(rootDomain) : compareKeys);
  for (const row of bucketRows) {
    const key = query.group === "root" ? rootDomain(String(row.host)) : serviceCategory(String(row.host)).id;
    if (targets.size && !targets.has(key)) continue;
    const label = query.group === "root" ? key : categoryLabel(key);
    let entry = totalsByKey.get(key);
    if (!entry) {
      entry = { label, values: new Array<number>(pointCount).fill(0), total: 0 };
      totalsByKey.set(key, entry);
    }
    const idx = Number(row.bucket);
    const val = Number(row.total);
    if (idx >= 0 && idx < pointCount) {
      entry.values[idx] += val;
      entry.total += val;
    }
  }

  if (compareKeys.length) {
    return compareKeys.map(rawKey => {
      const normalized = query.group === "root" ? rootDomain(rawKey) : rawKey;
      const entry = totalsByKey.get(normalized);
      const label = query.group === "category" ? categoryLabel(normalized) : normalized;
      return {
        key: rawKey,
        label: entry?.label ?? label,
        values: entry ? [...entry.values] : new Array<number>(pointCount).fill(0),
        total: entry?.total ?? 0,
      };
    });
  }

  return Array.from(totalsByKey.entries())
    .sort((a, b) => b[1].total - a[1].total || a[0].localeCompare(b[0]))
    .slice(0, 5)
    .map(([key, entry]) => ({ key, label: entry.label, values: entry.values, total: entry.total }));
}

function listContext(database: DatabaseSync, query: Query, now: number, options?: ReportOptions) {
  const { start, end } = windowFor(query, now, options?.billingDay);
  const flags = inspectTables(database);
  const index = buildAliasIndex(options?.aliases);
  return { start, end, flags, index };
}

function listSources(sources: ReportSource[], query: Query, now: number, options: ReportOptions) {
  return sources.map(({ database, billingDay, id }) => {
    const { start, end, flags, index } =
      listContext(database, query, now, { ...options, billingDay });
    const activity = primaryActivitySource(flags, query, index, start, end);
    return { id, database, flags, index, ...activity };
  });
}

type ListSource = ReturnType<typeof listSources>[number];

// Logs retain their source identity. Merge ordered SQLite cursors, advancing
// only the winning one. A deep page never creates a page * instances array.
function globalLogs(sources: ListSource[], query: Query, exportLimit?: number): Row[] {
  const offset = exportLimit === undefined ? (query.page - 1) * pageSize : 0;
  const limit = exportLimit ?? pageSize;
  const result: Row[] = [];
  const cursors = sources.map(src => ({
    id: src.id, ...logCursor(src, query.sort, undefined, 0, exportLimit !== undefined),
  }));
  try {
    const heads = cursors.map(cursor => cursor.rows.next());
    for (let i = 0; i < offset + limit; i++) {
      let winner = -1;
      for (const [j, head] of heads.entries()) {
        if (head.done) continue;
        const best = heads[winner]?.value;
        const diff = best && (sortMetric(head.value, query.sort) - sortMetric(best, query.sort) ||
          head.value.last - best.last);
        if (!best || diff > 0 || (diff === 0 && cursors[j].id < cursors[winner].id)) winner = j;
      }
      if (winner < 0) break;
      const cursor = cursors[winner];
      if (i >= offset) result.push({ ...cursor.decorate(heads[winner].value), instance: cursor.id });
      heads[winner] = cursor.rows.next();
    }
    return result;
  } finally {
    for (const cursor of cursors) cursor.rows.return?.();
  }
}

// Stream compact, filtered groups into a private SQLite temp table. Keeping the
// identity, IP and host until the final GROUP BY makes DISTINCT exact across
// instances. No raw log array or per-source ranking is sent to the main thread.
function stageRankings(db: DatabaseSync, sources: ListSource[], query: Query) {
  db.exec(`PRAGMA temp_store = FILE;
    CREATE TEMP TABLE ranked (
      entity_key TEXT, raw_user TEXT, ip TEXT, host TEXT, site TEXT,
      down INTEGER, up INTEGER, hits INTEGER, last INTEGER
    );
    BEGIN`);
  const insert = db.prepare("INSERT INTO ranked VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)");
  for (const { database, source, index, fromRuleTable } of sources) {
    const rows = database.prepare(`SELECT user, ip, host, ${SUM_SQL}, sum(hits) AS hits, max(last) AS last
      FROM ${source.sql} GROUP BY user, ip, host`).iterate(...source.args);
    for (const row of rows) {
      const host = String(row.host);
      const site = query.group === "root" ? rootDomain(host) : query.group === "category" ? serviceCategory(host).id : host;
      const user = String(row.user);
      const alias = resolveRowAlias(index, user, fromRuleTable ? undefined : String(row.ip));
      const key = alias ? `alias:${alias.id}` : `raw:${user}`;
      insert.run(key, alias?.members[0] ?? user, row.ip, host, site, row.down, row.up, row.hits, row.last);
    }
  }
  db.exec("COMMIT");
}

function globalRankings(sources: ListSource[], query: Query, exportLimit?: number) {
  const db = new DatabaseSync(":memory:");
  try {
    stageRankings(db, sources, query);
    const counts = db.prepare(`SELECT count(DISTINCT entity_key) AS users, count(DISTINCT host) AS sites
      ${query.group === "host" ? "" : ", count(DISTINCT site) AS groups"} FROM ranked`).get()!;
    const count = Number(query.view === "users" ? counts.users : counts.groups ?? counts.sites);
    const overview = query.view === "overview";
    const limit = exportLimit ?? (overview ? 5 : pageSize);
    const offset = overview || exportLimit !== undefined ? 0 : (query.page - 1) * pageSize;
    const overflow = exportLimit !== undefined && count > exportLimit;
    const order = ORDER_AGG[query.sort];
    const totals = `${SUM_SQL}, sum(hits) AS hits, max(last) AS last`;
    let users: Row[] = [];
    let sites: Row[] = [];
    if (!overflow && (overview || query.view === "users") && offset < Number(counts.users)) {
      const rows = db.prepare(`SELECT entity_key, min(raw_user) AS raw_user,
        CASE WHEN count(DISTINCT ip) = 1 THEN min(ip) ELSE count(DISTINCT ip) || ' 个 IP' END AS ip,
        count(DISTINCT host) AS peers, ${totals} FROM ranked
        GROUP BY entity_key ORDER BY ${order} DESC, raw_user, entity_key LIMIT ? OFFSET ?`)
        .iterate(limit, offset) as IterableIterator<Parameters<typeof decorateUserRow>[0]>;
      // Staging always writes the canonical alias:/raw: keys, even for the JS fallback.
      const index = { ...sources[0].index, useSqlCase: true };
      users = Array.from(rows, row => decorateUserRow(row, index));
    }
    if (!overflow && (overview || query.view === "sites") && offset < count) {
      const rows = db.prepare(`SELECT site, min(host) AS host, count(DISTINCT entity_key) AS peers,
        ${totals} FROM ranked GROUP BY site ORDER BY ${order} DESC, site LIMIT ? OFFSET ?`)
        .iterate(limit, offset);
      sites = Array.from(rows, row => ({
        user: "", ip: "", network: "", outbound: "",
        host: query.group === "category" ? categoryLabel(String(row.site)) : String(row.site),
        category: query.group === "category" ? String(row.site) : serviceCategory(String(row.host)).id,
        down: Number(row.down), up: Number(row.up), hits: Number(row.hits), last: Number(row.last), peers: Number(row.peers),
      }));
    }
    let seriesKeys: string[] | undefined;
    if (exportLimit === undefined && !query.compare && (query.breakdown === "users" || query.breakdown === "sites")) {
      const byUser = query.breakdown === "users";
      const group = byUser ? "entity_key" : "site";
      const key = byUser ? "min(raw_user)" : "site";
      seriesKeys = db.prepare(`SELECT ${key} AS name FROM ranked GROUP BY ${group}
        ORDER BY sum(down + up) DESC, name, ${group} LIMIT 5`).all().map(row => String(row.name));
    }
    return { users, sites, count, overflow, seriesKeys, userCount: Number(counts.users), siteCount: Number(counts.sites) };
  } finally {
    db.close();
  }
}

export function listRowsAll(sources: ReportSource[], query: Query, now: number, options: ReportOptions, limit: number) {
  const inputs = listSources(sources, query, now, options);
  if (query.view === "logs") {
    let count = 0;
    for (const { database, source } of inputs) {
      count += Number(database.prepare(`SELECT count(*) AS n FROM ${source.sql}`).get(...source.args)!.n);
      if (count > limit) return null;
    }
    return globalLogs(inputs, query, limit);
  }
  const ranks = globalRankings(inputs, query, limit);
  if (ranks.overflow) return null;
  return query.view === "users" ? ranks.users : ranks.sites;
}

export function listRows(
  database: DatabaseSync,
  query: Query,
  now: number,
  view: "users" | "sites" | "logs",
  limit: number,
  options?: ReportOptions,
): Row[] {
  const { start, end, flags, index } = listContext(database, query, now, options);
  const offset = query.view === "overview" || limit !== pageSize ? 0 : (query.page - 1) * pageSize;

  if (view === "logs") {
    return listLogsInternal(database, flags, query, index, start, end, limit, offset);
  }
  if (view === "users") {
    return listUsersInternal(database, flags, query, index, start, end, limit, offset);
  }
  return listSitesInternal(database, flags, query, index, start, end, limit, offset).rows;
}

export function listNodeRows(
  database: DatabaseSync,
  query: Query,
  now: number,
  options?: ReportOptions,
): NodeRow[] {
  const { start, end, flags, index } = listContext(database, query, now, options);
  return computeNodes(database, flags, query, index, start, end).nodeRows;
}

export function listRuleRows(
  database: DatabaseSync,
  query: Query,
  now: number,
  options?: ReportOptions,
): RuleRow[] {
  const { start, end, flags, index } = listContext(database, query, now, options);
  return computeRules(database, flags, query, index, start, end).ruleRows;
}

function needsPoints(query: Query) {
  return query.view === "overview" || query.view === "nodes" ||
    Boolean(query.user || query.host || query.breakdown || query.compare);
}

export function report(
  database: DatabaseSync,
  query: Query,
  now: number,
  options?: ReportOptions,
  activeUsers?: StatementSync,
): Omit<Report, "status"> {
  const window = windowFor(query, now, options?.billingDay);
  const { start, end, duration } = window;
  const { start: bucketStart, step } = options?.buckets ?? window;
  const flags = inspectTables(database);
  const index = buildAliasIndex(options?.aliases);
  const overview = query.view === "overview";
  const nodes = distinctNodes(database, flags, start, end);

  const global =
    !query.user &&
    !query.host &&
    !query.node &&
    !query.directOnly &&
    !query.excludeNode &&
    !query.excludeUser &&
    !query.direction &&
    !query.minBytes &&
    !query.search &&
    !query.rule;

  function totals(first: number, last: number): Totals & { records: number } {
    const { source, fromRuleTable } = primaryActivitySource(flags, query, index, first, last);
    const entity = entityKeyExpression(index, !fromRuleTable);
    const row = database
      .prepare(`SELECT ${SUM_SQL}, count(DISTINCT ${entity.sql}) AS users, count(DISTINCT host) AS sites,
        coalesce(sum(hits),0) AS hits, count(*) AS records FROM ${source.sql}`)
      .get(...entity.args, ...source.args) as Totals & { records: number };
    const result = {
      down: Number(row.down),
      up: Number(row.up),
      users: Number(row.users),
      sites: Number(row.sites),
      hits: Number(row.hits),
      records: Number(row.records),
    };
    // The overview's comparison period has its own per-instance bounds.
    // Reserve bucket -1 for its distinct user count across those windows.
    if (activeUsers && first < start && result.users) {
      result.users = 0;
      const keys = database.prepare(`SELECT DISTINCT ${entity.sql} AS k FROM ${source.sql}`);
      for (const { k } of keys.iterate(...entity.args, ...source.args)) {
        result.users += Number(activeUsers.run(-1, k).changes);
      }
    }
    if (global) {
      const tSrc = trafficSource(flags, first, last);
      const tRow = database.prepare(`SELECT ${SUM_SQL} FROM ${tSrc.sql}`).get(...tSrc.args) as { down: number; up: number };
      result.down = Number(tRow.down);
      result.up = Number(tRow.up);
    }
    return result;
  }

  const current = totals(start, end);
  const previousStart = overview && query.billingScope && query.from
    ? windowFor({ ...query, from: start - duration, to: start }, now, options?.billingDay).start
    : start - duration;
  const previous = overview ? totals(previousStart, start) : current;

  const needPoints = needsPoints(query);

  const points: Point[] = [];
  if (needPoints) {
    for (let minute = bucketStart; minute < end; minute += step) {
      points.push({ minute, up: 0, down: 0, users: 0 });
    }
    const { source, fromRuleTable } = primaryActivitySource(flags, query, index, start, end);
    const entity = entityKeyExpression(index, !fromRuleTable);
    const bucket = "CAST((minute - ?) / ? AS INTEGER) AS bucket";
    const users = activeUsers ? entity.sql : `count(DISTINCT ${entity.sql})`;
    const grouped = database
      .prepare(`SELECT ${bucket}, ${SUM_SQL}, ${users} AS users
        FROM ${source.sql} GROUP BY 1${activeUsers ? ", 4" : ""}`)
      .iterate(bucketStart, step, ...entity.args, ...source.args);
    for (const row of grouped) {
      const idx = Number(row.bucket);
      const point = points[idx];
      if (!point) continue;
      point.users += Number(activeUsers ? activeUsers.run(idx, row.users).changes : row.users);
      if (!global) {
        point.down += Number(row.down);
        point.up += Number(row.up);
      }
    }
    if (global) {
      const tSrc = trafficSource(flags, start, end);
      const network = database
        .prepare(`SELECT ${bucket}, ${SUM_SQL} FROM ${tSrc.sql} GROUP BY 1`)
        .all(bucketStart, step, ...tSrc.args) as Array<{ bucket: number; down: number; up: number }>;
      for (const row of network) {
        const point = points[Number(row.bucket)];
        if (!point) continue;
        point.down = Number(row.down);
        point.up = Number(row.up);
      }
    }
  }

  const limit = options?.rowLimit ?? (overview ? 5 : pageSize);
  const offset = options?.rowLimit !== undefined || overview ? 0 : (query.page - 1) * pageSize;

  const users =
    limit && (overview || query.view === "users")
      ? listUsersInternal(database, flags, query, index, start, end, limit, offset)
      : [];

  let sites: Row[] = [];
  let siteGroupCount: number | null = null;
  if (limit && (overview || query.view === "sites")) {
    const res = listSitesInternal(database, flags, query, index, start, end, limit, offset);
    sites = res.rows;
    siteGroupCount = res.totalGroups;
  }

  const logs =
    limit && query.view === "logs"
      ? listLogsInternal(database, flags, query, index, start, end, limit, offset)
      : [];

  const { nodeRows, directBytes, proxyBytes } = computeNodes(database, flags, query, index, start, end);
  const { ruleRows, leakCount, leakBytes } = computeRules(database, flags, query, index, start, end);
  const coverage = computeCoverage(database, flags, start, end);

  const categories =
    overview || query.view === "sites"
      ? computeCategories(database, flags, query, index, start, end)
      : [];

  const heatmap = overview
    ? computeHeatmap(database, flags, query, index, global, start, end)
    : [];

  const series = needPoints
    ? computeSeries(database, flags, query, index, start, end,
        bucketStart, step, points.length, options?.seriesKeys)
    : [];

  const count =
    query.view === "users"
      ? current.users
      : query.view === "sites"
        ? (siteGroupCount ?? current.sites)
        : query.view === "nodes"
          ? nodeRows.length
          : query.view === "rules"
            ? ruleRows.length
            : current.records;

  return {
    current,
    previous,
    points,
    nodes,
    step,
    end,
    users,
    sites,
    logs,
    count,
    directBytes,
    proxyBytes,
    coverage,
    nodeRows: overview || query.view === "nodes" ? nodeRows : [],
    ruleRows: query.view === "rules" ? ruleRows : [],
    leakCount,
    leakBytes,
    categories,
    heatmap,
    series,
  };
}

function topNodeKeys(sources: ListSource[]) {
  const totals = new Map<string, number>();
  for (const { database, source } of sources) {
    for (const row of database.prepare(`SELECT outbound, sum(down + up) AS total FROM ${source.sql}
      GROUP BY outbound`).iterate(...source.args)) {
      const key = String(row.outbound);
      totals.set(key, (totals.get(key) ?? 0) + Number(row.total));
    }
  }
  return Array.from(totals).sort(([a, x], [b, y]) => y - x || a.localeCompare(b)).slice(0, 5).map(([key]) => key);
}

export function reportAll(sources: ReportSource[], query: Query, now: number, options: ReportOptions) {
  if (!sources.length) return mergeReports([], query);
  const windows = sources.map(src => windowFor(query, now, src.billingDay));
  // All windows end at the same minute. The longest sets the resolution,
  // including for sources that only overlap part of the first visible bucket.
  const buckets = {
    start: Math.min(...windows.map(win => win.start)),
    step: Math.max(...windows.map(win => win.step)),
  };
  const auto = query.compare || options.seriesKeys ? "" : query.breakdown;
  const needRanks = (options.rowLimit !== 0 && (query.view === "users" || query.view === "sites" || query.view === "overview")) ||
    auto === "users" || auto === "sites";
  const inputs = needRanks || auto || query.view === "logs" ? listSources(sources, query, now, options) : [];
  const ranks = needRanks ? globalRankings(inputs, query) : undefined;
  const seriesKeys = options.seriesKeys ?? (auto === "nodes" ? topNodeKeys(inputs) : ranks?.seriesKeys);
  const scratch = sources.length > 1 && needsPoints(query) ? new DatabaseSync(":memory:") : undefined;
  try {
    // A spillable index avoids retaining one JS set of users per time bucket.
    scratch?.exec(`PRAGMA temp_store = FILE;
      CREATE TEMP TABLE active (bucket INTEGER, user TEXT, PRIMARY KEY (bucket, user)) WITHOUT ROWID;
      BEGIN`);
    const active = scratch?.prepare("INSERT OR IGNORE INTO active VALUES (?, ?)");
    const entries = sources.map(({ id, name, database, billingDay }) => ({
      id, name, report: report(database, query, now, { ...options, billingDay, rowLimit: 0, buckets, seriesKeys }, active),
    }));
    return mergeReports(entries, query, { ranks, inputs });
  } finally {
    scratch?.close();
  }
}

function mergeTotals(list: Array<Totals & { records?: number }>): Totals & { records: number } {
  const result = { down: 0, up: 0, users: 0, sites: 0, hits: 0, records: 0 };
  for (const item of list) {
    result.down += item.down;
    result.up += item.up;
    result.users += item.users;
    result.sites += item.sites;
    result.hits += item.hits;
    result.records += item.records ?? 0;
  }
  return result;
}

type ReportEntry = { id: string; name: string; report: Omit<Report, "status"> };

export function mergeReports(
  entries: ReportEntry[],
  query: Query,
  lists?: { inputs: ListSource[]; ranks?: ReturnType<typeof globalRankings> },
): Omit<Report, "status"> {
  if (!entries.length) {
    const empty = { down: 0, up: 0, users: 0, sites: 0, hits: 0, records: 0 };
    return {
      current: empty,
      previous: empty,
      points: [],
      nodes: [],
      step: 0,
      end: 0,
      users: [],
      sites: [],
      logs: [],
      count: 0,
      directBytes: 0,
      proxyBytes: 0,
      coverage: { coreBytes: 0, activityBytes: 0, unattributedBytes: 0, ratio: 0 },
      nodeRows: [],
      ruleRows: [],
      leakCount: 0,
      leakBytes: 0,
      categories: [],
      heatmap: [],
      series: [],
      instanceShares: [],
    };
  }

  const overview = query.view === "overview";
  const current = mergeTotals(entries.map(e => e.report.current as Totals & { records?: number }));
  const previous = mergeTotals(entries.map(e => e.report.previous as Totals & { records?: number }));
  if (lists?.ranks) {
    current.users = lists.ranks.userCount;
    current.sites = lists.ranks.siteCount;
    if (!overview) {
      previous.users = current.users;
      previous.sites = current.sites;
    }
  }
  const steps = [...new Set(entries.map(e => e.report.step))];
  // reportAll supplies one grid. Standalone reports can only be coarsened:
  // choose a common multiple so no input interval needs to be split.
  const step = steps.length === 1 ? steps[0] :
    BUCKET_STEPS.find(size => steps.every(s => !s || size % s === 0)) ?? Math.max(...steps);
  const end = Math.max(...entries.map(e => e.report.end));

  const origin = Math.min(...entries.map(e => e.report.points[0]?.minute ?? Infinity));
  const points: Point[] = [];
  for (let minute = origin; step > 0 && minute < end; minute += step) {
    points.push({ minute, down: 0, up: 0, users: 0 });
  }
  const bucketIndex = (minute: number) => Math.floor((minute - origin) / step);
  for (const entry of entries) {
    for (const point of entry.report.points) {
      const merged = points[bucketIndex(point.minute)];
      if (!merged) continue;
      merged.down += point.down;
      merged.up += point.up;
      merged.users += point.users;
    }
  }

  // Merge nodes list
  const nodeSet = new Set<string>();
  for (const entry of entries) {
    for (const node of entry.report.nodes) nodeSet.add(node);
  }
  const nodes = Array.from(nodeSet).sort();

  // Direct/proxy bytes & coverage
  let directBytes = 0;
  let proxyBytes = 0;
  let coreBytes = 0;
  let activityBytes = 0;
  let leakBytes = 0;
  let leakCountSum = 0;

  for (const entry of entries) {
    directBytes += entry.report.directBytes ?? 0;
    proxyBytes += entry.report.proxyBytes ?? 0;
    coreBytes += entry.report.coverage?.coreBytes ?? 0;
    activityBytes += entry.report.coverage?.activityBytes ?? 0;
    leakBytes += entry.report.leakBytes ?? 0;
    leakCountSum += entry.report.leakCount ?? 0;
  }
  const unattributedBytes = Math.max(0, coreBytes - activityBytes);
  const ratio = coreBytes > 0 ? Math.min(1, activityBytes / coreBytes) : (activityBytes > 0 ? 1 : 0);
  const coverage: Coverage = { coreBytes, activityBytes, unattributedBytes, ratio };

  // Merge nodeRows
  const nodeRowMap = new Map<string, NodeRow>();
  for (const entry of entries) {
    for (const row of entry.report.nodeRows ?? []) {
      let merged = nodeRowMap.get(row.node);
      if (!merged) {
        merged = { ...row };
        nodeRowMap.set(row.node, merged);
      } else {
        if (row.group && (!merged.group || row.group < merged.group)) merged.group = row.group;
        merged.down += row.down;
        merged.up += row.up;
        merged.hits += row.hits;
        merged.users += row.users;
        merged.sites += row.sites;
        merged.last = Math.max(merged.last, row.last);
      }
    }
  }
  const nodeRows = Array.from(nodeRowMap.values()).sort(compareBySort(query.sort, row => row.node));

  // Merge ruleRows
  const ruleRowMap = new Map<string, RuleRow>();
  for (const entry of entries) {
    for (const row of entry.report.ruleRows ?? []) {
      const key = `${row.rule}\0${row.payload}\0${row.chain}\0${row.outbound}`;
      let merged = ruleRowMap.get(key);
      if (!merged) {
        merged = { ...row };
        ruleRowMap.set(key, merged);
      } else {
        merged.down += row.down;
        merged.up += row.up;
        merged.hits += row.hits;
        merged.users += row.users;
        merged.sites += row.sites;
        merged.last = Math.max(merged.last, row.last);
      }
    }
  }
  const ruleRows = Array.from(ruleRowMap.values()).sort(
    compareBySort(query.sort, row => `${row.rule}\0${row.payload}\0${row.outbound}\0${row.chain}`),
  );
  const leakCount = ruleRows.length ? ruleRows.filter(r => r.isLeak).length : leakCountSum;

  // Merge categories
  const catMap = new Map<string, CategoryRow>();
  for (const entry of entries) {
    for (const cat of entry.report.categories ?? []) {
      let merged = catMap.get(cat.category);
      if (!merged) {
        merged = { ...cat };
        catMap.set(cat.category, merged);
      } else {
        merged.down += cat.down;
        merged.up += cat.up;
        merged.sites += cat.sites;
        merged.hits += cat.hits;
      }
    }
  }
  const categories = Array.from(catMap.values()).sort(
    (a, b) => (b.down + b.up) - (a.down + a.up) || a.category.localeCompare(b.category),
  );

  // Merge heatmap
  const hasHeatmap = entries.some(e => (e.report.heatmap?.length ?? 0) > 0);
  const heatmap: HeatmapCell[] = [];
  if (hasHeatmap) {
    for (let day = 0; day < 7; day++) {
      for (let hour = 0; hour < 24; hour++) {
        heatmap.push({ day, hour, down: 0, up: 0 });
      }
    }
    for (const entry of entries) {
      for (const cell of entry.report.heatmap ?? []) {
        const target = heatmap[cell.day * 24 + cell.hour];
        if (target) {
          target.down += cell.down;
          target.up += cell.up;
        }
      }
    }
  }

  // Merge series aligned to merged points
  const seriesMap = new Map<string, TrendSeries>();
  for (const entry of entries) {
    const srcPoints = entry.report.points;
    for (const s of entry.report.series ?? []) {
      let merged = seriesMap.get(s.key);
      if (!merged) {
        merged = { key: s.key, label: s.label, values: new Array<number>(points.length).fill(0), total: 0 };
        seriesMap.set(s.key, merged);
      }
      for (let i = 0; i < s.values.length && i < srcPoints.length; i++) {
        const idx = bucketIndex(srcPoints[i].minute);
        if (points[idx]) {
          merged.values[idx] += s.values[i];
          merged.total += s.values[i];
        }
      }
    }
  }
  let series: TrendSeries[];
  // Keep the SQL ranking's tie order instead of applying a second locale sort.
  const compareKeys = lists?.ranks?.seriesKeys ?? splitCsv(query.compare).slice(0, 5);
  if (compareKeys.length) {
    series = compareKeys
      .map(key => seriesMap.get(key))
      .filter((item): item is TrendSeries => Boolean(item));
  } else {
    series = Array.from(seriesMap.values())
      .sort((a, b) => b.total - a.total || a.key.localeCompare(b.key))
      .slice(0, 5);
  }

  const rows = lists ? lists.ranks : mergeProvidedRows(entries, query);
  const count = query.view === "users" || query.view === "sites"
    ? rows?.count ?? 0
    : query.view === "nodes" ? nodeRows.length
    : query.view === "rules" ? ruleRows.length
    : entries.reduce((sum, entry) => sum + entry.report.count, 0);
  const logs = query.view === "logs" && (query.page - 1) * pageSize < count
    ? lists ? globalLogs(lists.inputs, query) : mergeProvidedLogs(entries, query)
    : [];

  const instanceShares: InstanceShare[] = entries
    .map(entry => ({
      id: entry.id,
      name: entry.name,
      down: entry.report.current.down,
      up: entry.report.current.up,
      users: entry.report.current.users,
      hits: entry.report.current.hits,
    }))
    .sort((a, b) => (b.down + b.up) - (a.down + a.up) || a.id.localeCompare(b.id));

  return {
    current,
    previous,
    points,
    nodes,
    step,
    end,
    users: rows?.users ?? [],
    sites: rows?.sites ?? [],
    logs,
    count,
    directBytes,
    proxyBytes,
    coverage,
    nodeRows: overview || query.view === "nodes" ? nodeRows : [],
    ruleRows: query.view === "rules" ? ruleRows : [],
    leakCount,
    leakBytes,
    categories,
    heatmap,
    series,
    instanceShares,
  };
}

// For callers supplying complete, materialized reports. Database-backed
// pagination always uses globalRankings/globalLogs before discarding any rows.
function mergeProvidedRows(entries: ReportEntry[], query: Query) {
  const overview = query.view === "overview";
  const userMap = new Map<string, Row & { _ips: Set<string> }>();
  for (const entry of entries) {
    for (const row of entry.report.users) {
      const key = row.aliasId ? `alias:${row.aliasId}` : `user:${row.user}`;
      let merged = userMap.get(key);
      if (!merged) {
        const ips = new Set<string>();
        if (row.ip && !row.ip.endsWith(" 个 IP")) ips.add(row.ip);
        merged = { ...row, _ips: ips };
        userMap.set(key, merged);
      } else {
        if (row.ip && !row.ip.endsWith(" 个 IP")) merged._ips.add(row.ip);
        merged.down += row.down;
        merged.up += row.up;
        merged.hits += row.hits;
        merged.peers += row.peers;
        merged.last = Math.max(merged.last, row.last);
        if (merged._ips.size > 1) merged.ip = `${merged._ips.size} 个 IP`;
        else if (merged._ips.size === 1) merged.ip = Array.from(merged._ips)[0];
        else if (row.ip && row.ip !== merged.ip) merged.ip = "多 IP";
      }
    }
  }
  const allUsers: Row[] = Array.from(userMap.values())
    .map(({ _ips: _ignored, ...row }) => row)
    .sort(compareBySort(query.sort, row => row.user));

  // Merge sites
  const siteMap = new Map<string, Row>();
  for (const entry of entries) {
    for (const row of entry.report.sites) {
      const key = row.host;
      let merged = siteMap.get(key);
      if (!merged) {
        merged = { ...row };
        siteMap.set(key, merged);
      } else {
        merged.down += row.down;
        merged.up += row.up;
        merged.hits += row.hits;
        merged.peers += row.peers;
        merged.last = Math.max(merged.last, row.last);
      }
    }
  }
  const allSites = Array.from(siteMap.values()).sort(compareBySort(query.sort, row => row.host));

  const limit = overview ? 5 : pageSize;
  const offset = overview ? 0 : (query.page - 1) * pageSize;
  return {
    users: overview || query.view === "users" ? allUsers.slice(offset, offset + limit) : [],
    sites: overview || query.view === "sites" ? allSites.slice(offset, offset + limit) : [],
    count: query.view === "users" ? allUsers.length : allSites.length,
  };
}

function mergeProvidedLogs(entries: ReportEntry[], query: Query) {
  const offset = (query.page - 1) * pageSize;
  return entries.flatMap(entry => entry.report.logs.map(row => ({ ...row, instance: row.instance || entry.id })))
    .sort((a, b) => sortMetric(b, query.sort) - sortMetric(a, query.sort) || b.last - a.last ||
      a.instance.localeCompare(b.instance))
    .slice(offset, offset + pageSize);
}
