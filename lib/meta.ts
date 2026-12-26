import { randomUUID } from "node:crypto";
import { mkdirSync } from "node:fs";
import { join } from "node:path";
import { DatabaseSync, type SQLInputValue } from "node:sqlite";
import type {
  AlertEvent,
  AlertRule,
  AlertRuleType,
  DeviceAlias,
  InstancePrefs,
  WebhookChannel,
} from "./model.ts";

export const ALERT_RULE_TYPES: readonly AlertRuleType[] = [
  "spike_user",
  "spike_host",
  "spike_proxy",
  "high_upload",
  "new_device",
  "collector_offline",
];

export const WEBHOOK_CHANNELS: readonly WebhookChannel[] = [
  "generic",
  "telegram",
  "bark",
  "feishu",
  "wecom",
  "discord",
  "ntfy",
];

export const DIGEST_SCHEDULES = ["off", "weekly", "monthly"] as const;

const RULE_TYPE_SET = new Set<string>(ALERT_RULE_TYPES);
const CHANNEL_SET = new Set<string>(WEBHOOK_CHANNELS);
const SCHEDULE_SET = new Set<string>(DIGEST_SCHEDULES);
const SEVERITY_SET = new Set<string>(["info", "warn", "critical"]);

export function validateWebhookUrl(url: string): string {
  const trimmed = url.trim();
  if (!trimmed) return "";
  if (trimmed.length > 2048 || /[\r\n\0]/.test(trimmed)) {
    throw new Error("Webhook 地址格式无效。");
  }
  if (!/^https?:\/\//i.test(trimmed) || !URL.canParse(trimmed)) {
    throw new Error("Webhook 地址必须以 http:// 或 https:// 开头。");
  }
  return trimmed;
}

function validateId(id: string | undefined): string {
  if (id === undefined || id === "") return randomUUID();
  const trimmed = id.trim();
  if (!/^[A-Za-z0-9_-]{1,64}$/.test(trimmed)) {
    throw new Error("ID 必须是 1–64 位字母、数字、下划线或短横线。");
  }
  return trimmed;
}

function validateText(value: unknown, field: string, max: number, required = false): string {
  if (typeof value !== "string") {
    if (!required && value === undefined) return "";
    throw new Error(`${field} 必须是字符串。`);
  }
  const trimmed = value.trim();
  if (required && !trimmed) throw new Error(`${field} 不能为空。`);
  if (trimmed.length > max) throw new Error(`${field} 长度不能超过 ${max} 个字符。`);
  return trimmed;
}

function parseMembers(raw: string): string[] {
  try {
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? parsed.filter((item): item is string => typeof item === "string") : [];
  } catch {
    return [];
  }
}

export type AliasInput = {
  id?: string;
  name: string;
  group?: string;
  icon?: string;
  members: string[];
  updatedAt?: number;
};

export type AlertRuleInput = {
  id?: string;
  name: string;
  instance?: string;
  type: AlertRuleType;
  enabled?: boolean;
  thresholdMB?: number;
  windowMinutes?: number;
  cooldownMinutes?: number;
  webhookChannel?: WebhookChannel;
  webhookUrl?: string;
  webhookToken?: string;
};

export type AlertEventInput = {
  id?: string;
  ruleId: string;
  ruleName: string;
  instance: string;
  type: AlertRuleType;
  severity: "info" | "warn" | "critical";
  title: string;
  detail: string;
  value?: number;
  acknowledged?: boolean;
  notified?: boolean;
  notifyError?: string;
  createdAt?: number;
};

export type KnownDevice = {
  instance: string;
  member: string;
  firstSeen: number;
  lastSeen: number;
};

export class MetaStore {
  readonly database: DatabaseSync;

