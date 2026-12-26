export const ranges = {
  "1h": "最近 1 小时",
  "24h": "最近 24 小时",
  "7d": "最近 7 天",
  "30d": "最近 30 天",
  billing: "本账单周期",
};
export const periods = { "1h": 60, "24h": 1440, "7d": 10080, "30d": 43200, billing: 43200 };
export const pages = {
  overview: "流量概览",
  live: "实时连接",
  nodes: "节点分流",
  rules: "规则诊断",
  users: "用户统计",
  sites: "网站分析",
  logs: "访问记录",
  alerts: "告警与报告",
  settings: "采集设置",
};
export const sorts = { total: "总流量", down: "下载流量", up: "上传流量", hits: "连接次数", last: "最近访问" };
export const pageSize = 12;

const groups = { host: 1, root: 1, category: 1 };
const breakdowns = { "": 1, nodes: 1, users: 1, sites: 1 };

export type Query = {
  instance: string;
  view: keyof typeof pages;
  range: keyof typeof ranges;
  user: string;
  host: string;
  node: string;
  directOnly?: boolean;
  search: string;
  sort: keyof typeof sorts;
  page: number;
  from: number;
  to: number;
  billingScope?: boolean;
  excludeNode: string;
  excludeUser: string;
  group: "host" | "root" | "category";
  direction: "" | "up_gt_down";
  minBytes: number;
  breakdown: "" | "nodes" | "users" | "sites";
  compare: string;
  rule: string;
  tzOffset: number;
};

function option<Options extends object>(values: Options, key: string | null, fallback: keyof Options) {
  return key && Object.hasOwn(values, key) ? key as keyof Options : fallback;
}

export function pageParams(values: Record<string, string | string[] | undefined>) {
  const params = new URLSearchParams();
  for (const [name, value] of Object.entries(values)) {
    // Match URLSearchParams.get() in the API and browser history.
    const first = Array.isArray(value) ? value[0] : value;
    if (first !== undefined) params.set(name, first);
  }
  return params;
}

export function parseQuery(params: URLSearchParams): Query {
  const view = option(pages, params.get("view"), "overview");
  const range = option(ranges, params.get("range"), "24h");
  const from = Number(params.get("from"));
  const to = Number(params.get("to"));
  const custom = Number.isSafeInteger(from) && Number.isSafeInteger(to) && from > 0 && from < to &&
    to - from <= 366 * 1440 && to < 100000000;
  const rawMinBytes = params.get("minBytes");
  const parsedMinBytes = rawMinBytes !== null && rawMinBytes.trim() !== "" ? Number(rawMinBytes) : 0;
  const minBytes = Number.isSafeInteger(parsedMinBytes) && parsedMinBytes > 0 ? parsedMinBytes : 0;
  const rawTz = params.get("tzOffset");
  const parsedTz = rawTz !== null && rawTz.trim() !== "" ? Number(rawTz) : NaN;
  const tzOffset = Number.isInteger(parsedTz) && parsedTz >= -840 && parsedTz <= 840 ? parsedTz : -480;

  return {
    instance: params.get("instance") || "",
    view,
    range,
    user: params.get("user")?.slice(0, 512) || "",
    host: params.get("host")?.slice(0, 512) || "",
    node: params.get("node")?.slice(0, 512) || "",
    directOnly: !params.get("node") && params.get("directOnly") === "true",
    search: params.get("search")?.trim().slice(0, 120) || "",
    sort: option(sorts, params.get("sort"), view === "logs" ? "last" : "total"),
    page: Math.min(1000000, Math.max(1, Math.trunc(Number(params.get("page"))) || 1)),
    from: custom ? from : 0,
    to: custom ? to : 0,
    billingScope: custom && range === "billing" && params.get("billingScope") === "true",
    excludeNode: params.get("excludeNode")?.slice(0, 512) || "",
    excludeUser: params.get("excludeUser")?.slice(0, 512) || "",
    group: option(groups, params.get("group"), "host"),
    direction: params.get("direction") === "up_gt_down" ? "up_gt_down" : "",
    minBytes,
    breakdown: option(breakdowns, params.get("breakdown"), ""),
    compare: params.get("compare")?.slice(0, 512) || "",
    rule: params.get("rule")?.slice(0, 512) || "",
    tzOffset,
  };
}

const DIRECT_NAMES = new Set(["direct", "直连", "全球直连", "国内直连"]);

export function isDirectNode(node: string): boolean {
  const trimmed = node.trim();
  if (!trimmed) return false;
  const lower = trimmed.toLowerCase();
  if (DIRECT_NAMES.has(lower)) return true;
  const stripped = lower.replace(/^[^\p{L}\p{N}]+/u, "").trim();
  return DIRECT_NAMES.has(stripped);
}

export type Traffic = { down: number; up: number };
export type Totals = Traffic & { users: number; sites: number; hits: number };
export type Point = Traffic & { minute: number; users: number };
export type Row = Traffic & {
  user: string;
  host: string;
  ip: string;
  network: string;
  outbound: string;
  hits: number;
  last: number;
  peers: number;
  aliasId?: string;
  aliasName?: string;
  aliasGroup?: string;
  category?: string;
  instance?: string;
  rule?: string;
  rulePayload?: string;
  chain?: string;
};

