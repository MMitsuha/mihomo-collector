import type { DatabaseSync } from "node:sqlite";
import { evaluateAlerts, sendWebhook } from "./alerts.ts";
import { loadConfig, type InstanceConfig } from "./config.ts";
import { backupStore, openStore, record, rollup, storageStats, vacuumStore, type Sample, type Store } from "./database.ts";
import { demoConfiguredRules, demoLiveSnapshot, demoProviders, populateDemo } from "./demo.ts";
import { buildDigest, digestWindow } from "./digest.ts";
import { MetaStore } from "./meta.ts";
import {
  isDirectNode,
  type DigestReport,
  type InstanceSummary,
  type LiveConnection,
  type LiveSnapshot,
  type ProviderInfo,
  type ProviderProxy,
  type RollupPlan,
  type Status,
  type StorageStats,
  type UnusedRule,
} from "./model.ts";

class InputError extends Error {}

function field(value: unknown) {
  return typeof value === "string" ? value.trim().slice(0, 512) : "";
}

function portField(value: unknown): string {
  if (typeof value === "number" && Number.isInteger(value) && value >= 0 && value <= 65535) return String(value);
  return field(value);
}

function counter(value: unknown) {
  if (typeof value !== "number" || !Number.isSafeInteger(value) || value < 0) throw new InputError("Mihomo 返回了无效的流量计数。");
  return value;
}

function extractMemory(body: unknown): number | null {
  if (!body || typeof body !== "object") return null;
  const obj = body as Record<string, unknown>;
  const raw = obj.memory ?? obj.inuse;
  return typeof raw === "number" && Number.isSafeInteger(raw) && raw >= 0 ? raw : null;
}

export function parseConnections(body: unknown, now = Date.now(), previous?: Sample): Sample {
  if (!body || typeof body !== "object") throw new InputError("响应中缺少 Mihomo 连接列表。");
  const payload = body as Record<string, unknown>;
  if (payload.connections !== null && !Array.isArray(payload.connections)) {
    throw new InputError("响应中缺少 Mihomo 连接列表。");
  }
  const flows: Sample["flows"] = new Map();
  for (const connection of (payload.connections ?? []) as Record<string, unknown>[]) {
    const metadata = connection?.metadata as Record<string, unknown> | undefined;
    const id = field(connection?.id);
    if (!metadata || !id) throw new InputError("Mihomo 连接格式无效。");
    const ip = field(metadata.sourceIP) || "未知来源";
    const chains = Array.isArray(connection.chains) ? connection.chains : [];
    const outbound = field(chains[0]) || "—";
    const chain = chains.length > 1
      ? chains.slice(1).map(field).filter(Boolean).join(" / ")
      : "";
    const parsedStart = typeof connection.start === "string" ? Date.parse(connection.start) : Number(connection.start);
    const key = JSON.stringify([connection.id, connection.start]);
    const flow = {
      user: field(metadata.inboundUser) || ip,
      ip,
      host: (field(metadata.host) || field(metadata.sniffHost) || field(metadata.destinationIP) || "未知目标")
        .toLowerCase()
        .replace(/\.$/, ""),
      network: field(metadata.network).toUpperCase() || "—",
      outbound,
      down: counter(connection.download),
      up: counter(connection.upload),
      rule: field(connection.rule),
      rulePayload: field(connection.rulePayload),
      chain,
      process: field(metadata.process) || field(metadata.processPath),
      dstPort: portField(metadata.destinationPort),
      inboundType: field(metadata.type) || field(metadata.inboundName),
      start: Number.isFinite(parsedStart) && parsedStart > 0 ? parsedStart : now,
    };
    // A missing controller timestamp must not change the identity of a live row on every poll.
    if (!Number.isFinite(parsedStart) || parsedStart <= 0) {
      const prior = previous?.flows.get(key);
      if (prior?.start && prior.user === flow.user && prior.ip === flow.ip && prior.host === flow.host &&
          prior.dstPort === flow.dstPort && prior.down <= flow.down && prior.up <= flow.up) {
        flow.start = prior.start;
      }
    }
    flows.set(key, flow);
  }
  return { totals: { down: counter(payload.downloadTotal), up: counter(payload.uploadTotal) }, flows };
}

async function snapshot(config: InstanceConfig, previous?: Sample): Promise<{ sample: Sample; memory: number | null }> {
  const response = await fetch(`${config.endpoint}/connections`, {
    headers: config.secret ? { Authorization: `Bearer ${config.secret}` } : {},
    signal: AbortSignal.timeout(8000), cache: "no-store", redirect: "error",
  });
  if (!response.ok) throw new InputError(response.status === 401 || response.status === 403 ?
    "控制器拒绝访问，请检查密钥。" : `控制器返回 HTTP ${response.status}，请检查地址。`);
  const body = await response.json();
  return { sample: parseConnections(body, Date.now(), previous), memory: extractMemory(body) };
}

function failure(error: unknown) {
  return error instanceof InputError ? error.message : "无法读取 Mihomo 连接数据，请检查控制器地址、网络和证书。";
}