  constructor(dataDir?: string) {
    if (dataDir) mkdirSync(dataDir, { recursive: true, mode: 0o700 });
    this.database = new DatabaseSync(dataDir ? join(dataDir, "meta.sqlite") : ":memory:");
    this.database.exec(`
      PRAGMA busy_timeout = 5000;
      PRAGMA journal_mode = WAL;
      PRAGMA synchronous = NORMAL;

      CREATE TABLE IF NOT EXISTS device_aliases (
        id TEXT PRIMARY KEY,
        name TEXT NOT NULL,
        grp TEXT NOT NULL DEFAULT '',
        icon TEXT NOT NULL DEFAULT '',
        members TEXT NOT NULL,
        updated_at INTEGER NOT NULL
      );

      CREATE TABLE IF NOT EXISTS alert_rules (
        id TEXT PRIMARY KEY,
        name TEXT NOT NULL,
        instance TEXT NOT NULL DEFAULT '',
        type TEXT NOT NULL,
        enabled INTEGER NOT NULL DEFAULT 1,
        threshold_mb REAL NOT NULL DEFAULT 0,
        window_minutes INTEGER NOT NULL DEFAULT 60,
        cooldown_minutes INTEGER NOT NULL DEFAULT 30,
        webhook_channel TEXT NOT NULL DEFAULT 'generic',
        webhook_url TEXT NOT NULL DEFAULT '',
        webhook_token TEXT NOT NULL DEFAULT '',
        created_at INTEGER NOT NULL,
        updated_at INTEGER NOT NULL
      );

      CREATE TABLE IF NOT EXISTS alert_events (
        id TEXT PRIMARY KEY,
        rule_id TEXT NOT NULL,
        rule_name TEXT NOT NULL,
        instance TEXT NOT NULL,
        type TEXT NOT NULL,
        severity TEXT NOT NULL,
        title TEXT NOT NULL,
        detail TEXT NOT NULL,
        value REAL NOT NULL DEFAULT 0,
        acknowledged INTEGER NOT NULL DEFAULT 0,
        notified INTEGER NOT NULL DEFAULT 0,
        notify_error TEXT NOT NULL DEFAULT '',
        created_at INTEGER NOT NULL
      );
      CREATE INDEX IF NOT EXISTS idx_alert_events_created ON alert_events(created_at DESC);
      CREATE INDEX IF NOT EXISTS idx_alert_events_instance ON alert_events(instance, acknowledged, created_at DESC);
      CREATE INDEX IF NOT EXISTS idx_alert_events_rule ON alert_events(rule_id, instance, created_at DESC);

      CREATE TABLE IF NOT EXISTS known_devices (
        instance TEXT NOT NULL,
        member TEXT NOT NULL,
        first_seen INTEGER NOT NULL,
        last_seen INTEGER NOT NULL,
        PRIMARY KEY (instance, member)
      ) WITHOUT ROWID;

      CREATE TABLE IF NOT EXISTS instance_prefs (
        instance TEXT PRIMARY KEY,
        billing_day INTEGER NOT NULL DEFAULT 1,
        digest_webhook_channel TEXT NOT NULL DEFAULT 'generic',
        digest_webhook_url TEXT NOT NULL DEFAULT '',
        digest_webhook_token TEXT NOT NULL DEFAULT '',
        digest_schedule TEXT NOT NULL DEFAULT 'off',
        last_digest_at INTEGER NOT NULL DEFAULT 0
      );
    `);
  }

  close() {
    this.database.close();
  }

  // ---- Device Aliases ----

  listAliases(): DeviceAlias[] {
    const rows = this.database
      .prepare("SELECT id, name, grp, icon, members, updated_at FROM device_aliases ORDER BY grp, name, id")
      .all() as Array<{ id: string; name: string; grp: string; icon: string; members: string; updated_at: number }>;
    return rows.map(row => ({
      id: row.id,
      name: row.name,
      group: row.grp,
      icon: row.icon,
      members: parseMembers(row.members),
      updatedAt: Number(row.updated_at),
    }));
  }

