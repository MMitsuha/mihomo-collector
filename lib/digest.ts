import type { DatabaseSync } from "node:sqlite";
import { rootDomain, serviceCategory } from "./domains.ts";
import type { MetaStore } from "./meta.ts";
import {
  isDirectNode,
  type DeviceAlias,
  type DigestReport,
  type NodeRow,
  type Row,
  type RuleRow,
  type Totals,
} from "./model.ts";

export type DigestSource = {
  id: string;
  name: string;
  database: DatabaseSync;
};

export type DigestOptions = {
  instance: string;
  instanceName: string;
  period: "week" | "month";
  offset: number;
  now: number;
  tzOffset?: number;
};

export function digestWindow(
  period: "week" | "month",
  offset: number,
  now: number,
  tzOffset = -480,
): { start: number; end: number; prevStart: number; prevEnd: number } {
  const safeOffset = Number.isFinite(offset) ? Math.trunc(offset) : 0;
  const safeTz = Number.isInteger(tzOffset) && tzOffset >= -840 && tzOffset <= 840 ? tzOffset : -480;
  const localNow = new Date(now - safeTz * 60000);
  const year = localNow.getUTCFullYear();
  const month = localNow.getUTCMonth();
  const day = localNow.getUTCDate();

  let startLocalMs: number;
  let fullEndLocalMs: number;
  let prevStartLocalMs: number;

  if (period === "week") {
    const weekday = (localNow.getUTCDay() + 6) % 7; // 0 = Monday .. 6 = Sunday
    const currentMondayMs = Date.UTC(year, month, day - weekday);
    const weekMs = 7 * 86400000;
    startLocalMs = currentMondayMs + safeOffset * weekMs;
    fullEndLocalMs = startLocalMs + weekMs;
    prevStartLocalMs = startLocalMs - weekMs;
  } else {
    startLocalMs = Date.UTC(year, month + safeOffset, 1);
    fullEndLocalMs = Date.UTC(year, month + safeOffset + 1, 1);
    prevStartLocalMs = Date.UTC(year, month + safeOffset - 1, 1);
  }

  const start = Math.floor((startLocalMs + safeTz * 60000) / 60000);
  const fullEnd = Math.floor((fullEndLocalMs + safeTz * 60000) / 60000);
  const prevStart = Math.floor((prevStartLocalMs + safeTz * 60000) / 60000);
  const prevEnd = start;
  const nowEnd = Math.floor(now / 60000) + 1;
  const end = safeOffset === 0 ? Math.min(fullEnd, Math.max(start + 1, nowEnd)) : fullEnd;

  return { start, end, prevStart, prevEnd };
}

function hasTable(database: DatabaseSync, name: string): boolean {
  const row = database
    .prepare("SELECT 1 AS found FROM sqlite_master WHERE type = 'table' AND name = ?")
    .get(name);
  return Boolean(row);
}

function pad2(n: number): string {
  return String(n).padStart(2, "0");
}

function formatLocalDateTime(minute: number, tzOffset: number): string {
  const d = new Date(minute * 60000 - tzOffset * 60000);
  return `${d.getUTCFullYear()}-${pad2(d.getUTCMonth() + 1)}-${pad2(d.getUTCDate())} ${pad2(d.getUTCHours())}:${pad2(d.getUTCMinutes())}`;
}

function formatBytes(value: number): string {
  if (!Number.isFinite(value) || value <= 0) return "0 B";
  const units = ["B", "KB", "MB", "GB", "TB"];
  let size = value;
  let unit = 0;
  while (size >= 1000 && unit < units.length - 1) {
    size /= 1000;
    unit++;
  }
  const digits = unit === 0 ? 0 : size >= 100 ? 0 : size >= 10 ? 1 : 2;
  return `${size.toFixed(digits)} ${units[unit]}`;
}

function formatChange(current: number, previous: number): string {
  if (previous <= 0) return current > 0 ? "新增" : "持平";
  const pct = ((current - previous) / previous) * 100;
  const sign = pct > 0 ? "+" : "";
  return `${sign}${pct.toFixed(1)}%`;
}

type ActivityRow = {
  user: string;
  host: string;
  ip: string;
  outbound: string;
  down: number;
  up: number;
  hits: number;
  last: number;
};