export type NodeRow = Traffic & {
  node: string;
  group: string;
  hits: number;
  users: number;
  sites: number;
  last: number;
  isDirect: boolean;
};

export type RuleRow = Traffic & {
  rule: string;
  payload: string;
  chain: string;
  outbound: string;
  hits: number;
  users: number;
  sites: number;
  last: number;
  isLeak: boolean;
};

export type HeatmapCell = { day: number; hour: number; down: number; up: number };
export type TrendSeries = { key: string; label: string; values: number[]; total: number };
export type CategoryRow = Traffic & { category: string; label: string; sites: number; hits: number };
export type InstanceShare = Traffic & { id: string; name: string; users: number; hits: number };
export type Coverage = { coreBytes: number; activityBytes: number; unattributedBytes: number; ratio: number };

export type LiveConnection = {
  id: string;
  instance: string;
  start: number;
  durationSec: number;
  user: string;
  aliasName?: string;
  ip: string;
  host: string;
  network: string;
  dstPort: string;
  inboundType: string;
  process: string;
  outbound: string;
  chain: string;
  rule: string;
  rulePayload: string;
  down: number;
  up: number;
  downSpeed: number;
  upSpeed: number;
};

export type LiveSnapshot = {
  instance: string;
  timestamp: number;
  transport: "http" | "ws";
  downSpeed: number;
  upSpeed: number;
  memoryBytes: number | null;
  totalConnections: number;
  connections: LiveConnection[];
};

export type ProviderProxy = { name: string; type: string; alive: boolean; delay: number | null };
export type ProviderInfo = {
  instance: string;
  billingDay?: number;
  proxyDailyRateBytes?: number;
  name: string;
  vehicleType: string;
  updatedAt: string;
  upload: number;
  download: number;
  total: number;
  expire: number;
  nodeCount: number;
  aliveCount: number;
  avgDelay: number | null;
  proxies: ProviderProxy[];
};

export type UnusedRule = { type: string; payload: string; proxy: string };

export type DeviceAlias = {
  id: string;
  name: string;
  group: string;
  icon: string;
  members: string[];
  updatedAt: number;
};

export type AlertRuleType =
  | "spike_user"
  | "spike_host"
  | "spike_proxy"
  | "high_upload"
  | "new_device"
  | "collector_offline";

export type WebhookChannel = "generic" | "telegram" | "bark" | "feishu" | "wecom" | "discord" | "ntfy";

export type AlertRule = {
  id: string;
  name: string;
  instance: string;
  type: AlertRuleType;
  enabled: boolean;
  thresholdMB: number;
  windowMinutes: number;
  cooldownMinutes: number;
  webhookChannel: WebhookChannel;
  webhookUrl: string;
  webhookToken: string;
  createdAt: number;
  updatedAt: number;
};

export type AlertEvent = {
  id: string;
  ruleId: string;
  ruleName: string;
  instance: string;
  type: AlertRuleType;
  severity: "info" | "warn" | "critical";
  title: string;
  detail: string;
  value: number;
  acknowledged: boolean;
  notified: boolean;
  notifyError: string;
  createdAt: number;
};

export type InstancePrefs = {
  instance: string;
  billingDay: number;
  digestWebhookChannel: WebhookChannel;
  digestWebhookUrl: string;
  digestWebhookToken: string;
  digestSchedule: "off" | "weekly" | "monthly";
  lastDigestAt: number;
};

export type DigestReport = {
  instance: string;
  instanceName: string;
  period: "week" | "month";
  offset: number;
  start: number;
  end: number;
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
  markdown: string;
};

export type Status = {
  mode: "demo" | "live" | "offline" | "connecting";
  endpoint: string;
  hasSecret: boolean;
  managed: boolean;
  interval: number;
  retention: number;
  lastSample: number | null;
  problem: string;
  connections: number;
  transport?: "http" | "ws" | "auto";
  activeTransport?: "http" | "ws";
  memoryBytes?: number | null;
  rollupAfterDays?: number;
  billingDay?: number;
};

export type RollupPlan = {
  beforeMinute: number;
  retentionBeforeMinute: number;
};

export type StorageStats = {
  instance: string;
  name: string;
  mode: Status["mode"];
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
  rollupAfterDays: number;
  manualRollup: RollupPlan;
  retentionDays: number;
  billingDay: number;
  transport: "http" | "ws" | "auto";
  activeTransport: "http" | "ws";
};

export type Report = {
  status: Status;
  current: Totals;
  previous: Totals;
  points: Point[];
  nodes: string[];
  step: number;
  end: number;
  users: Row[];
  sites: Row[];
  logs: Row[];
  count: number;
  directBytes?: number;
  proxyBytes?: number;
  coverage?: Coverage;
  nodeRows?: NodeRow[];
  ruleRows?: RuleRow[];
  leakCount?: number;
  leakBytes?: number;
  categories?: CategoryRow[];
  heatmap?: HeatmapCell[];
  series?: TrendSeries[];
  instanceShares?: InstanceShare[];
  unreadAlerts?: number;
  billingDay?: number;
};

export type InstanceSummary = Pick<Status, "mode" | "lastSample"> & { id: string; name: string };
export type DashboardReport = Report & { instance: string; instances: InstanceSummary[]; mixedBillingDays?: boolean };