  getAlias(id: string): DeviceAlias | undefined {
    const row = this.database
      .prepare("SELECT id, name, grp, icon, members, updated_at FROM device_aliases WHERE id = ?")
      .get(id) as { id: string; name: string; grp: string; icon: string; members: string; updated_at: number } | undefined;
    if (!row) return undefined;
    return {
      id: row.id,
      name: row.name,
      group: row.grp,
      icon: row.icon,
      members: parseMembers(row.members),
      updatedAt: Number(row.updated_at),
    };
  }

  upsertAlias(input: AliasInput): DeviceAlias {
    const id = validateId(input.id);
    const name = validateText(input.name, "设备别名", 100, true);
    const group = validateText(input.group ?? "", "分组名称", 64);
    const icon = validateText(input.icon ?? "", "图标", 32);
    if (!Array.isArray(input.members)) throw new Error("members 必须是数组。");
    const uniqueMembers = Array.from(
      new Set(
        input.members
          .map(item => (typeof item === "string" ? item.trim() : ""))
          .filter(Boolean)
          .map(item => item.slice(0, 512)),
      ),
    );
    if (!uniqueMembers.length) throw new Error("至少需要关联一个用户或 IP。");
    if (uniqueMembers.length > 100) throw new Error("单个别名最多关联 100 个成员。");
    const updatedAt = input.updatedAt ?? Date.now();
    this.database
      .prepare(`
        INSERT INTO device_aliases (id, name, grp, icon, members, updated_at)
        VALUES (?, ?, ?, ?, ?, ?)
        ON CONFLICT(id) DO UPDATE SET
          name = excluded.name,
          grp = excluded.grp,
          icon = excluded.icon,
          members = excluded.members,
          updated_at = excluded.updated_at
      `)
      .run(id, name, group, icon, JSON.stringify(uniqueMembers), updatedAt);
    return { id, name, group, icon, members: uniqueMembers, updatedAt };
  }

  deleteAlias(id: string): boolean {
    const result = this.database.prepare("DELETE FROM device_aliases WHERE id = ?").run(id);
    return Number(result.changes) > 0;
  }

  resolveAliasMap(): Map<string, DeviceAlias> {
    const map = new Map<string, DeviceAlias>();
    for (const alias of this.listAliases()) {
      for (const member of alias.members) {
        if (!map.has(member)) map.set(member, alias);
      }
    }
    return map;
  }

  // ---- Alert Rules ----

  private mapRule(row: Record<string, unknown>): AlertRule {
    return {
      id: String(row.id),
      name: String(row.name),
      instance: String(row.instance),
      type: String(row.type) as AlertRuleType,
      enabled: Boolean(row.enabled),
      thresholdMB: Number(row.threshold_mb),
      windowMinutes: Number(row.window_minutes),
      cooldownMinutes: Number(row.cooldown_minutes),
      webhookChannel: String(row.webhook_channel) as WebhookChannel,
      webhookUrl: String(row.webhook_url),
      webhookToken: String(row.webhook_token),
      createdAt: Number(row.created_at),
      updatedAt: Number(row.updated_at),
    };
  }

  listAlertRules(instance?: string): AlertRule[] {
    const rows = (instance !== undefined
      ? this.database
          .prepare("SELECT * FROM alert_rules WHERE instance = '' OR instance = ? ORDER BY created_at DESC, id")
          .all(instance)
      : this.database.prepare("SELECT * FROM alert_rules ORDER BY created_at DESC, id").all()) as Record<string, unknown>[];
    return rows.map(row => this.mapRule(row));
  }

  getAlertRule(id: string): AlertRule | undefined {
    const row = this.database.prepare("SELECT * FROM alert_rules WHERE id = ?").get(id) as
      | Record<string, unknown>
      | undefined;
    return row ? this.mapRule(row) : undefined;
  }