type RuleAggRow = {
  rule: string;
  payload: string;
  chain: string;
  outbound: string;
  user: string;
  host: string;
  down: number;
  up: number;
  hits: number;
  last: number;
};

function queryTotalsForWindow(
  sources: DigestSource[],
  aliasMap: Map<string, DeviceAlias>,
  start: number,
  end: number,
): Totals {
  let down = 0;
  let up = 0;
  let hits = 0;
  const users = new Set<string>();
  const sites = new Set<string>();

  for (const { database } of sources) {
    const hasTrafficHourly = hasTable(database, "traffic_hourly");
    const hasActivityHourly = hasTable(database, "activity_hourly");

    let coreDown = 0;
    let coreUp = 0;
    const tMin = database
      .prepare("SELECT coalesce(sum(down), 0) AS down, coalesce(sum(up), 0) AS up FROM traffic WHERE minute >= ? AND minute < ?")
      .get(start, end) as { down: number; up: number };
    coreDown += Number(tMin.down);
    coreUp += Number(tMin.up);
    if (hasTrafficHourly) {
      const tHr = database
        .prepare("SELECT coalesce(sum(down), 0) AS down, coalesce(sum(up), 0) AS up FROM traffic_hourly WHERE hour * 60 >= ? AND hour * 60 < ?")
        .get(start, end) as { down: number; up: number };
      coreDown += Number(tHr.down);
      coreUp += Number(tHr.up);
    }

    let actDown = 0;
    let actUp = 0;
    const scanActivity = (rows: Array<{ user: string; ip: string; host: string; down: number; up: number; hits: number }>) => {
      for (const row of rows) {
        actDown += Number(row.down);
        actUp += Number(row.up);
        hits += Number(row.hits);
        const alias = aliasMap.get(row.user) ?? aliasMap.get(row.ip);
        users.add(alias ? `alias:${alias.id}` : `raw:${row.user}`);
        sites.add(row.host);
      }
    };
    scanActivity(
      database
        .prepare("SELECT user, ip, host, sum(down) AS down, sum(up) AS up, sum(hits) AS hits FROM activity WHERE minute >= ? AND minute < ? GROUP BY user, ip, host")
        .all(start, end) as Array<{ user: string; ip: string; host: string; down: number; up: number; hits: number }>,
    );
    if (hasActivityHourly) {
      scanActivity(
        database
          .prepare("SELECT user, ip, host, sum(down) AS down, sum(up) AS up, sum(hits) AS hits FROM activity_hourly WHERE hour * 60 >= ? AND hour * 60 < ? GROUP BY user, ip, host")
          .all(start, end) as Array<{ user: string; ip: string; host: string; down: number; up: number; hits: number }>,
      );
    }

    if (coreDown + coreUp > 0) {
      down += coreDown;
      up += coreUp;
    } else {
      down += actDown;
      up += actUp;
    }
  }

  return { down, up, users: users.size, sites: sites.size, hits };
}