function wsEndpointFor(config: InstanceConfig): string {
  const wsBase = config.endpoint.replace(/^https:\/\//i, "wss://").replace(/^http:\/\//i, "ws://");
  const token = config.secret ? `&token=${encodeURIComponent(config.secret)}` : "";
  return `${wsBase}/connections?interval=${config.intervalMs}${token}`;
}

function lastDelayFromHistory(history: unknown): number | null {
  if (!Array.isArray(history) || !history.length) return null;
  for (let i = history.length - 1; i >= 0; i--) {
    const entry = history[i] as Record<string, unknown> | undefined;
    const delay = Number(entry?.delay);
    if (Number.isFinite(delay) && delay > 0) return Math.round(delay);
  }
  return null;
}

const NON_LEAF_PROXY_TYPES = new Set([
  "selector", "urltest", "fallback", "loadbalance", "relay",
  "direct", "reject", "rejectdrop", "compatible", "pass", "dns",
]);

function hasTable(database: DatabaseSync, name: string): boolean {
  const row = database
    .prepare("SELECT 1 AS found FROM sqlite_master WHERE type = 'table' AND name = ?")
    .get(name);
  return Boolean(row);
}

function computeProxyDailyRate(database: DatabaseSync, now: number): number {
  const endMinute = Math.floor(now / 60000) + 1;
  const startMinute = endMinute - 7 * 1440;
  let totalProxy = 0;
  let minMinute: number | null = null;

  const minRows = database
    .prepare("SELECT outbound, sum(down + up) AS bytes, min(minute) AS lo FROM activity WHERE minute >= ? AND minute < ? GROUP BY outbound")
    .all(startMinute, endMinute) as Array<{ outbound: string; bytes: number; lo: number | null }>;
  for (const row of minRows) {
    if (row.lo !== null && (minMinute === null || Number(row.lo) < minMinute)) minMinute = Number(row.lo);
    if (!isDirectNode(row.outbound)) totalProxy += Number(row.bytes);
  }

  if (hasTable(database, "activity_hourly")) {
    const hrRows = database
      .prepare("SELECT outbound, sum(down + up) AS bytes, min(hour) AS lo FROM activity_hourly WHERE hour * 60 >= ? AND hour * 60 < ? GROUP BY outbound")
      .all(startMinute, endMinute) as Array<{ outbound: string; bytes: number; lo: number | null }>;
    for (const row of hrRows) {
      if (row.lo !== null) {
        const loMin = Number(row.lo) * 60;
        if (minMinute === null || loMin < minMinute) minMinute = loMin;
      }
      if (!isDirectNode(row.outbound)) totalProxy += Number(row.bytes);
    }
  }

  if (totalProxy <= 0) return 0;
  const spanMinutes = minMinute !== null ? Math.max(1, endMinute - minMinute) : 7 * 1440;
  const days = Math.min(7, Math.max(1, spanMinutes / 1440));
  return Math.round(totalProxy / days);
}

type ProviderCache = {
  fetchedAt: number;
  providers: ProviderInfo[];
  configuredRules: UnusedRule[];
};

class Collector {
  readonly config: InstanceConfig;
  readonly store: Store;
  private readonly meta: MetaStore;
  private previous?: Sample;
  private previousAt?: number;
  private lastSample: number | null = null;
  private lastPrune = 0;
  private problem = "";
  private timer?: ReturnType<typeof setTimeout>;
  private demoMinute?: number;
  private closed = false;
  private ws?: WebSocket;
  private wsReconnectDelay = 2000;
  private alertBusy = false;
  private digestBusy = false;
  private latestLive: LiveConnection[] = [];
  private latestSpeed = { down: 0, up: 0 };
  private memoryBytes: number | null = null;
  private lastMemoryFetchAt = 0;
  private activeTransport: "http" | "ws" = "http";
  private offlineSince: number | null = null;
  private providerCache?: ProviderCache;

  constructor(config: InstanceConfig, dataDir: string, meta: MetaStore) {
    this.config = config;
    this.meta = meta;
    this.store = openStore(config.endpoint, dataDir);
    if (config.endpoint) {
      const mode = config.transport ?? "http";
      if (mode === "http") {
        this.activeTransport = "http";
        void this.poll();
      } else if (typeof globalThis.WebSocket === "function") {
        this.connectWebSocket();
      } else if (mode === "auto") {
        this.activeTransport = "http";
        void this.poll();
      } else {
        this.problem = "当前运行环境不支持 WebSocket。";
        this.offlineSince = Date.now();
      }
    }
  }

  status(managed: boolean): Status {
    const { endpoint, intervalMs, retentionDays, secret } = this.config;
    const prefs = this.meta.getInstancePrefs(this.config.id, { billingDay: this.config.billingDay ?? 1 });
    const configuredTransport = this.config.transport ?? "http";
    return {
      endpoint,
      interval: intervalMs,
      retention: retentionDays,
      managed,
      hasSecret: Boolean(secret),
      mode: !endpoint ? "demo" : this.problem ? "offline" : this.lastSample ? "live" : "connecting",
      lastSample: this.lastSample,
      connections: this.previous?.flows.size ?? 0,
      problem: this.problem,
      transport: !endpoint ? "auto" : configuredTransport,
      activeTransport: !endpoint ? "ws" : this.activeTransport,
      memoryBytes: this.memoryBytes,
      rollupAfterDays: this.config.rollupAfterDays ?? 0,
      billingDay: prefs.billingDay,
    };
  }

  read(now: number) {
    const minute = Math.floor(now / 60000);
    if (!this.config.endpoint && this.demoMinute !== minute) {
      populateDemo(this.store, now, this.demoMinute === undefined ? undefined : this.demoMinute + 1);
      this.demoMinute = minute;
    }
    return this.store.database;
  }

  liveSnapshot(now: number): LiveSnapshot {
    if (!this.config.endpoint) {
      return demoLiveSnapshot(now);
    }
    const connections: LiveConnection[] = this.latestLive.map(conn => ({
      ...conn,
      durationSec: Math.max(0, Math.floor((now - conn.start) / 1000)),
    }));
    return {
      instance: this.config.id,
      timestamp: this.lastSample ?? now,
      transport: this.activeTransport,
      downSpeed: this.latestSpeed.down,
      upSpeed: this.latestSpeed.up,
      memoryBytes: this.memoryBytes,
      totalConnections: connections.length,
      connections,
    };
  }

  hasLiveConnection(connectionId: string): boolean {
    return this.latestLive.some(conn => conn.id === connectionId);
  }

  removeLiveConnection(connectionId: string) {
    this.latestLive = this.latestLive.filter(conn => conn.id !== connectionId);
  }

  async fetchMemory(now = Date.now()): Promise<number | null> {
    if (!this.config.endpoint) return demoLiveSnapshot(now).memoryBytes;
    if (this.lastMemoryFetchAt > 0 && now - this.lastMemoryFetchAt < 30000) {
      return this.memoryBytes;
    }
    this.lastMemoryFetchAt = now;
    try {
      const response = await fetch(`${this.config.endpoint}/memory`, {
        headers: this.config.secret ? { Authorization: `Bearer ${this.config.secret}` } : {},
        signal: AbortSignal.timeout(5000),
        cache: "no-store",
        redirect: "error",
      });
      if (!response.ok) return this.memoryBytes;
      let text = "";
      if (response.body) {
        const reader = response.body.getReader();
        const decoder = new TextDecoder();
        try {
          while (text.length < 4096) {
            const { value, done } = await reader.read();
            if (done) break;
            text += decoder.decode(value, { stream: true });
            const newline = text.indexOf("\n");
            if (newline !== -1) {
              text = text.slice(0, newline);
              break;
            }
          }
        } finally {
          await reader.cancel().catch(() => {});
        }
      } else {
        text = await response.text();
      }
      const parsed = JSON.parse(text.trim());
      const mem = extractMemory(parsed);
      if (mem !== null) this.memoryBytes = mem;
    } catch {
      // Keep previous cached memory value on transient errors.
    }
    return this.memoryBytes;
  }

  async providers(now: number, force = false): Promise<{
    providers: ProviderInfo[];
    configuredRules: UnusedRule[];
    proxyDailyRateBytes: number;
    billingDay: number;
  }> {
    const prefs = this.meta.getInstancePrefs(this.config.id, { billingDay: this.config.billingDay ?? 1 });
    if (!this.config.endpoint) {
      const db = this.read(now);
      return {
        providers: demoProviders(now),
        configuredRules: demoConfiguredRules(),
        proxyDailyRateBytes: computeProxyDailyRate(db, now),
        billingDay: prefs.billingDay,
      };
    }

    if (force || !this.providerCache || now - this.providerCache.fetchedAt >= 60000) {
      const authHeaders: Record<string, string> = this.config.secret
        ? { Authorization: `Bearer ${this.config.secret}` }
        : {};
      const fetchJson = async (path: string): Promise<Record<string, unknown> | null> => {
        try {
          const res = await fetch(`${this.config.endpoint}${path}`, {
            headers: authHeaders,
            signal: AbortSignal.timeout(8000),
            cache: "no-store",
            redirect: "error",
          });
          if (!res.ok) return null;
          const json = await res.json();
          return json && typeof json === "object" ? (json as Record<string, unknown>) : null;
        } catch {
          return null;
        }
      };

      const [providersJson, proxiesJson, rulesJson] = await Promise.all([
        fetchJson("/providers/proxies"),
        fetchJson("/proxies"),
        fetchJson("/rules"),
      ]);

      const proxyLookup = new Map<string, { type: string; alive: boolean; delay: number | null }>();
      const rawProxies = proxiesJson?.proxies;
      if (rawProxies && typeof rawProxies === "object" && !Array.isArray(rawProxies)) {
        for (const [name, value] of Object.entries(rawProxies as Record<string, unknown>)) {
          if (!value || typeof value !== "object") continue;
          const p = value as Record<string, unknown>;
          const delay = lastDelayFromHistory(p.history);
          const alive = typeof p.alive === "boolean" ? p.alive : delay !== null;
          proxyLookup.set(name, { type: field(p.type), alive, delay });
        }
      }

      const providersList: ProviderInfo[] = [];
      const rawProviders = providersJson?.providers;
      if (rawProviders && typeof rawProviders === "object" && !Array.isArray(rawProviders)) {
        for (const [key, value] of Object.entries(rawProviders as Record<string, unknown>)) {
          if (!value || typeof value !== "object") continue;
          const entry = value as Record<string, unknown>;
          const sub = (entry.subscriptionInfo && typeof entry.subscriptionInfo === "object"
            ? entry.subscriptionInfo
            : {}) as Record<string, unknown>;
          const rawList = Array.isArray(entry.proxies) ? (entry.proxies as Record<string, unknown>[]) : [];
          const proxies: ProviderProxy[] = [];
          for (const item of rawList) {
            const pName = field(item?.name);
            if (!pName) continue;
            const lookup = proxyLookup.get(pName);
            const delay = lastDelayFromHistory(item?.history) ?? lookup?.delay ?? null;
            const alive = typeof item?.alive === "boolean"
              ? item.alive
              : (lookup ? lookup.alive : delay !== null);
            proxies.push({
              name: pName,
              type: field(item?.type) || lookup?.type || "Unknown",
              alive,
              delay,
            });
          }
          const upload = Math.max(0, Number(sub.Upload ?? sub.upload ?? 0) || 0);
          const download = Math.max(0, Number(sub.Download ?? sub.download ?? 0) || 0);
          const total = Math.max(0, Number(sub.Total ?? sub.total ?? 0) || 0);
          const expire = Math.max(0, Number(sub.Expire ?? sub.expire ?? 0) || 0);
          const vehicleType = field(entry.vehicleType) || "Compatible";
          if (!proxies.length && total === 0 && vehicleType.toLowerCase() === "compatible") continue;
          const aliveProxies = proxies.filter(p => p.alive);
          const delays = aliveProxies.map(p => p.delay).filter((d): d is number => d !== null);
          const avgDelay = delays.length ? Math.round(delays.reduce((s, d) => s + d, 0) / delays.length) : null;
          providersList.push({
            instance: this.config.id,
            name: field(entry.name) || key,
            vehicleType,
            updatedAt: field(entry.updatedAt),
            upload,
            download,
            total,
            expire,
            nodeCount: proxies.length,
            aliveCount: aliveProxies.length,
            avgDelay,
            proxies,
          });
        }
      }

      if (!providersList.length && proxyLookup.size > 0) {
        const inlineProxies: ProviderProxy[] = [];
        for (const [name, info] of proxyLookup) {
          if (NON_LEAF_PROXY_TYPES.has(info.type.toLowerCase())) continue;
          inlineProxies.push({ name, type: info.type || "Proxy", alive: info.alive, delay: info.delay });
        }
        if (inlineProxies.length > 0) {
          const aliveProxies = inlineProxies.filter(p => p.alive);
          const delays = aliveProxies.map(p => p.delay).filter((d): d is number => d !== null);
          const avgDelay = delays.length ? Math.round(delays.reduce((s, d) => s + d, 0) / delays.length) : null;
          providersList.push({
            instance: this.config.id,
            name: "内置节点",
            vehicleType: "Inline",
            updatedAt: "",
            upload: 0,
            download: 0,
            total: 0,
            expire: 0,
            nodeCount: inlineProxies.length,
            aliveCount: aliveProxies.length,
            avgDelay,
            proxies: inlineProxies,
          });
        }
      }

      const configuredRules: UnusedRule[] = [];
      if (Array.isArray(rulesJson?.rules)) {
        for (const item of rulesJson.rules as Record<string, unknown>[]) {
          const type = field(item?.type);
          if (!type) continue;
          configuredRules.push({
            type,
            payload: field(item?.payload),
            proxy: field(item?.proxy),
          });
        }
      }

      this.providerCache = {
        fetchedAt: now,
        providers: providersList,
        configuredRules,
      };
    }

    return {
      providers: this.providerCache.providers,
      configuredRules: this.providerCache.configuredRules,
      proxyDailyRateBytes: computeProxyDailyRate(this.store.database, now),
      billingDay: prefs.billingDay,
    };
  }

  close() {
    this.closed = true;
    clearTimeout(this.timer);
    if (this.ws) {
      try {
        this.ws.close();
      } catch {
        // Ignore close errors during shutdown.
      }
      this.ws = undefined;
    }
    this.store.database.close();
  }

  private ingestSample(sample: Sample, now: number) {
    const config = this.config;
    const doMaintain = now - this.lastPrune >= 3600000;
    const minute = Math.floor(now / 60000);
    const retentionBefore = minute - config.retentionDays * 1440 + 1;
    const rollupDays = config.rollupAfterDays ?? 0;

    try {
      if (rollupDays > 0) {
        record(this.store, sample, this.previous, now, undefined);
        if (doMaintain) {
          const rollupBefore = minute - rollupDays * 1440 + 1;
          rollup(this.store.database, rollupBefore, retentionBefore);
        }
      } else {
        record(this.store, sample, this.previous, now, doMaintain ? retentionBefore : undefined);
      }
    } catch {
      throw new InputError("无法写入 SQLite，请检查数据目录权限和剩余空间。");
    }

    if (doMaintain) {
      this.lastPrune = now;
      this.maybeSendScheduledDigest(now);
    }

    const dtSec = this.previousAt !== undefined && now > this.previousAt ? (now - this.previousAt) / 1000 : 0;
    if (this.previous && dtSec > 0) {
      const dDown = sample.totals.down < this.previous.totals.down
        ? sample.totals.down
        : sample.totals.down - this.previous.totals.down;
      const dUp = sample.totals.up < this.previous.totals.up
        ? sample.totals.up
        : sample.totals.up - this.previous.totals.up;
      this.latestSpeed = {
        down: Math.max(0, Math.round(dDown / dtSec)),
        up: Math.max(0, Math.round(dUp / dtSec)),
      };
    } else {
      this.latestSpeed = { down: 0, up: 0 };
    }

    const live: LiveConnection[] = [];
    const activeUsers: Array<{ user: string; ip: string }> = [];
    const seenUsers = new Set<string>();

    for (const [key, flow] of sample.flows) {
      const prior = this.previous?.flows.get(key);
      const downDelta = prior ? (flow.down < prior.down ? flow.down : flow.down - prior.down) : 0;
      const upDelta = prior ? (flow.up < prior.up ? flow.up : flow.up - prior.up) : 0;
      const downSpeed = dtSec > 0 && prior ? Math.max(0, Math.round(downDelta / dtSec)) : 0;
      const upSpeed = dtSec > 0 && prior ? Math.max(0, Math.round(upDelta / dtSec)) : 0;
      const start = flow.start ?? now;
      const durationSec = Math.max(0, Math.floor((now - start) / 1000));
      let connId = "";
      try {
        connId = String((JSON.parse(key) as [unknown, unknown])[0] ?? "");
      } catch {
        connId = key;
      }
      live.push({
        id: connId,
        instance: config.id,
        start,
        durationSec,
        user: flow.user,
        ip: flow.ip,
        host: flow.host,
        network: flow.network,
        dstPort: flow.dstPort ?? "",
        inboundType: flow.inboundType ?? "",
        process: flow.process ?? "",
        outbound: flow.outbound,
        chain: flow.chain ?? "",
        rule: flow.rule ?? "",
        rulePayload: flow.rulePayload ?? "",
        down: flow.down,
        up: flow.up,
        downSpeed,
        upSpeed,
      });

      const userKey = `${flow.user}\0${flow.ip}`;
      if (!seenUsers.has(userKey)) {
        seenUsers.add(userKey);
        activeUsers.push({ user: flow.user, ip: flow.ip });
      }
    }

    this.latestLive = live;
    this.previous = sample;
    this.previousAt = now;
    this.lastSample = now;
    this.problem = "";
    this.offlineSince = null;

    this.maybeEvaluateAlerts(activeUsers, now);
  }

  private maybeEvaluateAlerts(activeUsers: Array<{ user: string; ip: string }>, now: number) {
    if (this.closed || this.alertBusy) return;
    const hasEnabled = this.meta.listAlertRules(this.config.id).some(rule => rule.enabled);
    if (!hasEnabled) return;
    this.alertBusy = true;
    const mode = this.status(false).mode;
    void evaluateAlerts(this.meta, this.store.database, {
      instance: this.config.id,
      mode,
      offlineSince: this.offlineSince,
      activeUsers,
      now,
    })
      .catch(() => {})
      .finally(() => {
        this.alertBusy = false;
      });
  }

  private maybeSendScheduledDigest(now: number) {
    if (this.closed || this.digestBusy || !this.config.endpoint) return;
    const prefs = this.meta.getInstancePrefs(this.config.id, { billingDay: this.config.billingDay ?? 1 });
    if (prefs.digestSchedule === "off" || !prefs.digestWebhookUrl) return;
    const period = prefs.digestSchedule === "monthly" ? "month" : "week";
    const win = digestWindow(period, -1, now);
    const periodEndMs = win.end * 60000;
    if (prefs.lastDigestAt >= periodEndMs) return;

    this.digestBusy = true;
    const report = buildDigest(
      [{ id: this.config.id, name: this.config.name, database: this.store.database }],
      this.meta,
      { instance: this.config.id, instanceName: this.config.name, period, offset: -1, now },
    );
    const label = period === "week" ? "周报" : "月报";
    void sendWebhook(prefs.digestWebhookChannel, prefs.digestWebhookUrl, prefs.digestWebhookToken, {
      title: `Mihomo 流量${label} · ${this.config.name}`,
      detail: report.markdown,
      severity: "info",
      instance: this.config.id,
      type: `digest_${period}`,
      markdown: report.markdown,
    })
      .then(result => {
        if (result.ok && !this.closed) {
          this.meta.setInstancePrefs(this.config.id, { lastDigestAt: now });
        }
      })
      .catch(() => {})
      .finally(() => {
        this.digestBusy = false;
      });
  }

  private connectWebSocket() {
    if (this.closed) return;
    const config = this.config;
    const mode = config.transport ?? "http";
    let socket: WebSocket;
    try {
      socket = new WebSocket(wsEndpointFor(config));
    } catch {
      if (mode === "auto") {
        this.activeTransport = "http";
        void this.poll();
      } else {
        this.recordOffline("无法建立 WebSocket 连接，正在重试...", Date.now());
        this.scheduleWsReconnect();
      }
      return;
    }

    this.ws = socket;
    let handledClose = false;

    const handleDisconnect = () => {
      if (handledClose) return;
      handledClose = true;
      if (this.ws === socket) this.ws = undefined;
      if (this.closed) return;
      if (mode === "auto") {
        this.activeTransport = "http";
        void this.poll();
      } else {
        this.recordOffline(this.problem || "WebSocket 连接已断开，正在重连...", Date.now());
        this.scheduleWsReconnect();
      }
    };

    socket.addEventListener("open", () => {
      if (this.closed || this.ws !== socket) return;
      this.activeTransport = "ws";
      this.wsReconnectDelay = 2000;
    });

    socket.addEventListener("message", event => {
      if (this.closed || this.ws !== socket) return;
      const now = Date.now();
      try {
        const raw = typeof event.data === "string"
          ? event.data
          : event.data instanceof ArrayBuffer
            ? Buffer.from(event.data).toString("utf8")
            : Buffer.isBuffer(event.data)
              ? event.data.toString("utf8")
              : String(event.data);
        const body = JSON.parse(raw);
        const mem = extractMemory(body);
        if (mem !== null) this.memoryBytes = mem;
        const sample = parseConnections(body, now, this.previous);
        this.activeTransport = "ws";
        this.ingestSample(sample, now);
      } catch (error) {
        this.recordOffline(failure(error), now);
      }
    });

    socket.addEventListener("error", () => {
      try {
        socket.close();
      } catch {
        // Ignore close errors.
      }
      handleDisconnect();
    });

    socket.addEventListener("close", handleDisconnect);
  }

  private scheduleWsReconnect() {
    if (this.closed) return;
    const delay = Math.max(this.config.intervalMs, this.wsReconnectDelay);
    this.wsReconnectDelay = Math.min(30000, this.wsReconnectDelay * 2);
    this.timer = setTimeout(() => this.connectWebSocket(), delay);
    this.timer.unref();
  }

  private recordOffline(message: string, now: number) {
    this.problem = message;
    if (this.offlineSince === null) this.offlineSince = now;
    this.maybeEvaluateAlerts([], now);
  }

  private async poll() {
    const config = this.config;
    const started = Date.now();
    try {
      const { sample, memory } = await snapshot(config, this.previous);
      if (this.closed) return;
      if (memory !== null) this.memoryBytes = memory;
      const now = Date.now();
      this.activeTransport = "http";
      this.ingestSample(sample, now);
    } catch (error) {
      if (this.closed) return;
      this.recordOffline(failure(error), Date.now());
    }
    const delay = this.problem ? Math.max(5000, config.intervalMs) : Math.max(100, config.intervalMs - (Date.now() - started));
    this.timer = setTimeout(() => void this.poll(), delay);
    this.timer.unref();
  }
}

const demo: InstanceConfig = {
  id: "demo", name: "演示数据", endpoint: "", secret: "", intervalMs: 2000, retentionDays: 90,
};

function manualRollupPlan(config: InstanceConfig, now: number): RollupPlan {
  const end = Math.floor(now / 60000) + 1;
  return {
    beforeMinute: end - (config.rollupAfterDays || 7) * 1440,
    retentionBeforeMinute: end - config.retentionDays * 1440,
  };
}

function escapePromLabel(value: string): string {
  return value.replaceAll("\\", "\\\\").replaceAll("\"", "\\\"").replaceAll("\n", "\\n");
}

export class Collectors {
  readonly meta: MetaStore;
  private readonly sources: Collector[] = [];
  private readonly managed: boolean;

  constructor(config = loadConfig()) {
    this.managed = config.managed;
    const hasRealInstances = config.instances.length > 0;
    this.meta = new MetaStore(hasRealInstances ? config.dataDir : undefined);
    try {
      if (!hasRealInstances) {
        this.meta.seedDemoMeta();
      }
      for (const instance of hasRealInstances ? config.instances : [demo]) {
        this.sources.push(new Collector(instance, config.dataDir, this.meta));
      }
    } catch (error) {
      this.close();
      throw error;
    }
  }

  private instanceSummaries(): InstanceSummary[] {
    return this.sources.map(source => {
      const { id, name } = source.config;
      const { mode, lastSample } = source.status(this.managed);
      return { id, name, mode, lastSample };
    });
  }

  private applyAliases(connections: LiveConnection[]): LiveConnection[] {
    const aliasMap = this.meta.resolveAliasMap();
    if (!aliasMap.size) return connections;
    return connections.map(conn => {
      const alias = aliasMap.get(conn.user) ?? aliasMap.get(conn.ip);
      return alias ? { ...conn, aliasName: alias.name } : conn;
    });
  }

  private sourceStorage(source: Collector, now: number): StorageStats {
    const st = source.status(this.managed);
    const db = source.read(now);
    const stats = storageStats(db, source.store.database.location());
    return {
      instance: source.config.id,
      name: source.config.name,
      mode: st.mode,
      ...stats,
      rollupAfterDays: source.config.rollupAfterDays ?? 0,
      manualRollup: manualRollupPlan(source.config, now),
      retentionDays: source.config.retentionDays,
      billingDay: st.billingDay ?? source.config.billingDay ?? 1,
      transport: st.transport ?? (source.config.transport ?? "http"),
      activeTransport: st.activeTransport ?? "http",
    };
  }

  read(id: string, now: number) {
    const selected = id ? this.sources.find(source => source.config.id === id) : this.sources[0];
    if (!selected) return;
    const instances = this.instanceSummaries();
    const status = selected.status(this.managed);
    const meta = this.meta;
    return {
      get database() { return selected.read(now); },
      status,
      instance: selected.config.id,
      instances,
      billingDay: status.billingDay ?? selected.config.billingDay ?? 1,
      filePath: selected.store.database.location(),
      meta,
    };
  }

  readAll(now: number) {
    const instances = this.instanceSummaries();
    const statuses = this.sources.map(source => source.status(this.managed));
    const hasEndpoint = this.sources.some(source => Boolean(source.config.endpoint));
    const mode: Status["mode"] = !hasEndpoint
      ? "demo"
      : statuses.some(s => s.mode === "live")
        ? "live"
        : statuses.some(s => s.mode === "connecting")
          ? "connecting"
          : "offline";

    const samples = statuses.map(s => s.lastSample).filter((t): t is number => t !== null);
    const memories = statuses.map(s => s.memoryBytes).filter((m): m is number => typeof m === "number");
    const problems = this.sources
      .map((s, idx) => (statuses[idx].problem ? `${s.config.name}: ${statuses[idx].problem}` : ""))
      .filter(Boolean);

    const status: Status = {
      mode,
      endpoint: "",
      hasSecret: statuses.some(s => s.hasSecret),
      managed: this.managed,
      interval: Math.min(...statuses.map(s => s.interval)),
      retention: Math.max(...statuses.map(s => s.retention)),
      lastSample: samples.length ? Math.max(...samples) : null,
      problem: problems.join("；"),
      connections: statuses.reduce((sum, s) => sum + s.connections, 0),
      transport: statuses[0]?.transport ?? "http",
      activeTransport: statuses.some(s => s.activeTransport === "ws") ? "ws" : "http",
      memoryBytes: memories.length ? memories.reduce((sum, m) => sum + m, 0) : null,
      rollupAfterDays: Math.max(...statuses.map(s => s.rollupAfterDays ?? 0)),
      billingDay: statuses.every(item => item.billingDay === statuses[0].billingDay)
        ? statuses[0]?.billingDay : undefined,
    };

    const sources = this.sources.map((source, idx) => ({
      id: source.config.id,
      name: source.config.name,
      get database() { return source.read(now); },
      status: statuses[idx],
      billingDay: statuses[idx].billingDay ?? source.config.billingDay ?? 1,
    }));

    return {
      sources,
      status,
      instance: "all" as const,
      instances,
      meta: this.meta,
    };
  }

  liveSnapshot(id: string, now: number): LiveSnapshot | undefined {
    if (id === "all") {
      const snaps = this.sources.map(source => source.liveSnapshot(now));
      if (snaps.length === 1 && !this.sources[0].config.endpoint) {
        const single = snaps[0];
        return { ...single, connections: this.applyAliases(single.connections) };
      }
      const connections = this.applyAliases(snaps.flatMap(snap => snap.connections));
      const memories = snaps.map(snap => snap.memoryBytes).filter((m): m is number => m !== null);
      return {
        instance: "all",
        timestamp: snaps.length ? Math.max(...snaps.map(snap => snap.timestamp)) : now,
        transport: snaps.some(snap => snap.transport === "ws") ? "ws" : "http",
        downSpeed: snaps.reduce((sum, snap) => sum + snap.downSpeed, 0),
        upSpeed: snaps.reduce((sum, snap) => sum + snap.upSpeed, 0),
        memoryBytes: memories.length ? memories.reduce((sum, m) => sum + m, 0) : null,
        totalConnections: connections.length,
        connections,
      };
    }
    const selected = id ? this.sources.find(source => source.config.id === id) : this.sources[0];
    if (!selected) return;
    const snap = selected.liveSnapshot(now);
    return { ...snap, connections: this.applyAliases(snap.connections) };
  }

  async fetchMemory(id: string, now = Date.now()): Promise<number | null> {
    if (id === "all") {
      const values = await Promise.all(this.sources.map(source => source.fetchMemory(now)));
      const valid = values.filter((m): m is number => m !== null);
      return valid.length ? valid.reduce((sum, m) => sum + m, 0) : null;
    }
    const selected = id ? this.sources.find(source => source.config.id === id) : this.sources[0];
    if (!selected) return null;
    return selected.fetchMemory(now);
  }

  async killConnection(id: string, connectionId: string): Promise<{ ok: boolean; error?: string }> {
    const trimmedId = connectionId.trim();
    if (!trimmedId || /[\r\n\0]/.test(trimmedId)) {
      return { ok: false, error: "连接 ID 无效。" };
    }
    const selected = id === "all"
      ? this.sources.find(source => source.hasLiveConnection(trimmedId))
      : id
        ? this.sources.find(source => source.config.id === id)
        : this.sources[0];
    if (!selected) {
      return { ok: false, error: id === "all" ? "未找到该连接所属的实例。" : "未找到对应实例。" };
    }
    if (!selected.config.endpoint) {
      return { ok: false, error: "演示模式不支持断开连接。" };
    }
    try {
      const response = await fetch(`${selected.config.endpoint}/connections/${encodeURIComponent(trimmedId)}`, {
        method: "DELETE",
        headers: selected.config.secret ? { Authorization: `Bearer ${selected.config.secret}` } : {},
        signal: AbortSignal.timeout(8000),
        cache: "no-store",
        redirect: "error",
      });
      if (!response.ok && response.status !== 204) {
        return {
          ok: false,
          error: response.status === 401 || response.status === 403
            ? "控制器拒绝访问，请检查密钥。"
            : `断开连接失败（HTTP ${response.status}）。`,
        };
      }
      selected.removeLiveConnection(trimmedId);
      return { ok: true };
    } catch {
      return { ok: false, error: "无法连接 Mihomo 控制器，断开操作失败。" };
    }
  }

  async providers(
    id: string,
    now: number,
    force = false,
  ): Promise<{ providers: ProviderInfo[]; configuredRules: UnusedRule[]; proxyDailyRateBytes: number; billingDay?: number } | undefined> {
    if (id === "all") {
      const results = await Promise.all(this.sources.map(source => source.providers(now, force)));
      const ruleSet = new Set<string>();
      const configuredRules: UnusedRule[] = [];
      for (const item of results) {
        for (const rule of item.configuredRules) {
          const key = `${rule.type}\0${rule.payload}\0${rule.proxy}`;
          if (!ruleSet.has(key)) {
            ruleSet.add(key);
            configuredRules.push(rule);
          }
        }
      }
      return {
        providers: results.flatMap(item => item.providers.map(provider => ({
          ...provider, billingDay: item.billingDay, proxyDailyRateBytes: item.proxyDailyRateBytes,
        }))),
        configuredRules,
        proxyDailyRateBytes: results.reduce((sum, item) => sum + item.proxyDailyRateBytes, 0),
        billingDay: results.every(item => item.billingDay === results[0].billingDay)
          ? results[0]?.billingDay : undefined,
      };
    }
    const selected = id ? this.sources.find(source => source.config.id === id) : this.sources[0];
    if (!selected) return;
    return selected.providers(now, force);
  }

  storage(id: string, now: number): StorageStats[] | undefined {
    if (!id || id === "all") {
      return this.sources.map(source => this.sourceStorage(source, now));
    }
    const selected = this.sources.find(source => source.config.id === id);
    if (!selected) return;
    return [this.sourceStorage(selected, now)];
  }

  vacuum(id: string): { ok: boolean; stats?: StorageStats; error?: string } {
    if (id === "all") return { ok: false, error: "请选择单个实例执行此操作。" };
    const selected = id ? this.sources.find(source => source.config.id === id) : this.sources[0];
    if (!selected) return { ok: false, error: "未找到对应实例。" };
    try {
      vacuumStore(selected.store.database);
      return { ok: true, stats: this.sourceStorage(selected, Date.now()) };
    } catch (error) {
      return { ok: false, error: error instanceof Error ? error.message : "压缩数据库失败。" };
    }
  }

  rollupNow(id: string, now: number, confirmed?: RollupPlan): { ok: boolean; stats?: StorageStats; error?: string } {
    if (id === "all") return { ok: false, error: "请选择单个实例执行此操作。" };
    const selected = id ? this.sources.find(source => source.config.id === id) : this.sources[0];
    if (!selected) return { ok: false, error: "未找到对应实例。" };
    try {
      const current = manualRollupPlan(selected.config, now);
      const plan = confirmed ?? current;
      // A minute boundary can pass while the user is reviewing or downloading a backup.
      // Never roll up or prune a newer minute than the one shown in the dialog.
      if (!Number.isSafeInteger(plan.beforeMinute) || !Number.isSafeInteger(plan.retentionBeforeMinute) ||
          plan.beforeMinute <= 0 || plan.beforeMinute > current.beforeMinute ||
          current.beforeMinute - plan.beforeMinute !== current.retentionBeforeMinute - plan.retentionBeforeMinute) {
        return { ok: false, error: "降采样范围已变化，请刷新存储信息后重新确认。" };
      }
      rollup(selected.read(now), plan.beforeMinute, plan.retentionBeforeMinute);
      return { ok: true, stats: this.sourceStorage(selected, now) };
    } catch (error) {
      return { ok: false, error: error instanceof Error ? error.message : "执行降采样失败。" };
    }
  }

  backup(id: string, destPath: string): { ok: boolean; error?: string } {
    if (id === "all") return { ok: false, error: "请选择单个实例执行此操作。" };
    const selected = id ? this.sources.find(source => source.config.id === id) : this.sources[0];
    if (!selected) return { ok: false, error: "未找到对应实例。" };
    if (!destPath || destPath.includes("\0")) return { ok: false, error: "备份路径无效。" };
    try {
      backupStore(selected.read(Date.now()), destPath);
      return { ok: true };
    } catch (error) {
      return { ok: false, error: error instanceof Error ? error.message : "创建数据库备份失败。" };
    }
  }

  digest(
    id: string,
    period: "week" | "month",
    offset: number,
    now: number,
    tzOffset?: number,
  ): DigestReport | undefined {
    if (id === "all") {
      return buildDigest(
        this.sources.map(source => ({
          id: source.config.id,
          name: source.config.name,
          database: source.read(now),
        })),
        this.meta,
        { instance: "all", instanceName: "全部实例汇总", period, offset, now, tzOffset },
      );
    }
    const selected = id ? this.sources.find(source => source.config.id === id) : this.sources[0];
    if (!selected) return;
    return buildDigest(
      [{ id: selected.config.id, name: selected.config.name, database: selected.read(now) }],
      this.meta,
      { instance: selected.config.id, instanceName: selected.config.name, period, offset, now, tzOffset },
    );
  }

  prometheusMetrics(now: number): string {
    const upLines: string[] = [];
    const lastSampleLines: string[] = [];
    const activeConnLines: string[] = [];
    const memoryLines: string[] = [];
    const downLines: string[] = [];
    const upTrafficLines: string[] = [];
    const nodeLines: string[] = [];
    const coverageLines: string[] = [];
    const dbSizeLines: string[] = [];
    const unreadAlertLines: string[] = [];

    for (const source of this.sources) {
      const id = escapePromLabel(source.config.id);
      const name = escapePromLabel(source.config.name);
      const labels = `instance="${id}",name="${name}"`;
      const st = source.status(this.managed);
      const db = source.read(now);
      const stats = storageStats(db, source.store.database.location());
      const isDemo = !source.config.endpoint;

      const up = st.mode === "live" || st.mode === "demo" ? 1 : 0;
      upLines.push(`mihomo_collector_up{${labels}} ${up}`);

      const lastSec = st.lastSample !== null ? Math.round(st.lastSample / 1000) : isDemo ? Math.round(now / 1000) : 0;
      lastSampleLines.push(`mihomo_collector_last_sample_timestamp_seconds{${labels}} ${lastSec}`);

      const conns = isDemo ? demoLiveSnapshot(now).totalConnections : st.connections;
      activeConnLines.push(`mihomo_collector_active_connections{${labels}} ${conns}`);

      const mem = isDemo ? (demoLiveSnapshot(now).memoryBytes ?? 0) : (st.memoryBytes ?? 0);
      memoryLines.push(`mihomo_collector_memory_bytes{${labels}} ${mem}`);

      const hasTrafficHourly = hasTable(db, "traffic_hourly");
      const hasActivityHourly = hasTable(db, "activity_hourly");

      const tMin = db.prepare("SELECT coalesce(sum(down), 0) AS down, coalesce(sum(up), 0) AS up FROM traffic").get() as {
        down: number;
        up: number;
      };
      let totalDown = Number(tMin.down);
      let totalUp = Number(tMin.up);
      if (hasTrafficHourly) {
        const tHr = db.prepare("SELECT coalesce(sum(down), 0) AS down, coalesce(sum(up), 0) AS up FROM traffic_hourly").get() as {
          down: number;
          up: number;
        };
        totalDown += Number(tHr.down);
        totalUp += Number(tHr.up);
      }
      downLines.push(`mihomo_collector_traffic_download_bytes_total{${labels}} ${totalDown}`);
      upTrafficLines.push(`mihomo_collector_traffic_upload_bytes_total{${labels}} ${totalUp}`);

      const nodeTotals = new Map<string, number>();
      const addNodes = (rows: Array<{ outbound: string; bytes: number }>) => {
        for (const row of rows) {
          nodeTotals.set(row.outbound, (nodeTotals.get(row.outbound) ?? 0) + Number(row.bytes));
        }
      };
      addNodes(
        db.prepare("SELECT outbound, sum(down + up) AS bytes FROM activity GROUP BY outbound").all() as Array<{
          outbound: string;
          bytes: number;
        }>,
      );
      if (hasActivityHourly) {
        addNodes(
          db.prepare("SELECT outbound, sum(down + up) AS bytes FROM activity_hourly GROUP BY outbound").all() as Array<{
            outbound: string;
            bytes: number;
          }>,
        );
      }
      const sortedNodes = Array.from(nodeTotals.entries())
        .sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))
        .slice(0, 50);
      for (const [node, bytes] of sortedNodes) {
        const nodeLabel = escapePromLabel(node);
        const direct = isDirectNode(node) ? "true" : "false";
        nodeLines.push(`mihomo_collector_node_traffic_bytes{instance="${id}",node="${nodeLabel}",direct="${direct}"} ${bytes}`);
      }

      coverageLines.push(`mihomo_collector_attribution_coverage_ratio{${labels}} ${Number(stats.coverage.ratio.toFixed(6))}`);
      dbSizeLines.push(`mihomo_collector_db_size_bytes{${labels}} ${stats.dbSizeBytes}`);
      unreadAlertLines.push(`mihomo_collector_alerts_unread{${labels}} ${this.meta.countUnreadAlerts(source.config.id)}`);
    }

    const sections: string[] = [
      "# HELP mihomo_collector_up Whether the collector instance is healthy and sampling (1 = up, 0 = down).",
      "# TYPE mihomo_collector_up gauge",
      ...upLines,
      "# HELP mihomo_collector_last_sample_timestamp_seconds Unix timestamp of the last successful sample.",
      "# TYPE mihomo_collector_last_sample_timestamp_seconds gauge",
      ...lastSampleLines,
      "# HELP mihomo_collector_active_connections Number of active connections in the latest snapshot.",
      "# TYPE mihomo_collector_active_connections gauge",
      ...activeConnLines,
      "# HELP mihomo_collector_memory_bytes Reported Mihomo core memory usage in bytes.",
      "# TYPE mihomo_collector_memory_bytes gauge",
      ...memoryLines,
      "# HELP mihomo_collector_traffic_download_bytes_total Cumulative recorded download bytes.",
      "# TYPE mihomo_collector_traffic_download_bytes_total counter",
      ...downLines,
      "# HELP mihomo_collector_traffic_upload_bytes_total Cumulative recorded upload bytes.",
      "# TYPE mihomo_collector_traffic_upload_bytes_total counter",
      ...upTrafficLines,
      "# HELP mihomo_collector_node_traffic_bytes Cumulative traffic bytes per outbound node.",
      "# TYPE mihomo_collector_node_traffic_bytes counter",
      ...nodeLines,
      "# HELP mihomo_collector_attribution_coverage_ratio Ratio of attributed activity bytes to core traffic bytes over the last 24h.",
      "# TYPE mihomo_collector_attribution_coverage_ratio gauge",
      ...coverageLines,
      "# HELP mihomo_collector_db_size_bytes SQLite database size in bytes.",
      "# TYPE mihomo_collector_db_size_bytes gauge",
      ...dbSizeLines,
      "# HELP mihomo_collector_alerts_unread Number of unacknowledged alerts for the instance.",
      "# TYPE mihomo_collector_alerts_unread gauge",
      ...unreadAlertLines,
    ];

    return sections.join("\n") + "\n";
  }

  ready() {
    return this.sources.every(source => {
      if (!source.config.endpoint) return false;
      source.store.database.prepare("SELECT minute FROM traffic ORDER BY minute DESC LIMIT 1").get();
      return true;
    });
  }

  health(now: number) {
    const instances = this.sources.filter(source => source.config.endpoint).map(source => {
      const { mode, lastSample, interval } = source.status(this.managed);
      const ready = mode === "live" && lastSample !== null && now - lastSample <= Math.max(15000, interval * 3);
      return { id: source.config.id, ready, lastSample };
    });
    const ready = instances.length > 0 && instances.every(instance => instance.ready);
    const lastSample = ready ? Math.min(...instances.map(instance => instance.lastSample!)) : null;
    return { ready, lastSample, instances };
  }

  close() {
    for (const source of this.sources) {
      try {
        source.close();
      } catch {
        // Continue closing remaining sources and meta store.
      }
    }
    try {
      this.meta.close();
    } catch {
      // Ignore already-closed meta store.
    }
  }
}

export function collector() {
  const runtime = globalThis as typeof globalThis & { mihomoCollector?: Collectors };
  return runtime.mihomoCollector ??= new Collectors();
}