  upsertAlertRule(input: AlertRuleInput): AlertRule {
    const id = validateId(input.id);
    const name = validateText(input.name, "规则名称", 120, true);
    const instance = validateText(input.instance ?? "", "实例", 64);
    if (!RULE_TYPE_SET.has(input.type)) throw new Error(`未知告警类型: ${String(input.type)}`);
    const enabled = input.enabled ?? true;
    const thresholdMB = input.thresholdMB ?? 0;
    if (typeof thresholdMB !== "number" || !Number.isFinite(thresholdMB) || thresholdMB < 0) {
      throw new Error("阈值必须为非负数。");
    }
    const windowMinutes = input.windowMinutes ?? 60;
    if (typeof windowMinutes !== "number" || !Number.isInteger(windowMinutes) || windowMinutes < 1 || windowMinutes > 10080) {
      throw new Error("统计窗口应为 1–10080 分钟的整数。");
    }
    const cooldownMinutes = input.cooldownMinutes ?? 30;
    if (typeof cooldownMinutes !== "number" || !Number.isInteger(cooldownMinutes) || cooldownMinutes < 1 || cooldownMinutes > 10080) {
      throw new Error("冷却时间应为 1–10080 分钟的整数。");
    }
    const webhookChannel = input.webhookChannel ?? "generic";
    if (!CHANNEL_SET.has(webhookChannel)) throw new Error(`未知通知渠道: ${String(webhookChannel)}`);
    const webhookUrl = validateWebhookUrl(input.webhookUrl ?? "");
    const webhookToken = validateText(input.webhookToken ?? "", "Webhook Token", 1024);
    if (/[\r\n\0]/.test(webhookToken)) throw new Error("Webhook Token 包含非法字符。");

    const now = Date.now();
    const existing = this.getAlertRule(id);
    const createdAt = existing?.createdAt ?? now;
    this.database
      .prepare(`
        INSERT INTO alert_rules (
          id, name, instance, type, enabled, threshold_mb, window_minutes, cooldown_minutes,
          webhook_channel, webhook_url, webhook_token, created_at, updated_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
        ON CONFLICT(id) DO UPDATE SET
          name = excluded.name,
          instance = excluded.instance,
          type = excluded.type,
          enabled = excluded.enabled,
          threshold_mb = excluded.threshold_mb,
          window_minutes = excluded.window_minutes,
          cooldown_minutes = excluded.cooldown_minutes,
          webhook_channel = excluded.webhook_channel,
          webhook_url = excluded.webhook_url,
          webhook_token = excluded.webhook_token,
          updated_at = excluded.updated_at
      `)
      .run(
        id,
        name,
        instance,
        input.type,
        enabled ? 1 : 0,
        thresholdMB,
        windowMinutes,
        cooldownMinutes,
        webhookChannel,
        webhookUrl,
        webhookToken,
        createdAt,
        now,
      );
    return {
      id,
      name,
      instance,
      type: input.type,
      enabled,
      thresholdMB,
      windowMinutes,
      cooldownMinutes,
      webhookChannel,
      webhookUrl,
      webhookToken,
      createdAt,
      updatedAt: now,
    };
  }

  deleteAlertRule(id: string): boolean {
    const result = this.database.prepare("DELETE FROM alert_rules WHERE id = ?").run(id);
    return Number(result.changes) > 0;
  }

  // ---- Alert Events ----

  private mapEvent(row: Record<string, unknown>): AlertEvent {
    return {
      id: String(row.id),
      ruleId: String(row.rule_id),
      ruleName: String(row.rule_name),
      instance: String(row.instance),
      type: String(row.type) as AlertRuleType,
      severity: String(row.severity) as AlertEvent["severity"],
      title: String(row.title),
      detail: String(row.detail),
      value: Number(row.value),
      acknowledged: Boolean(row.acknowledged),
      notified: Boolean(row.notified),
      notifyError: String(row.notify_error),
      createdAt: Number(row.created_at),
    };
  }