export function buildDigest(
  sources: DigestSource[],
  meta: MetaStore,
  options: DigestOptions,
): DigestReport {
  const tzOffset = Number.isInteger(options.tzOffset) ? options.tzOffset! : -480;
  const { start, end, prevStart, prevEnd } = digestWindow(options.period, options.offset, options.now, tzOffset);
  const aliasMap = meta.resolveAliasMap();

  const current = queryTotalsForWindow(sources, aliasMap, start, end);
  const previous = queryTotalsForWindow(sources, aliasMap, prevStart, prevEnd);

  let directBytes = 0;
  let proxyBytes = 0;

  const dayTotals = new Map<string, number>();
  const hourTotals = new Map<number, number>();

  const userAgg = new Map<
    string,
    {
      primaryUser: string;
      primaryUserBytes: number;
      alias?: DeviceAlias;
      ips: Set<string>;
      hosts: Set<string>;
      down: number;
      up: number;
      hits: number;
      last: number;
    }
  >();

  const siteAgg = new Map<
    string,
    {
      users: Set<string>;
      down: number;
      up: number;
      hits: number;
      last: number;
    }
  >();

  const nodeAgg = new Map<
    string,
    {
      users: Set<string>;
      sites: Set<string>;
      down: number;
      up: number;
      hits: number;
      last: number;
      chains: Map<string, number>;
    }
  >();

  const ruleAgg = new Map<
    string,
    {
      rule: string;
      payload: string;
      chain: string;
      outbound: string;
      users: Set<string>;
      sites: Set<string>;
      down: number;
      up: number;
      hits: number;
      last: number;
    }
  >();

  const accumulateBucket = (minute: number, bytes: number) => {
    if (bytes <= 0) return;
    const localDate = new Date(minute * 60000 - tzOffset * 60000);
    const dateKey = `${localDate.getUTCFullYear()}-${pad2(localDate.getUTCMonth() + 1)}-${pad2(localDate.getUTCDate())}`;
    const hourKey = localDate.getUTCHours();
    dayTotals.set(dateKey, (dayTotals.get(dateKey) ?? 0) + bytes);
    hourTotals.set(hourKey, (hourTotals.get(hourKey) ?? 0) + bytes);
  };

  for (const { database } of sources) {
    const hasTrafficHourly = hasTable(database, "traffic_hourly");
    const hasActivityHourly = hasTable(database, "activity_hourly");
    const hasRuleActivity = hasTable(database, "rule_activity");
    const hasRuleHourly = hasTable(database, "rule_activity_hourly");

    // Peak day / peak hour from traffic (+ hourly), falling back to activity if traffic empty
    let sourceHadTraffic = false;
    const trafficMinuteRows = database
      .prepare("SELECT minute, down, up FROM traffic WHERE minute >= ? AND minute < ?")
      .all(start, end) as Array<{ minute: number; down: number; up: number }>;
    for (const row of trafficMinuteRows) {
      const bytes = Number(row.down) + Number(row.up);
      if (bytes > 0) sourceHadTraffic = true;
      accumulateBucket(Number(row.minute), bytes);
    }
    if (hasTrafficHourly) {
      const trafficHourRows = database
        .prepare("SELECT hour, down, up FROM traffic_hourly WHERE hour * 60 >= ? AND hour * 60 < ?")
        .all(start, end) as Array<{ hour: number; down: number; up: number }>;
      for (const row of trafficHourRows) {
        const bytes = Number(row.down) + Number(row.up);
        if (bytes > 0) sourceHadTraffic = true;
        accumulateBucket(Number(row.hour) * 60, bytes);
      }
    }
    if (!sourceHadTraffic) {
      const actMinBuckets = database
        .prepare("SELECT minute, sum(down + up) AS bytes FROM activity WHERE minute >= ? AND minute < ? GROUP BY minute")
        .all(start, end) as Array<{ minute: number; bytes: number }>;
      for (const row of actMinBuckets) accumulateBucket(Number(row.minute), Number(row.bytes));
      if (hasActivityHourly) {
        const actHrBuckets = database
          .prepare("SELECT hour, sum(down + up) AS bytes FROM activity_hourly WHERE hour * 60 >= ? AND hour * 60 < ? GROUP BY hour")
          .all(start, end) as Array<{ hour: number; bytes: number }>;
        for (const row of actHrBuckets) accumulateBucket(Number(row.hour) * 60, Number(row.bytes));
      }
    }

    const ingestActivity = (rows: ActivityRow[]) => {
      for (const row of rows) {
        const down = Number(row.down);
        const up = Number(row.up);
        const bytes = down + up;
        const hits = Number(row.hits);
        const last = Number(row.last);

        if (isDirectNode(row.outbound)) directBytes += bytes;
        else proxyBytes += bytes;

        // Users (with alias resolution)
        const alias = aliasMap.get(row.user) ?? aliasMap.get(row.ip);
        const userKey = alias ? `alias:${alias.id}` : `raw:${row.user}`;
        let u = userAgg.get(userKey);
        if (!u) {
          u = {
            primaryUser: row.user,
            primaryUserBytes: -1,
            alias,
            ips: new Set(),
            hosts: new Set(),
            down: 0,
            up: 0,
            hits: 0,
            last: 0,
          };
          userAgg.set(userKey, u);
        }
        u.down += down;
        u.up += up;
        u.hits += hits;
        if (last > u.last) u.last = last;
        if (row.ip) u.ips.add(row.ip);
        if (row.host) u.hosts.add(row.host);
        if (bytes > u.primaryUserBytes) {
          u.primaryUser = row.user;
          u.primaryUserBytes = bytes;
        }

        // Sites (grouped by rootDomain)
        const root = rootDomain(row.host) || row.host;
        let s = siteAgg.get(root);
        if (!s) {
          s = { users: new Set(), down: 0, up: 0, hits: 0, last: 0 };
          siteAgg.set(root, s);
        }
        s.down += down;
        s.up += up;
        s.hits += hits;
        if (last > s.last) s.last = last;
        s.users.add(userKey);

        // Nodes
        let n = nodeAgg.get(row.outbound);
        if (!n) {
          n = { users: new Set(), sites: new Set(), down: 0, up: 0, hits: 0, last: 0, chains: new Map() };
          nodeAgg.set(row.outbound, n);
        }
        n.down += down;
        n.up += up;
        n.hits += hits;
        if (last > n.last) n.last = last;
        n.users.add(userKey);
        if (row.host) n.sites.add(row.host);
      }
    };

    ingestActivity(
      database
        .prepare(`
          SELECT user, host, ip, outbound, sum(down) AS down, sum(up) AS up, sum(hits) AS hits, max(last) AS last
          FROM activity WHERE minute >= ? AND minute < ?
          GROUP BY user, host, ip, outbound
        `)
        .all(start, end) as ActivityRow[],
    );
    if (hasActivityHourly) {
      ingestActivity(
        database
          .prepare(`
            SELECT user, host, ip, outbound, sum(down) AS down, sum(up) AS up, sum(hits) AS hits, max(last) AS last
            FROM activity_hourly WHERE hour * 60 >= ? AND hour * 60 < ?
            GROUP BY user, host, ip, outbound
          `)
          .all(start, end) as ActivityRow[],
      );
    }

    const ingestRules = (rows: RuleAggRow[]) => {
      for (const row of rows) {
        const down = Number(row.down);
        const up = Number(row.up);
        const bytes = down + up;
        const hits = Number(row.hits);
        const last = Number(row.last);
        const key = `${row.rule}\0${row.payload}\0${row.chain}\0${row.outbound}`;
        let r = ruleAgg.get(key);
        if (!r) {
          r = {
            rule: row.rule,
            payload: row.payload,
            chain: row.chain,
            outbound: row.outbound,
            users: new Set(),
            sites: new Set(),
            down: 0,
            up: 0,
            hits: 0,
            last: 0,
          };
          ruleAgg.set(key, r);
        }
        r.down += down;
        r.up += up;
        r.hits += hits;
        if (last > r.last) r.last = last;
        if (row.user) r.users.add(row.user);
        if (row.host) r.sites.add(row.host);

        const nodeEntry = nodeAgg.get(row.outbound);
        if (nodeEntry && row.chain) {
          nodeEntry.chains.set(row.chain, (nodeEntry.chains.get(row.chain) ?? 0) + bytes);
        }
      }
    };

    if (hasRuleActivity) {
      ingestRules(
        database
          .prepare(`
            SELECT rule, payload, chain, outbound, user, host,
              sum(down) AS down, sum(up) AS up, sum(hits) AS hits, max(last) AS last
            FROM rule_activity WHERE minute >= ? AND minute < ?
            GROUP BY rule, payload, chain, outbound, user, host
          `)
          .all(start, end) as RuleAggRow[],
      );
    }
    if (hasRuleHourly) {
      ingestRules(
        database
          .prepare(`
            SELECT rule, payload, chain, outbound, user, host,
              sum(down) AS down, sum(up) AS up, sum(hits) AS hits, max(last) AS last
            FROM rule_activity_hourly WHERE hour * 60 >= ? AND hour * 60 < ?
            GROUP BY rule, payload, chain, outbound, user, host
          `)
          .all(start, end) as RuleAggRow[],
      );
    }
  }

  let peakDay: { date: string; bytes: number } | null = null;
  for (const [date, bytes] of dayTotals) {
    if (!peakDay || bytes > peakDay.bytes || (bytes === peakDay.bytes && date < peakDay.date)) {
      peakDay = { date, bytes };
    }
  }

  let peakHour: { hour: number; bytes: number } | null = null;
  for (const [hour, bytes] of hourTotals) {
    if (!peakHour || bytes > peakHour.bytes || (bytes === peakHour.bytes && hour < peakHour.hour)) {
      peakHour = { hour, bytes };
    }
  }

  const topUsers: Row[] = Array.from(userAgg.values())
    .sort((a, b) => (b.down + b.up) - (a.down + a.up) || a.primaryUser.localeCompare(b.primaryUser))
    .slice(0, 5)
    .map(entry => ({
      user: entry.primaryUser,
      host: "",
      ip: entry.ips.size === 1 ? [...entry.ips][0] : entry.ips.size > 1 ? `${entry.ips.size} 个 IP` : "",
      network: "",
      outbound: "",
      down: entry.down,
      up: entry.up,
      hits: entry.hits,
      last: entry.last,
      peers: entry.hosts.size,
      ...(entry.alias
        ? { aliasId: entry.alias.id, aliasName: entry.alias.name, aliasGroup: entry.alias.group }
        : {}),
    }));

  const topSites: Row[] = Array.from(siteAgg.entries())
    .sort((a, b) => (b[1].down + b[1].up) - (a[1].down + a[1].up) || a[0].localeCompare(b[0]))
    .slice(0, 5)
    .map(([host, entry]) => ({
      user: "",
      host,
      ip: "",
      network: "",
      outbound: "",
      down: entry.down,
      up: entry.up,
      hits: entry.hits,
      last: entry.last,
      peers: entry.users.size,
      category: serviceCategory(host).id,
    }));

  const topNodes: NodeRow[] = Array.from(nodeAgg.entries())
    .sort((a, b) => (b[1].down + b[1].up) - (a[1].down + a[1].up) || a[0].localeCompare(b[0]))
    .slice(0, 5)
    .map(([node, entry]) => {
      let group = "";
      let bestChainBytes = -1;
      for (const [chain, bytes] of entry.chains) {
        if (bytes > bestChainBytes) {
          bestChainBytes = bytes;
          group = chain;
        }
      }
      return {
        node,
        group,
        down: entry.down,
        up: entry.up,
        hits: entry.hits,
        users: entry.users.size,
        sites: entry.sites.size,
        last: entry.last,
        isDirect: isDirectNode(node),
      };
    });

  const topRules: RuleRow[] = Array.from(ruleAgg.values())
    .sort((a, b) => (b.down + b.up) - (a.down + a.up) || a.rule.localeCompare(b.rule) || a.payload.localeCompare(b.payload))
    .slice(0, 5)
    .map(entry => ({
      rule: entry.rule,
      payload: entry.payload,
      chain: entry.chain,
      outbound: entry.outbound,
      down: entry.down,
      up: entry.up,
      hits: entry.hits,
      users: entry.users.size,
      sites: entry.sites.size,
      last: entry.last,
      isLeak: entry.rule.toUpperCase() === "MATCH" && !isDirectNode(entry.outbound),
    }));

  const startMs = start * 60000;
  const endMs = end * 60000;
  const allMode = options.instance === "all";

  const alertRow = (allMode
    ? meta.database
        .prepare("SELECT count(*) AS n FROM alert_events WHERE created_at >= ? AND created_at < ?")
        .get(startMs, endMs)
    : meta.database
        .prepare("SELECT count(*) AS n FROM alert_events WHERE instance = ? AND created_at >= ? AND created_at < ?")
        .get(options.instance, startMs, endMs)) as { n?: number } | undefined;
  const alertCount = Number(alertRow?.n ?? 0);

  const deviceRows = (allMode
    ? meta.database
        .prepare("SELECT member FROM known_devices WHERE first_seen >= ? AND first_seen < ? GROUP BY member ORDER BY max(first_seen) DESC, member")
        .all(startMs, endMs)
    : meta.database
        .prepare("SELECT member FROM known_devices WHERE instance = ? AND first_seen >= ? AND first_seen < ? ORDER BY first_seen DESC, member")
        .all(options.instance, startMs, endMs)) as Array<{ member: string }>;
  const newDevices = deviceRows.map(row => row.member);

  const markdown = renderMarkdown({
    instanceName: options.instanceName,
    period: options.period,
    start,
    end,
    tzOffset,
    current,
    previous,
    directBytes,
    proxyBytes,
    peakDay,
    peakHour,
    topUsers,
    topSites,
    topNodes,
    topRules,
    alertCount,
    newDevices,
  });

  return {
    instance: options.instance,
    instanceName: options.instanceName,
    period: options.period,
    offset: options.offset,
    start,
    end,
    current,
    previous,
    directBytes,
    proxyBytes,
    peakDay,
    peakHour,
    topUsers,
    topSites,
    topNodes,
    topRules,
    alertCount,
    newDevices,
    markdown,
  };
}