  listAlertEvents(options: { instance?: string; acknowledged?: boolean; limit?: number; offset?: number } = {}): AlertEvent[] {
    const where: string[] = [];
    const args: SQLInputValue[] = [];
    if (options.instance) {
      where.push("instance = ?");
      args.push(options.instance);
    }
    if (options.acknowledged !== undefined) {
      where.push("acknowledged = ?");
      args.push(options.acknowledged ? 1 : 0);
    }
    const limit = Math.min(500, Math.max(1, Math.trunc(options.limit ?? 100)));
    const offset = Math.max(0, Math.trunc(options.offset ?? 0));
    const clause = where.length ? `WHERE ${where.join(" AND ")}` : "";
    const rows = this.database
      .prepare(`SELECT * FROM alert_events ${clause} ORDER BY created_at DESC, id LIMIT ? OFFSET ?`)
      .all(...args, limit, offset) as Record<string, unknown>[];
    return rows.map(row => this.mapEvent(row));
  }

  addAlertEvent(input: AlertEventInput): AlertEvent {
    const id = validateId(input.id);
    if (!RULE_TYPE_SET.has(input.type)) throw new Error(`未知告警类型: ${String(input.type)}`);
    if (!SEVERITY_SET.has(input.severity)) throw new Error(`未知严重级别: ${String(input.severity)}`);
    const ruleId = validateText(input.ruleId, "ruleId", 64, true);
    const ruleName = validateText(input.ruleName, "ruleName", 120, true);
    const instance = validateText(input.instance, "instance", 64);
    const title = validateText(input.title, "title", 200, true);
    const detail = validateText(input.detail, "detail", 2000);
    const value = Number.isFinite(input.value) ? Number(input.value) : 0;
    const acknowledged = Boolean(input.acknowledged);
    const notified = Boolean(input.notified);
    const notifyError = validateText(input.notifyError ?? "", "notifyError", 500);
    const createdAt = input.createdAt ?? Date.now();

    this.database
      .prepare(`
        INSERT INTO alert_events (
          id, rule_id, rule_name, instance, type, severity, title, detail, value,
          acknowledged, notified, notify_error, created_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      `)
      .run(
        id,
        ruleId,
        ruleName,
        instance,
        input.type,
        input.severity,
        title,
        detail,
        value,
        acknowledged ? 1 : 0,
        notified ? 1 : 0,
        notifyError,
        createdAt,
      );
    return {
      id,
      ruleId,
      ruleName,
      instance,
      type: input.type,
      severity: input.severity,
      title,
      detail,
      value,
      acknowledged,
      notified,
      notifyError,
      createdAt,
    };
  }

  acknowledgeAlertEvent(id: string): boolean {
    const result = this.database.prepare("UPDATE alert_events SET acknowledged = 1 WHERE id = ?").run(id);
    return Number(result.changes) > 0;
  }

  acknowledgeAllAlertEvents(instance?: string): number {
    const result = instance
      ? this.database.prepare("UPDATE alert_events SET acknowledged = 1 WHERE acknowledged = 0 AND instance = ?").run(instance)
      : this.database.prepare("UPDATE alert_events SET acknowledged = 1 WHERE acknowledged = 0").run();
    return Number(result.changes);
  }

  countUnreadAlerts(instance?: string): number {
    const row = (instance
      ? this.database
          .prepare("SELECT count(*) AS n FROM alert_events WHERE acknowledged = 0 AND instance = ?")
          .get(instance)
      : this.database.prepare("SELECT count(*) AS n FROM alert_events WHERE acknowledged = 0").get()) as
      | { n?: number }
      | undefined;
    return Number(row?.n ?? 0);
  }

  lastAlertEventTime(ruleId: string, instance?: string): number | null {
    const row = (instance !== undefined
      ? this.database
          .prepare("SELECT max(created_at) AS ts FROM alert_events WHERE rule_id = ? AND instance = ?")
          .get(ruleId, instance)
      : this.database.prepare("SELECT max(created_at) AS ts FROM alert_events WHERE rule_id = ?").get(ruleId)) as
      | { ts: number | null }
      | undefined;
    return row?.ts !== null && row?.ts !== undefined ? Number(row.ts) : null;
  }

  pruneAlertEvents(beforeMs: number): number {
    const result = this.database.prepare("DELETE FROM alert_events WHERE created_at < ?").run(beforeMs);
    return Number(result.changes);
  }

  // ---- Known Devices ----

  listKnownDevices(instance: string): KnownDevice[] {
    const rows = this.database
      .prepare("SELECT instance, member, first_seen, last_seen FROM known_devices WHERE instance = ? ORDER BY first_seen DESC")
      .all(instance) as Array<{ instance: string; member: string; first_seen: number; last_seen: number }>;
    return rows.map(row => ({
      instance: row.instance,
      member: row.member,
      firstSeen: Number(row.first_seen),
      lastSeen: Number(row.last_seen),
    }));
  }

  isKnownDevice(instance: string, member: string): boolean {
    const row = this.database
      .prepare("SELECT 1 AS found FROM known_devices WHERE instance = ? AND member = ?")
      .get(instance, member);
    return Boolean(row);
  }

  recordKnownDevice(instance: string, member: string, now = Date.now()): { isNew: boolean } {
    const existed = this.isKnownDevice(instance, member);
    this.database
      .prepare(`
        INSERT INTO known_devices (instance, member, first_seen, last_seen)
        VALUES (?, ?, ?, ?)
        ON CONFLICT(instance, member) DO UPDATE SET last_seen = max(last_seen, excluded.last_seen)
      `)
      .run(instance, member, now, now);
    return { isNew: !existed };
  }

  recordKnownDevicesBatch(instance: string, members: string[], now = Date.now()): string[] {
    const unique = Array.from(new Set(members.map(m => m.trim()).filter(Boolean)));
    if (!unique.length) return [];
    const added: string[] = [];
    const check = this.database.prepare("SELECT 1 FROM known_devices WHERE instance = ? AND member = ?");
    const upsert = this.database.prepare(`
      INSERT INTO known_devices (instance, member, first_seen, last_seen)
      VALUES (?, ?, ?, ?)
      ON CONFLICT(instance, member) DO UPDATE SET last_seen = max(last_seen, excluded.last_seen)
    `);
    this.database.exec("BEGIN IMMEDIATE");
    try {
      for (const member of unique) {
        if (!check.get(instance, member)) added.push(member);
        upsert.run(instance, member, now, now);
      }
      this.database.exec("COMMIT");
    } catch (error) {
      this.database.exec("ROLLBACK");
      throw error;
    }
    return added;
  }

  // ---- Instance Prefs ----

  private mapPrefs(row: Record<string, unknown>): InstancePrefs {
    return {
      instance: String(row.instance),
      billingDay: Number(row.billing_day),
      digestWebhookChannel: String(row.digest_webhook_channel) as WebhookChannel,
      digestWebhookUrl: String(row.digest_webhook_url),
      digestWebhookToken: String(row.digest_webhook_token),
      digestSchedule: String(row.digest_schedule) as InstancePrefs["digestSchedule"],
      lastDigestAt: Number(row.last_digest_at),
    };
  }

  getInstancePrefs(instance: string, defaults?: { billingDay?: number }): InstancePrefs {
    const row = this.database.prepare("SELECT * FROM instance_prefs WHERE instance = ?").get(instance) as
      | Record<string, unknown>
      | undefined;
    if (row) return this.mapPrefs(row);
    return {
      instance,
      billingDay: defaults?.billingDay ?? 1,
      digestWebhookChannel: "generic",
      digestWebhookUrl: "",
      digestWebhookToken: "",
      digestSchedule: "off",
      lastDigestAt: 0,
    };
  }