function renderMarkdown(input: {
  instanceName: string;
  period: "week" | "month";
  start: number;
  end: number;
  tzOffset: number;
  current: Totals;
  previous: Totals;
  directBytes: number;
  proxyBytes: number;
  peakDay: { date: string; bytes: number } | null;
  peakHour: { hour: number; bytes: number } | null;
  topUsers: Row[];
  topSites: Row[];
  topNodes: NodeRow[];
  topRules: RuleRow[];
  alertCount: number;
  newDevices: string[];
}): string {
  const periodLabel = input.period === "week" ? "周报" : "月报";
  const curTotal = input.current.down + input.current.up;
  const prevTotal = input.previous.down + input.previous.up;
  const splitTotal = input.directBytes + input.proxyBytes;
  const directPct = splitTotal > 0 ? ((input.directBytes / splitTotal) * 100).toFixed(1) : "0.0";
  const proxyPct = splitTotal > 0 ? ((input.proxyBytes / splitTotal) * 100).toFixed(1) : "0.0";

  const lines: string[] = [
    `# Mihomo 流量${periodLabel} · ${input.instanceName}`,
    "",
    `> 统计周期：${formatLocalDateTime(input.start, input.tzOffset)} 至 ${formatLocalDateTime(input.end, input.tzOffset)}`,
    "",
    "## 核心概览",
    `- **总流量**：${formatBytes(curTotal)}（环比 ${formatChange(curTotal, prevTotal)}）`,
    `- **下载 / 上传**：${formatBytes(input.current.down)} / ${formatBytes(input.current.up)}`,
    `- **活跃设备 / 访问网站 / 连接次数**：${input.current.users} 台 / ${input.current.sites} 个 / ${input.current.hits.toLocaleString("en-US")} 次`,
    `- **直连 / 代理分流**：直连 ${formatBytes(input.directBytes)} (${directPct}%) · 代理 ${formatBytes(input.proxyBytes)} (${proxyPct}%)`,
  ];

  if (input.peakDay || input.peakHour) {
    const parts: string[] = [];
    if (input.peakDay) parts.push(`高峰日 ${input.peakDay.date} (${formatBytes(input.peakDay.bytes)})`);
    if (input.peakHour) parts.push(`高峰时段 ${pad2(input.peakHour.hour)}:00 (${formatBytes(input.peakHour.bytes)})`);
    lines.push(`- **流量峰值**：${parts.join(" · ")}`);
  }

  lines.push(
    `- **告警与新设备**：期间触发告警 ${input.alertCount} 次 · 新增设备 ${input.newDevices.length} 台${
      input.newDevices.length ? `（${input.newDevices.slice(0, 5).join("、")}${input.newDevices.length > 5 ? " 等" : ""}）` : ""
    }`,
  );

  if (input.topUsers.length) {
    lines.push("", "## Top 5 活跃用户");
    input.topUsers.forEach((row, index) => {
      const label = row.aliasName ? `${row.aliasName} (${row.user})` : row.user;
      lines.push(`${index + 1}. **${label}** — ${formatBytes(row.down + row.up)}（↓ ${formatBytes(row.down)} / ↑ ${formatBytes(row.up)}）`);
    });
  }

  if (input.topSites.length) {
    lines.push("", "## Top 5 主域名");
    input.topSites.forEach((row, index) => {
      lines.push(`${index + 1}. **${row.host}** — ${formatBytes(row.down + row.up)}（${row.peers} 位用户）`);
    });
  }

  if (input.topNodes.length) {
    lines.push("", "## Top 5 出站节点");
    input.topNodes.forEach((row, index) => {
      const tag = row.isDirect ? "直连" : "代理";
      lines.push(`${index + 1}. **${row.node}** [${tag}] — ${formatBytes(row.down + row.up)}（${row.hits} 次连接）`);
    });
  }

  if (input.topRules.length) {
    lines.push("", "## Top 5 命中规则");
    input.topRules.forEach((row, index) => {
      const expr = row.payload ? `${row.rule}:${row.payload}` : row.rule;
      const leak = row.isLeak ? " [疑似漏网]" : "";
      lines.push(`${index + 1}. **${expr}** → ${row.outbound}${leak} — ${formatBytes(row.down + row.up)}`);
    });
  }

  return lines.join("\n");
}