  setInstancePrefs(instance: string, patch: Partial<Omit<InstancePrefs, "instance">>): InstancePrefs {
    const instanceId = validateText(instance, "instance", 64, true);
    const current = this.getInstancePrefs(instanceId);
    const billingDay = patch.billingDay ?? current.billingDay;
    if (typeof billingDay !== "number" || !Number.isInteger(billingDay) || billingDay < 1 || billingDay > 31) {
      throw new Error("账单日应为 1–31 的整数。");
    }
    const digestWebhookChannel = patch.digestWebhookChannel ?? current.digestWebhookChannel;
    if (!CHANNEL_SET.has(digestWebhookChannel)) {
      throw new Error(`未知通知渠道: ${String(digestWebhookChannel)}`);
    }
    const digestWebhookUrl =
      patch.digestWebhookUrl !== undefined ? validateWebhookUrl(patch.digestWebhookUrl) : current.digestWebhookUrl;
    const digestWebhookToken =
      patch.digestWebhookToken !== undefined
        ? validateText(patch.digestWebhookToken, "Webhook Token", 1024)
        : current.digestWebhookToken;
    if (/[\r\n\0]/.test(digestWebhookToken)) throw new Error("Webhook Token 包含非法字符。");
    const digestSchedule = patch.digestSchedule ?? current.digestSchedule;
    if (!SCHEDULE_SET.has(digestSchedule)) {
      throw new Error(`未知报告周期: ${String(digestSchedule)}`);
    }
    const lastDigestAt = patch.lastDigestAt ?? current.lastDigestAt;
    if (typeof lastDigestAt !== "number" || !Number.isInteger(lastDigestAt) || lastDigestAt < 0) {
      throw new Error("lastDigestAt 应为非负整数。");
    }

    this.database
      .prepare(`
        INSERT INTO instance_prefs (
          instance, billing_day, digest_webhook_channel, digest_webhook_url,
          digest_webhook_token, digest_schedule, last_digest_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?)
        ON CONFLICT(instance) DO UPDATE SET
          billing_day = excluded.billing_day,
          digest_webhook_channel = excluded.digest_webhook_channel,
          digest_webhook_url = excluded.digest_webhook_url,
          digest_webhook_token = excluded.digest_webhook_token,
          digest_schedule = excluded.digest_schedule,
          last_digest_at = excluded.last_digest_at
      `)
      .run(
        instanceId,
        billingDay,
        digestWebhookChannel,
        digestWebhookUrl,
        digestWebhookToken,
        digestSchedule,
        lastDigestAt,
      );

    return {
      instance: instanceId,
      billingDay,
      digestWebhookChannel,
      digestWebhookUrl,
      digestWebhookToken,
      digestSchedule,
      lastDigestAt,
    };
  }

  listInstancePrefs(): InstancePrefs[] {
    const rows = this.database.prepare("SELECT * FROM instance_prefs ORDER BY instance").all() as Record<string, unknown>[];
    return rows.map(row => this.mapPrefs(row));
  }

  // ---- Demo Seeding ----

  seedDemoMeta(now = Date.now()) {
    const hasAliases = Number((this.database.prepare("SELECT count(*) AS n FROM device_aliases").get() as { n: number }).n) > 0;
    const hasRules = Number((this.database.prepare("SELECT count(*) AS n FROM alert_rules").get() as { n: number }).n) > 0;
    const hasEvents = Number((this.database.prepare("SELECT count(*) AS n FROM alert_events").get() as { n: number }).n) > 0;
    if (hasAliases || hasRules || hasEvents) return;

    this.upsertAlias({
      id: "demo-alias-ethan",
      name: "MacBook Pro (Ethan)",
      group: "工作设备",
      icon: "laptop",
      members: ["Ethan", "192.168.1.101"],
      updatedAt: now - 86400000 * 5,
    });
    this.upsertAlias({
      id: "demo-alias-alice",
      name: "iPhone 16 Pro (Alice)",
      group: "移动设备",
      icon: "smartphone",
      members: ["Alice", "192.168.1.102"],
      updatedAt: now - 86400000 * 4,
    });
    this.upsertAlias({
      id: "demo-alias-kevin",
      name: "客厅 Apple TV",
      group: "智能家居",
      icon: "tv",
      members: ["Kevin", "192.168.1.103"],
      updatedAt: now - 86400000 * 3,
    });
    this.upsertAlias({
      id: "demo-alias-sophia",
      name: "家庭 NAS",
      group: "服务器",
      icon: "server",
      members: ["Sophia", "192.168.1.104"],
      updatedAt: now - 86400000 * 2,
    });

    const spikeUser = this.upsertAlertRule({
      id: "demo-rule-spike-user",
      name: "单用户小时流量突增",
      instance: "demo",
      type: "spike_user",
      enabled: true,
      thresholdMB: 2048,
      windowMinutes: 60,
      cooldownMinutes: 60,
      webhookChannel: "generic",
    });
    const spikeProxy = this.upsertAlertRule({
      id: "demo-rule-spike-proxy",
      name: "代理出站流量突增",
      instance: "demo",
      type: "spike_proxy",
      enabled: true,
      thresholdMB: 5120,
      windowMinutes: 60,
      cooldownMinutes: 60,
      webhookChannel: "telegram",
    });
    const highUpload = this.upsertAlertRule({
      id: "demo-rule-high-upload",
      name: "异常高上传流量检测",
      instance: "demo",
      type: "high_upload",
      enabled: true,
      thresholdMB: 512,
      windowMinutes: 60,
      cooldownMinutes: 120,
      webhookChannel: "feishu",
    });
    const newDevice = this.upsertAlertRule({
      id: "demo-rule-new-device",
      name: "新设备首次上线",
      instance: "demo",
      type: "new_device",
      enabled: true,
      thresholdMB: 0,
      windowMinutes: 60,
      cooldownMinutes: 15,
      webhookChannel: "bark",
    });

    this.addAlertEvent({
      id: "demo-evt-1",
      ruleId: spikeUser.id,
      ruleName: spikeUser.name,
      instance: "demo",
      type: "spike_user",
      severity: "warn",
      title: "Ethan 近 1 小时流量超过 2.0 GB",
      detail: "用户 MacBook Pro (Ethan) 在最近 60 分钟累计产生 2.46 GB 流量，主要流向 googlevideo.com 与 github.com。",
      value: 2519,
      acknowledged: false,
      notified: true,
      createdAt: now - 25 * 60000,
    });
    this.addAlertEvent({
      id: "demo-evt-2",
      ruleId: newDevice.id,
      ruleName: newDevice.name,
      instance: "demo",
      type: "new_device",
      severity: "info",
      title: "检测到新设备上线：David (192.168.1.124)",
      detail: "实例 demo 首次观测到成员 David，已自动纳入设备基线。",
      value: 1,
      acknowledged: false,
      notified: true,
      createdAt: now - 2 * 3600000,
    });
    this.addAlertEvent({
      id: "demo-evt-3",
      ruleId: highUpload.id,
      ruleName: highUpload.name,
      instance: "demo",
      type: "high_upload",
      severity: "critical",
      title: "家庭 NAS 上传流量异常偏高",
      detail: "Sophia (192.168.1.104) 最近 60 分钟上传 842 MB，上传占比超过下载流量。",
      value: 842,
      acknowledged: true,
      notified: true,
      createdAt: now - 14 * 3600000,
    });
    this.addAlertEvent({
      id: "demo-evt-4",
      ruleId: spikeProxy.id,
      ruleName: spikeProxy.name,
      instance: "demo",
      type: "spike_proxy",
      severity: "warn",
      title: "代理节点近 1 小时流量突破 5.0 GB",
      detail: "香港 01 与 新加坡 01 出站流量合计 5.62 GB，其中 🐟 漏网之鱼 占比 12.4%。",
      value: 5755,
      acknowledged: true,
      notified: true,
      createdAt: now - 30 * 3600000,
    });

    this.recordKnownDevicesBatch(
      "demo",
      ["Ethan", "Alice", "Kevin", "Sophia", "Daniel", "Mia", "Leo", "Olivia"],
      now - 86400000 * 7,
    );
    this.setInstancePrefs("demo", { billingDay: 1, digestSchedule: "weekly" });
  }
}

export function openMetaStore(dataDir?: string): MetaStore {
  return new MetaStore(dataDir);
}
