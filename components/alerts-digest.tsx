"use client";

import { Button } from "@heroui/react";
import {
  Bell,
  BellRing,
  Check,
  CheckCheck,
  ChevronDown,
  ChevronUp,
  CircleAlert,
  Copy,
  FileText,
  Pencil,
  Plus,
  Send,
  Settings2,
  Trash2,
  X,
} from "lucide-react";
import { useCallback, useEffect, useRef, useState } from "react";
import type {
  AlertEvent,
  AlertRule,
  AlertRuleType,
  DashboardReport,
  DigestReport,
  InstancePrefs,
  Query,
  WebhookChannel,
} from "@/lib/model";
import { ConfirmDialog } from "./confirm-dialog";
import { bytes, percent } from "./format";
import { useDateLabel } from "./use-date-label";
import "./digest.css";

const RULE_TYPE_LABELS: Record<AlertRuleType, string> = {
  spike_user: "单用户突增",
  spike_host: "单网站突增",
  spike_proxy: "代理流量突增",
  high_upload: "异常高上传",
  new_device: "新设备接入",
  collector_offline: "控制器断线",
};

const RULE_TYPE_NEEDS_THRESHOLD: Record<AlertRuleType, boolean> = {
  spike_user: true,
  spike_host: true,
  spike_proxy: true,
  high_upload: true,
  new_device: false,
  collector_offline: false,
};

const WEBHOOK_CHANNEL_LABELS: Record<WebhookChannel, string> = {
  generic: "通用 Webhook (JSON)",
  telegram: "Telegram Bot",
  bark: "Bark (iOS)",
  feishu: "飞书机器人",
  wecom: "企业微信",
  discord: "Discord",
  ntfy: "ntfy",
};

const SEVERITY_LABELS: Record<AlertEvent["severity"], string> = {
  info: "提示",
  warn: "警告",
  critical: "严重",
};

const DIGEST_PRESETS = [
  { key: "this-week", label: "本周", period: "week" as const, offset: 0 },
  { key: "last-week", label: "上周", period: "week" as const, offset: -1 },
  { key: "this-month", label: "本月", period: "month" as const, offset: 0 },
  { key: "last-month", label: "上月", period: "month" as const, offset: -1 },
];

type ScheduleDraft = Pick<InstancePrefs, "digestSchedule" | "digestWebhookUrl" | "digestWebhookToken"> & {
  digestWebhookChannel: WebhookChannel | "";
};

const EMPTY_TARGET: ScheduleDraft = {
  digestSchedule: "off",
  digestWebhookChannel: "",
  digestWebhookUrl: "",
  digestWebhookToken: "",
};

function scheduleFrom(prefs: InstancePrefs): ScheduleDraft {
  const { digestSchedule, digestWebhookChannel, digestWebhookUrl, digestWebhookToken } = prefs;
  return { digestSchedule, digestWebhookChannel, digestWebhookUrl, digestWebhookToken };
}

function maskedDestination(draft: ScheduleDraft) {
  const url = draft.digestWebhookUrl.trim();
  if (!/^https?:\/\//i.test(url) || url.length > 2048 || /[\r\n\0]/.test(url)) return "";
  try {
    const parsed = new URL(url);
    // Userinfo, bot keys, paths and query parameters can all contain credentials.
    const host = `${parsed.origin}/…`;
    if (draft.digestWebhookChannel !== "telegram") return host;
    const chat = parsed.searchParams.get("chat_id")?.trim() || draft.digestWebhookToken.trim();
    return chat ? `${host} · Chat ID •••${/\d{6,}$/.test(chat) ? chat.slice(-3) : ""}` : host;
  } catch {
    return "";
  }
}

function reportDates(report: DigestReport, tzOffset: number) {
  const day = (minute: number) => new Date((minute - tzOffset) * 60000).toISOString().slice(0, 10);
  return `${day(report.start)} 至 ${day(report.end - 1)}`;
}

type DeliverySummary = { scope: string; period: string; channel: string; destination: string };

function deliveryDetails(summary: DeliverySummary) {
  return (
    <dl className="digest-delivery">
      <div><dt>报告范围</dt><dd>{summary.scope}</dd></div>
      <div><dt>报告周期</dt><dd>{summary.period}</dd></div>
      <div><dt>推送渠道</dt><dd>{summary.channel}</dd></div>
      <div><dt>接收目标</dt><dd>{summary.destination}</dd></div>
    </dl>
  );
}

type PendingPush = {
  summary: DeliverySummary;
  request: Pick<DigestReport, "instance" | "period" | "offset"> & {
    expectedStart: number;
    tzOffset: number;
    webhookChannel: WebhookChannel;
    webhookUrl: string;
    webhookToken: string;
  };
};

type RuleDraft = {
  id?: string;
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
};

function emptyRuleDraft(instance: string): RuleDraft {
  return {
    name: "",
    instance: instance === "all" ? "" : instance,
    type: "spike_user",
    enabled: true,
    thresholdMB: 1024,
    windowMinutes: 60,
    cooldownMinutes: 60,
    webhookChannel: "generic",
    webhookUrl: "",
    webhookToken: "",
  };
}

function deltaLabel(current: number, previous: number) {
  if (previous <= 0) return current > 0 ? "较上期新增" : "持平";
  const pct = ((current - previous) / previous) * 100;
  const sign = pct > 0 ? "+" : "";
  return `${sign}${pct.toFixed(1)}%`;
}

type AlertsDigestProps = {
  data: DashboardReport;
  query: Query;
  onUnreadChange?: () => void;
};

export function AlertsDigestView(props: AlertsDigestProps) {
  const instance = props.query.instance || props.data.instance;
  return <InstanceAlertsDigest key={instance} {...props} instance={instance} />;
}

function InstanceAlertsDigest({ data, query, instance, onUnreadChange }: AlertsDigestProps & { instance: string }) {
  const dateLabel = useDateLabel();
  const isAll = instance === "all";

  const [tab, setTab] = useState<"alerts" | "digest">("alerts");
  const [tzOffset, setTzOffset] = useState(query.tzOffset);

  // Alerts state
  const [rules, setRules] = useState<AlertRule[]>([]);
  const [events, setEvents] = useState<AlertEvent[]>([]);
  const [unread, setUnread] = useState(data.unreadAlerts ?? 0);
  const [alertsLoading, setAlertsLoading] = useState(true);
  const [alertsError, setAlertsError] = useState("");
  const [alertsFeedback, setAlertsFeedback] = useState<{ kind: "ok" | "err"; text: string } | null>(null);
  const [unreadOnly, setUnreadOnly] = useState(false);
  const [acking, setAcking] = useState<string | null>(null);
  const [ackError, setAckError] = useState<{ id: string; text: string } | null>(null);

  // Rule editor state
  const [editing, setEditing] = useState(false);
  const [draft, setDraft] = useState<RuleDraft>(() => emptyRuleDraft(instance));
  const [savingRule, setSavingRule] = useState(false);
  const [testingWebhook, setTestingWebhook] = useState(false);
  const [deleteConfirmId, setDeleteConfirmId] = useState<string | null>(null);

  // Digest state
  const [presetKey, setPresetKey] = useState(DIGEST_PRESETS[0].key);
  const [reportResult, setReportResult] = useState<{ url: string; report?: DigestReport; error?: string } | null>(null);
  const [reportRetry, setReportRetry] = useState(0);
  const [copiedReport, setCopiedReport] = useState<DigestReport | null>(null);
  const [pendingPush, setPendingPush] = useState<PendingPush | null>(null);
  const [pushingDigest, setPushingDigest] = useState(false);
  const pushInFlight = useRef(false);
  const [digestFeedback, setDigestFeedback] = useState<{ kind: "ok" | "err"; text: string } | null>(null);

  // Auto-push schedule prefs state
  const [showSchedule, setShowSchedule] = useState(isAll);
  const [prefs, setPrefs] = useState<InstancePrefs | null>(null);
  const [prefsError, setPrefsError] = useState("");
  const [edits, setEdits] = useState<ScheduleDraft | null>(null);
  const [savingPrefs, setSavingPrefs] = useState(false);
  const saved = prefs ? scheduleFrom(prefs) : EMPTY_TARGET;
  const scheduleDraft = edits ?? saved;
  const dirty = edits !== null && (Object.keys(saved) as (keyof ScheduleDraft)[]).some(key => saved[key] !== edits[key]);
  const targetReady = isAll || !!prefs;

  const activePreset = DIGEST_PRESETS.find(item => item.key === presetKey) ?? DIGEST_PRESETS[0];
  const digestUrl = `/api/digest?${new URLSearchParams({
    instance, period: activePreset.period, offset: String(activePreset.offset), tzOffset: String(tzOffset),
  })}`;
  const current = reportResult?.url === digestUrl ? reportResult : null;
  const digest = current?.report;
  const digestError = current?.error;
  const copiedMd = !!digest && copiedReport === digest;

  useEffect(() => {
    setTzOffset(new Date().getTimezoneOffset());
  }, []);

  const loadAlerts = useCallback(async () => {
    setAlertsLoading(true);
    setAlertsError("");
    try {
      const res = await fetch(`/api/alerts?instance=${encodeURIComponent(instance)}`);
      if (!res.ok) {
        const body = await res.json().catch(() => null);
        throw new Error(body?.error || "无法加载告警规则与事件。");
      }
      const payload = (await res.json()) as { rules: AlertRule[]; events: AlertEvent[]; unread: number };
      setRules(payload.rules ?? []);
      setEvents(payload.events ?? []);
      setUnread(payload.unread ?? 0);
    } catch (err) {
      setAlertsError(err instanceof Error && err.message ? err.message : "加载告警失败。");
    } finally {
      setAlertsLoading(false);
    }
  }, [instance]);

  useEffect(() => {
    void loadAlerts();
  }, [loadAlerts]);

  useEffect(() => {
    setReportResult(null);
    if (tab !== "digest") return;
    const controller = new AbortController();
    const { signal } = controller;
    async function load() {
      try {
        const res = await fetch(digestUrl, { signal });
        const body = await res.json().catch(() => null);
        if (!res.ok) throw new Error(body?.error || "无法生成周期报告。");
        if (
          body?.instance !== instance || body.period !== activePreset.period || body.offset !== activePreset.offset ||
          !Number.isInteger(body.start) || !Number.isInteger(body.end) || body.start >= body.end
        ) {
          throw new Error("报告与当前选择不符，请重新加载。");
        }
        if (!signal.aborted) setReportResult({ url: digestUrl, report: body });
      } catch (err) {
        if (!signal.aborted) {
          setReportResult({ url: digestUrl, error: err instanceof Error ? err.message : "周期报告加载失败。" });
        }
      }
    }
    void load();
    return () => controller.abort();
  }, [tab, digestUrl, instance, activePreset, reportRetry]);

  // Preferences belong to one instance, independent of the displayed period and tab.
  useEffect(() => {
    if (isAll || tab !== "digest" || prefs || prefsError) return;
    const controller = new AbortController();
    const { signal } = controller;
    async function load() {
      try {
        const res = await fetch(`/api/aliases?instance=${encodeURIComponent(instance)}`, { signal });
        const body = await res.json().catch(() => null);
        if (!res.ok || body?.prefs?.instance !== instance) {
          throw new Error(body?.error || "无法读取当前实例的推送配置。");
        }
        if (!signal.aborted) setPrefs(body.prefs);
      } catch (err) {
        if (!signal.aborted) setPrefsError(err instanceof Error ? err.message : "加载推送配置失败。");
      }
    }
    void load();
    return () => controller.abort();
  }, [tab, instance, isAll, prefs, prefsError]);

  useEffect(() => {
    if (!copiedReport) return;
    const timer = window.setTimeout(() => setCopiedReport(null), 2000);
    return () => window.clearTimeout(timer);
  }, [copiedReport]);

  async function saveRule(event: React.FormEvent) {
    event.preventDefault();
    setSavingRule(true);
    setAlertsFeedback(null);
    try {
      const res = await fetch("/api/alerts", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          action: "upsert_rule",
          rule: {
            ...draft,
            thresholdMB: RULE_TYPE_NEEDS_THRESHOLD[draft.type] ? Number(draft.thresholdMB) : 0,
            windowMinutes: Math.max(1, Math.trunc(Number(draft.windowMinutes) || 60)),
            cooldownMinutes: Math.max(1, Math.trunc(Number(draft.cooldownMinutes) || 30)),
          },
        }),
      });
      const body = await res.json().catch(() => null);
      if (!res.ok) throw new Error(body?.error || "保存告警规则失败。");
      setEditing(false);
      setAlertsFeedback({ kind: "ok", text: "告警规则已保存。" });
      await loadAlerts();
    } catch (err) {
      setAlertsFeedback({
        kind: "err",
        text: err instanceof Error && err.message ? err.message : "保存失败，请检查表单内容。",
      });
    } finally {
      setSavingRule(false);
    }
  }

  async function toggleRuleEnabled(rule: AlertRule) {
    setAlertsFeedback(null);
    try {
      const res = await fetch("/api/alerts", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          action: "upsert_rule",
          rule: { ...rule, enabled: !rule.enabled },
        }),
      });
      const body = await res.json().catch(() => null);
      if (!res.ok) throw new Error(body?.error || "更新规则状态失败。");
      setRules(prev => prev.map(item => (item.id === rule.id ? { ...item, enabled: !item.enabled } : item)));
    } catch (err) {
      setAlertsFeedback({
        kind: "err",
        text: err instanceof Error && err.message ? err.message : "切换状态失败。",
      });
    }
  }

  async function deleteRule(id: string) {
    setAlertsFeedback(null);
    try {
      const res = await fetch(`/api/alerts?id=${encodeURIComponent(id)}`, { method: "DELETE" });
      const body = await res.json().catch(() => null);
      if (!res.ok) throw new Error(body?.error || "删除规则失败。");
      setDeleteConfirmId(null);
      setRules(prev => prev.filter(item => item.id !== id));
      setAlertsFeedback({ kind: "ok", text: "告警规则已删除。" });
    } catch (err) {
      setAlertsFeedback({
        kind: "err",
        text: err instanceof Error && err.message ? err.message : "删除失败。",
      });
    }
  }

  async function testWebhook() {
    if (!draft.webhookUrl.trim()) {
      setAlertsFeedback({ kind: "err", text: "请先填写 Webhook 地址后再测试通知。" });
      return;
    }
    setTestingWebhook(true);
    setAlertsFeedback(null);
    try {
      const res = await fetch("/api/alerts", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          action: "test_webhook",
          webhookChannel: draft.webhookChannel,
          webhookUrl: draft.webhookUrl.trim(),
          webhookToken: draft.webhookToken.trim(),
          instance: draft.instance || instance,
        }),
      });
      const body = await res.json().catch(() => null);
      if (!res.ok || body?.ok === false) {
        throw new Error(body?.error || "测试通知发送失败。");
      }
      setAlertsFeedback({ kind: "ok", text: "测试通知已发送成功，请检查目标渠道。" });
    } catch (err) {
      setAlertsFeedback({
        kind: "err",
        text: err instanceof Error && err.message ? err.message : "发送测试通知失败。",
      });
    } finally {
      setTestingWebhook(false);
    }
  }

  async function acknowledge(id = "") {
    if (acking !== null || alertsLoading) return;
    setAcking(id);
    setAckError(null);
    const failure = id ? "未能将此告警标为已读，请重试。" : "未能将全部告警标为已读，请重试。";
    try {
      const res = await fetch("/api/alerts", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(id ? { action: "ack", id, instance } : { action: "ack_all", instance }),
      });
      const body = await res.json().catch(() => null);
      if (!res.ok || !body?.ok || !Number.isInteger(body.unread) || body.unread < 0) {
        setAckError({ id, text: body?.error || failure });
        return;
      }
      setEvents(prev => prev.map(item => !id || item.id === id ? { ...item, acknowledged: true } : item));
      setUnread(body.unread);
      onUnreadChange?.();
    } catch {
      setAckError({ id, text: failure });
    } finally {
      setAcking(null);
    }
  }

  async function copyMarkdown() {
    if (!digest?.markdown) return;
    try {
      await navigator.clipboard.writeText(digest.markdown);
      setCopiedReport(digest);
    } catch {
      setDigestFeedback({ kind: "err", text: "无法复制报告，请检查浏览器的剪贴板权限。" });
    }
  }

  function editSchedule(patch: Partial<ScheduleDraft>) {
    const next = { ...scheduleDraft, ...patch };
    // A saved credential is specific to the original URL and channel.
    if (
      prefs && (patch.digestWebhookUrl !== undefined || patch.digestWebhookChannel !== undefined) &&
      next.digestWebhookToken === prefs.digestWebhookToken &&
      (next.digestWebhookUrl.trim() !== prefs.digestWebhookUrl || next.digestWebhookChannel !== prefs.digestWebhookChannel)
    ) {
      next.digestWebhookToken = "";
    }
    setEdits(next);
    setDigestFeedback(null);
  }

  const target = maskedDestination(scheduleDraft);
  const channel = scheduleDraft.digestWebhookChannel;
  const canPush = !!digest && targetReady && !!channel && !!target && !savingPrefs && !pushingDigest;
  const summary: DeliverySummary = {
    scope: isAll ? "全部实例汇总" : digest ? `${digest.instanceName}（${instance}）` : instance,
    period: digest ? `${activePreset.label} · ${reportDates(digest, tzOffset)}` : activePreset.label,
    channel: channel ? WEBHOOK_CHANNEL_LABELS[channel] : "未选择",
    destination: !targetReady
      ? prefsError ? "配置读取失败" : "正在读取配置…"
      : target || (scheduleDraft.digestWebhookUrl.trim() ? "地址无效" : "未填写地址"),
  };

  function reviewPush() {
    if (pendingPush || !canPush || !digest || !channel) return;
    setDigestFeedback(null);
    setPendingPush({
      summary,
      request: {
        instance: digest.instance,
        period: digest.period,
        offset: digest.offset,
        expectedStart: digest.start,
        tzOffset,
        webhookChannel: channel,
        webhookUrl: scheduleDraft.digestWebhookUrl.trim(),
        webhookToken: scheduleDraft.digestWebhookToken.trim(),
      },
    });
  }

  async function pushDigestNow() {
    if (!pendingPush || pushInFlight.current) return;
    pushInFlight.current = true;
    setPushingDigest(true);
    try {
      const res = await fetch("/api/digest", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(pendingPush.request),
      });
      const body = await res.json().catch(() => null);
      if (res.status === 409) setReportRetry(value => value + 1);
      if (!res.ok || !body?.ok) {
        setDigestFeedback({ kind: "err", text: body?.error || "报告推送失败，请检查接收方配置。" });
        return;
      }
      if (prefs && Number.isInteger(body.lastDigestAt)) {
        setPrefs({ ...prefs, lastDigestAt: body.lastDigestAt });
      }
      const { scope, period, destination } = pendingPush.summary;
      setDigestFeedback({ kind: "ok", text: `${scope} · ${period} 的报告已推送至 ${destination}。` });
    } catch {
      setDigestFeedback({ kind: "err", text: "无法确认发送结果，请先检查接收方，避免重复发送。" });
    } finally {
      pushInFlight.current = false;
      setPushingDigest(false);
      setPendingPush(null);
    }
  }

  async function saveDigestPrefs(event: React.FormEvent) {
    event.preventDefault();
    if (isAll || !prefs || !channel || savingPrefs || pendingPush || !dirty) return;
    if ((scheduleDraft.digestSchedule !== "off" || scheduleDraft.digestWebhookUrl.trim()) && !target) {
      setDigestFeedback({ kind: "err", text: "请填写有效的 HTTP 或 HTTPS Webhook 地址。" });
      return;
    }
    setSavingPrefs(true);
    setDigestFeedback(null);
    try {
      const res = await fetch("/api/aliases", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          action: "prefs",
          instance,
          prefs: {
            ...scheduleDraft,
            digestWebhookUrl: scheduleDraft.digestWebhookUrl.trim(),
            digestWebhookToken: scheduleDraft.digestWebhookToken.trim(),
          },
        }),
      });
      const body = await res.json().catch(() => null);
      if (!res.ok || !body?.ok || body.prefs?.instance !== instance) {
        setDigestFeedback({ kind: "err", text: body?.error || "保存推送配置失败，已保留修改。" });
        return;
      }
      setPrefs(body.prefs);
      setEdits(null);
      setDigestFeedback({ kind: "ok", text: `已保存实例「${instance}」的报告推送配置。` });
    } catch {
      setDigestFeedback({ kind: "err", text: "无法确认配置是否已保存，已保留修改。" });
    } finally {
      setSavingPrefs(false);
    }
  }

  const visibleEvents = unreadOnly ? events.filter(item => !item.acknowledged) : events;
  const digestTotal = digest ? digest.current.down + digest.current.up : 0;
  const digestPrevTotal = digest ? digest.previous.down + digest.previous.up : 0;
  const splitSum = digest ? digest.directBytes + digest.proxyBytes : 0;
  const proxyShare = splitSum > 0 && digest ? digest.proxyBytes / splitSum : 0;
  const directShare = splitSum > 0 && digest ? digest.directBytes / splitSum : 0;

  return (
    <div className="alerts-digest-view">
      <div className="subtabs" role="tablist" aria-label="告警与报告子视图">
        <button
          type="button"
          role="tab"
          aria-selected={tab === "alerts"}
          onClick={() => setTab("alerts")}
        >
          <Bell size={16} />
          <span>异常告警</span>
          {unread > 0 && <span className="tab-badge">{unread > 99 ? "99+" : unread}</span>}
        </button>
        <button
          type="button"
          role="tab"
          aria-selected={tab === "digest"}
          onClick={() => setTab("digest")}
        >
          <FileText size={16} />
          <span>周期报告</span>
        </button>
      </div>

      {tab === "alerts" ? (
        <div className="alerts-layout">
          {(alertsError || alertsFeedback) && (
            <div
              className={`notice ${!alertsError && alertsFeedback?.kind === "ok" ? "success" : ""}`}
              role={alertsError || alertsFeedback?.kind === "err" ? "alert" : "status"}
            >
              <CircleAlert size={18} />
              <span>{alertsError || alertsFeedback?.text}</span>
              {alertsError ? (
                <button type="button" onClick={() => void loadAlerts()}>重新加载</button>
              ) : (
                <button type="button" aria-label="关闭提示" onClick={() => setAlertsFeedback(null)}>
                  <X size={16} />
                </button>
              )}
            </div>
          )}

          <section className="panel alerts-rules-panel">
            <div className="panel-heading">
              <div>
                <h2>
                  <BellRing size={18} /> 告警规则
                  <span className="count-pill">{rules.length}</span>
                </h2>
                <p className="panel-sub">
                  支持流量突增、异常上传、新设备接入与控制器断线检测，并可推送至多种 Webhook 渠道。
                </p>
              </div>
              <Button
                className="primary"
                onPress={() => {
                  setDraft(emptyRuleDraft(instance));
                  setEditing(true);
                  setAlertsFeedback(null);
                }}
              >
                <Plus size={15} />
                <span>新建规则</span>
              </Button>
            </div>

            {editing && (
              <form className="rule-form" onSubmit={saveRule}>
                <div className="rule-form-head">
                  <strong>{draft.id ? "编辑告警规则" : "新建告警规则"}</strong>
                  <button
                    type="button"
                    className="icon-btn"
                    aria-label="取消编辑"
                    onClick={() => setEditing(false)}
                  >
                    <X size={16} />
                  </button>
                </div>

                <div className="form-grid">
                  <label className="form-field">
                    <span>规则名称</span>
                    <input
                      required
                      maxLength={120}
                      placeholder="例如：单用户小时流量突增"
                      value={draft.name}
                      onChange={event => setDraft({ ...draft, name: event.target.value })}
                    />
                  </label>

                  <label className="form-field">
                    <span>告警类型</span>
                    <select
                      value={draft.type}
                      onChange={event =>
                        setDraft({ ...draft, type: event.target.value as AlertRuleType })
                      }
                    >
                      {(Object.keys(RULE_TYPE_LABELS) as AlertRuleType[]).map(type => (
                        <option key={type} value={type}>
                          {RULE_TYPE_LABELS[type]}
                        </option>
                      ))}
                    </select>
                  </label>

                  <label className="form-field">
                    <span>生效实例</span>
                    <select
                      value={draft.instance}
                      onChange={event => setDraft({ ...draft, instance: event.target.value })}
                    >
                      <option value="">全部实例</option>
                      {data.instances.map(item => (
                        <option key={item.id} value={item.id}>
                          {item.name} ({item.id})
                        </option>
                      ))}
                    </select>
                  </label>

                  {RULE_TYPE_NEEDS_THRESHOLD[draft.type] && (
                    <label className="form-field">
                      <span>触发阈值 (MB)</span>
                      <input
                        type="number"
                        min={1}
                        step="any"
                        required
                        value={draft.thresholdMB}
                        onChange={event =>
                          setDraft({ ...draft, thresholdMB: Number(event.target.value) })
                        }
                      />
                    </label>
                  )}

                  <label className="form-field">
                    <span>
                      {draft.type === "collector_offline" ? "离线持续时间 (分钟)" : "统计窗口 (分钟)"}
                    </span>
                    <input
                      type="number"
                      min={1}
                      max={10080}
                      required
                      value={draft.windowMinutes}
                      onChange={event =>
                        setDraft({ ...draft, windowMinutes: Number(event.target.value) })
                      }
                    />
                  </label>

                  <label className="form-field">
                    <span>静默冷却 (分钟)</span>
                    <input
                      type="number"
                      min={1}
                      max={10080}
                      required
                      value={draft.cooldownMinutes}
                      onChange={event =>
                        setDraft({ ...draft, cooldownMinutes: Number(event.target.value) })
                      }
                    />
                  </label>

                  <label className="form-field">
                    <span>Webhook 渠道</span>
                    <select
                      value={draft.webhookChannel}
                      onChange={event =>
                        setDraft({ ...draft, webhookChannel: event.target.value as WebhookChannel })
                      }
                    >
                      {(Object.keys(WEBHOOK_CHANNEL_LABELS) as WebhookChannel[]).map(ch => (
                        <option key={ch} value={ch}>
                          {WEBHOOK_CHANNEL_LABELS[ch]}
                        </option>
                      ))}
                    </select>
                  </label>

                  <label className="form-field span-2">
                    <span>Webhook 地址（可选，留空则仅记录站内事件）</span>
                    <input
                      type="url"
                      placeholder="https://..."
                      value={draft.webhookUrl}
                      onChange={event => setDraft({ ...draft, webhookUrl: event.target.value })}
                    />
                  </label>

                  <label className="form-field">
                    <span>
                      {draft.webhookChannel === "telegram" ? "Chat ID（选填）" : "Token / 密钥（选填）"}
                    </span>
                    <input
                      type="password"
                      autoComplete="off"
                      placeholder={
                        draft.webhookChannel === "telegram"
                          ? "如 -1001234567890"
                          : "Bearer Token 或签名密钥"
                      }
                      value={draft.webhookToken}
                      onChange={event => setDraft({ ...draft, webhookToken: event.target.value })}
                    />
                  </label>
                </div>

                <div className="rule-form-actions">
                  <label className="checkbox-inline">
                    <input
                      type="checkbox"
                      checked={draft.enabled}
                      onChange={event => setDraft({ ...draft, enabled: event.target.checked })}
                    />
                    <span>立即启用规则</span>
                  </label>

                  <div className="btn-row">
                    <button
                      type="button"
                      className="action"
                      disabled={testingWebhook || !draft.webhookUrl.trim()}
                      onClick={() => void testWebhook()}
                    >
                      <Send size={14} />
                      <span>{testingWebhook ? "发送中…" : "发送测试通知"}</span>
                    </button>
                    <button
                      type="button"
                      className="action"
                      onClick={() => setEditing(false)}
                    >
                      取消
                    </button>
                    <Button type="submit" className="primary" isDisabled={savingRule}>
                      {savingRule ? "保存中…" : "保存规则"}
                    </Button>
                  </div>
                </div>
              </form>
            )}

            {alertsLoading ? (
              <p className="empty" role="status">正在加载告警规则…</p>
            ) : alertsError ? null : rules.length === 0 ? (
              <p className="empty">暂未配置告警规则，点击右上角「新建规则」开始监控异常流量。</p>
            ) : (
              <div className="alert-rule-list">
                {rules.map(rule => (
                  <div key={rule.id} className={`alert-rule-item ${rule.enabled ? "" : "disabled"}`}>
                    <div className="alert-rule-main">
                      <div className="alert-rule-title">
                        <strong>{rule.name}</strong>
                        <span className="pill">{RULE_TYPE_LABELS[rule.type] || rule.type}</span>
                        <span className="pill subtle">{rule.instance || "全部实例"}</span>
                      </div>
                      <div className="alert-rule-meta">
                        {RULE_TYPE_NEEDS_THRESHOLD[rule.type] && (
                          <span>阈值 {rule.thresholdMB.toLocaleString()} MB</span>
                        )}
                        <span>窗口 {rule.windowMinutes} 分钟</span>
                        <span>冷却 {rule.cooldownMinutes} 分钟</span>
                        <span>
                          {rule.webhookUrl
                            ? `${WEBHOOK_CHANNEL_LABELS[rule.webhookChannel]} 已配置`
                            : "仅站内告警"}
                        </span>
                      </div>
                    </div>

                    <div className="alert-rule-controls">
                      <button
                        type="button"
                        role="switch"
                        aria-checked={rule.enabled}
                        aria-label={`${rule.enabled ? "停用" : "启用"}规则 ${rule.name}`}
                        className={`switch-pill ${rule.enabled ? "on" : ""}`}
                        onClick={() => void toggleRuleEnabled(rule)}
                      >
                        <i />
                      </button>

                      <button
                        type="button"
                        className="icon-btn"
                        aria-label={`编辑规则 ${rule.name}`}
                        onClick={() => {
                          setDraft({
                            id: rule.id,
                            name: rule.name,
                            instance: rule.instance,
                            type: rule.type,
                            enabled: rule.enabled,
                            thresholdMB: rule.thresholdMB,
                            windowMinutes: rule.windowMinutes,
                            cooldownMinutes: rule.cooldownMinutes,
                            webhookChannel: rule.webhookChannel,
                            webhookUrl: rule.webhookUrl,
                            webhookToken: rule.webhookToken,
                          });
                          setEditing(true);
                        }}
                      >
                        <Pencil size={15} />
                      </button>

                      {deleteConfirmId === rule.id ? (
                        <div className="kill-confirm">
                          <button
                            type="button"
                            className="kill-btn danger"
                            onClick={() => void deleteRule(rule.id)}
                          >
                            确认删除
                          </button>
                          <button
                            type="button"
                            className="kill-cancel"
                            aria-label="取消删除"
                            onClick={() => setDeleteConfirmId(null)}
                          >
                            <X size={13} />
                          </button>
                        </div>
                      ) : (
                        <button
                          type="button"
                          className="icon-btn danger"
                          aria-label={`删除规则 ${rule.name}`}
                          onClick={() => setDeleteConfirmId(rule.id)}
                        >
                          <Trash2 size={15} />
                        </button>
                      )}
                    </div>
                  </div>
                ))}
              </div>
            )}
          </section>

          <section className="panel alerts-events-panel">
            <div className="panel-heading">
              <div>
                <h2>
                  告警事件时间线
                  {unread > 0 && <span className="count-pill warn">{unread} 未读</span>}
                </h2>
              </div>
              <div className="btn-row">
                <div className="segments">
                  <button
                    type="button"
                    aria-pressed={!unreadOnly}
                    onClick={() => setUnreadOnly(false)}
                  >
                    全部
                  </button>
                  <button
                    type="button"
                    aria-pressed={unreadOnly}
                    onClick={() => setUnreadOnly(true)}
                  >
                    未读
                  </button>
                </div>
                <button
                  type="button"
                  className="action"
                  disabled={unread === 0 || alertsLoading || !!alertsError || acking !== null}
                  onClick={() => void acknowledge()}
                >
                  <CheckCheck size={15} />
                  <span>{acking === "" ? "正在标记…" : "全部标为已读"}</span>
                </button>
              </div>
            </div>

            {ackError?.id === "" && <div className="notice" role="alert">{ackError.text}</div>}
            {alertsLoading ? (
              <p className="empty" role="status">正在加载告警事件…</p>
            ) : alertsError ? null : visibleEvents.length === 0 ? (
              <p className="empty">{unreadOnly ? "当前没有未读告警事件。" : "暂无告警触发记录。"}</p>
            ) : (
              <div className="alert-event-list">
                {visibleEvents.map(event => (
                  <article
                    key={event.id}
                    className={`alert-event-item ${event.acknowledged ? "acked" : "unread"}`}
                  >
                    <div className="alert-event-head">
                      <span className={`severity-badge ${event.severity}`}>
                        {SEVERITY_LABELS[event.severity] || event.severity}
                      </span>
                      <strong>{event.title}</strong>
                      <span className="pill subtle">{event.ruleName}</span>
                      {event.instance && <span className="pill subtle">{event.instance}</span>}
                      {!event.acknowledged && (
                        <button
                          type="button"
                          className="ack-btn"
                          disabled={acking !== null}
                          onClick={() => void acknowledge(event.id)}
                        >
                          <Check size={13} />
                          <span>{acking === event.id ? "正在标记…" : "标为已读"}</span>
                        </button>
                      )}
                    </div>
                    {ackError?.id === event.id && <div className="notice" role="alert">{ackError.text}</div>}
                    {event.detail && <p className="alert-event-detail">{event.detail}</p>}
                    <div className="alert-event-foot">
                      <span>{dateLabel(event.createdAt, "seconds")}</span>
                      <span
                        className={`notify-status ${
                          event.notifyError ? "err" : event.notified ? "ok" : ""
                        }`}
                      >
                        {event.notifyError
                          ? `推送失败：${event.notifyError}`
                          : event.notified
                            ? "Webhook 已推送"
                            : "仅站内记录"}
                      </span>
                    </div>
                  </article>
                ))}
              </div>
            )}
          </section>
        </div>
      ) : (
        <div className="digest-layout">
          <div className="digest-bar panel">
            <div className="segments digest-periods">
              {DIGEST_PRESETS.map(preset => (
                <button
                  key={preset.key}
                  type="button"
                  aria-pressed={preset.key === activePreset.key}
                  disabled={!!pendingPush}
                  onClick={() => {
                    setPresetKey(preset.key);
                    setDigestFeedback(null);
                  }}
                >
                  {preset.label}
                </button>
              ))}
            </div>

            <div className="digest-actions">
              <button
                type="button"
                className="action"
                disabled={!digest?.markdown}
                onClick={() => void copyMarkdown()}
              >
                {copiedMd ? <Check size={15} /> : <Copy size={15} />}
                <span>{copiedMd ? "已复制 Markdown" : "复制 Markdown"}</span>
              </button>

              <button
                type="button"
                className="action"
                disabled={!canPush}
                onClick={reviewPush}
              >
                <Send size={15} />
                <span>{pushingDigest ? "推送中…" : "推送至 Webhook"}</span>
              </button>

              <button
                type="button"
                className="action"
                aria-expanded={showSchedule}
                onClick={() => setShowSchedule(value => !value)}
              >
                <Settings2 size={15} />
                <span>{isAll ? "汇总接收方" : dirty ? "自动推送配置 · 未保存" : "自动推送配置"}</span>
                {showSchedule ? <ChevronUp size={14} /> : <ChevronDown size={14} />}
              </button>
            </div>
            {deliveryDetails(summary)}
          </div>

          {pendingPush && (
            <ConfirmDialog
              title="确认推送流量报告？"
              confirmLabel="确认推送"
              onCancel={() => setPendingPush(null)}
              onConfirm={() => void pushDigestNow()}
              busy={pushingDigest}
            >
              {deliveryDetails(pendingPush.summary)}
              <p>接收方将收到包含用户、网站、节点和规则排行的报告。发送后无法撤回。</p>
              {pendingPush.request.offset === 0 && <p>当前周期的统计会更新至发送时。</p>}
              {isAll ? (
                <p>本次使用临时接收方，不会更改任何实例的推送配置。</p>
              ) : dirty && (
                <p>本次使用表单中的接收方，未保存的修改不会写入自动推送配置。</p>
              )}
            </ConfirmDialog>
          )}

          {prefsError && (
            <div className="notice" role="alert">
              <CircleAlert size={18} />
              <span>{prefsError}</span>
              <button type="button" onClick={() => setPrefsError("")}>重试读取配置</button>
            </div>
          )}

          {digestFeedback && (
            <div
              className={`notice ${digestFeedback.kind === "ok" ? "success" : ""}`}
              role={digestFeedback.kind === "ok" ? "status" : "alert"}
            >
              {digestFeedback.kind === "ok" ? <Check size={18} /> : <CircleAlert size={18} />}
              <span>{digestFeedback.text}</span>
              <button type="button" aria-label="关闭提示" onClick={() => setDigestFeedback(null)}>
                <X size={16} />
              </button>
            </div>
          )}

          {showSchedule && !targetReady && !prefsError && (
            <p className="empty" role="status">正在读取推送配置…</p>
          )}
          {showSchedule && targetReady && (
            <form className="panel schedule-panel" onSubmit={saveDigestPrefs}>
              <div>
                <h2>{isAll ? "全部实例汇总 · 临时接收方" : `定期推送配置 · ${instance}`}</h2>
                <p className="panel-sub">
                  {isAll
                    ? "请选择渠道并填写汇总报告的接收地址。这里不会读取或保存单个实例的配置。"
                    : "每周或每月初自动推送上一周期的报告。手动推送使用表单中的接收方。"}
                  {prefs?.lastDigestAt ? ` 上次推送时间为 ${dateLabel(prefs.lastDigestAt, "seconds")}。` : ""}
                </p>
              </div>

              <fieldset className="form-grid" disabled={savingPrefs || !!pendingPush}>
                {!isAll && (
                  <label className="form-field">
                    <span>自动推送频率</span>
                    <select
                      value={scheduleDraft.digestSchedule}
                      onChange={event => editSchedule({ digestSchedule: event.target.value as InstancePrefs["digestSchedule"] })}
                    >
                      <option value="off">关闭自动推送</option>
                      <option value="weekly">每周汇总（周一发送上周）</option>
                      <option value="monthly">每月汇总（月初发送上月）</option>
                    </select>
                  </label>
                )}

                <label className="form-field">
                  <span>推送渠道</span>
                  <select
                    required
                    value={channel}
                    onChange={event => editSchedule({ digestWebhookChannel: event.target.value as WebhookChannel })}
                  >
                    {isAll && <option value="" disabled>请选择汇总推送渠道</option>}
                    {(Object.keys(WEBHOOK_CHANNEL_LABELS) as WebhookChannel[]).map(ch => (
                      <option key={ch} value={ch}>{WEBHOOK_CHANNEL_LABELS[ch]}</option>
                    ))}
                  </select>
                </label>

                <label className="form-field span-2">
                  <span>Webhook 地址</span>
                  <input
                    type={pendingPush ? "password" : "url"}
                    required={isAll || scheduleDraft.digestSchedule !== "off"}
                    placeholder="https://..."
                    autoComplete="off"
                    spellCheck={false}
                    maxLength={2048}
                    value={scheduleDraft.digestWebhookUrl}
                    onChange={event => editSchedule({ digestWebhookUrl: event.target.value })}
                  />
                  {scheduleDraft.digestWebhookUrl.trim() && !target && (
                    <span role="alert">请输入有效的 HTTP 或 HTTPS 地址。</span>
                  )}
                </label>

                <label className="form-field">
                  <span>{channel === "telegram" ? "Chat ID（选填）" : "Token（选填）"}</span>
                  <input
                    type="password"
                    autoComplete="off"
                    maxLength={1024}
                    value={scheduleDraft.digestWebhookToken}
                    onChange={event => editSchedule({ digestWebhookToken: event.target.value })}
                  />
                  {prefs?.digestWebhookToken && !scheduleDraft.digestWebhookToken &&
                    (channel !== prefs.digestWebhookChannel || scheduleDraft.digestWebhookUrl.trim() !== prefs.digestWebhookUrl) && (
                      <span>接收方已更改，如需凭据请重新填写。</span>
                    )}
                </label>
              </fieldset>

              <div className="rule-form-actions">
                <span className="panel-sub">
                  {isAll ? "汇总报告仅支持手动推送。" : dirty ? "有未保存的修改。" : "自动推送仅对当前实例生效。"}
                </span>
                <div className="btn-row">
                  {dirty && (
                    <button
                      type="button"
                      className="action"
                      disabled={savingPrefs || !!pendingPush}
                      onClick={() => {
                        setEdits(null);
                        setDigestFeedback(null);
                      }}
                    >
                      {isAll ? "清空接收方" : "放弃修改"}
                    </button>
                  )}
                  {!isAll && (
                    <Button type="submit" className="primary" isDisabled={!dirty || savingPrefs || !!pendingPush}>
                      {savingPrefs ? "保存中…" : "保存推送配置"}
                    </Button>
                  )}
                </div>
              </div>
            </form>
          )}

          {digestError ? (
            <div className="notice" role="alert">
              <CircleAlert size={18} />
              <span>{digestError}</span>
              <button type="button" onClick={() => setReportRetry(value => value + 1)}>重试加载报告</button>
            </div>
          ) : !digest ? (
            <p className="empty" role="status">正在生成周期流量报告…</p>
          ) : (
            <section className="panel digest-card">
              <div className="digest-card-head">
                <div>
                  <h2>
                    {digest.instanceName} · {activePreset.label}流量报告
                  </h2>
                  <p className="panel-sub">
                    统计区间为 {reportDates(digest, tzOffset)}
                  </p>
                </div>
                <span className="pill">{digest.period === "week" ? "周报" : "月报"}</span>
              </div>

              <div className="digest-kpis">
                <div className="digest-kpi">
                  <span>周期总流量</span>
                  <strong>{bytes(digestTotal)}</strong>
                  <small>{deltaLabel(digestTotal, digestPrevTotal)}</small>
                </div>
                <div className="digest-kpi">
                  <span>下载流量</span>
                  <strong>{bytes(digest.current.down)}</strong>
                  <small>{deltaLabel(digest.current.down, digest.previous.down)}</small>
                </div>
                <div className="digest-kpi">
                  <span>上传流量</span>
                  <strong>{bytes(digest.current.up)}</strong>
                  <small>{deltaLabel(digest.current.up, digest.previous.up)}</small>
                </div>
                <div className="digest-kpi">
                  <span>活跃规模</span>
                  <strong>{digest.current.users} 用户</strong>
                  <small>{digest.current.sites} 网站 · {digest.current.hits.toLocaleString()} 连接</small>
                </div>
              </div>

              <div className="digest-split-section">
                <div className="split-header">
                  <span>直连 vs 代理流量占比</span>
                  <span>
                    代理 {bytes(digest.proxyBytes)} ({percent(proxyShare)}) · 直连{" "}
                    {bytes(digest.directBytes)} ({percent(directShare)})
                  </span>
                </div>
                <div className="split-bar" aria-label="直连与代理占比">
                  <i className="split-proxy" style={{ width: `${Math.round(proxyShare * 100)}%` }} />
                  <i className="split-direct" style={{ width: `${Math.round(directShare * 100)}%` }} />
                </div>
              </div>

              <div className="digest-highlights">
                <div className="highlight-box">
                  <span>高峰日</span>
                  <strong>{digest.peakDay ? digest.peakDay.date : "—"}</strong>
                  <small>{digest.peakDay ? bytes(digest.peakDay.bytes) : "暂无记录"}</small>
                </div>
                <div className="highlight-box">
                  <span>高峰时段</span>
                  <strong>
                    {digest.peakHour ? `${String(digest.peakHour.hour).padStart(2, "0")}:00` : "—"}
                  </strong>
                  <small>{digest.peakHour ? bytes(digest.peakHour.bytes) : "暂无记录"}</small>
                </div>
                <div className="highlight-box">
                  <span>新增设备</span>
                  <strong>{digest.newDevices.length} 台</strong>
                  <small title={digest.newDevices.join(", ")}>
                    {digest.newDevices.length > 0
                      ? digest.newDevices.slice(0, 3).join("、") +
                        (digest.newDevices.length > 3 ? " 等" : "")
                      : "无新设备接入"}
                  </small>
                </div>
                <div className="highlight-box">
                  <span>触发告警</span>
                  <strong>{digest.alertCount} 次</strong>
                  <small>{digest.alertCount > 0 ? "建议在异常告警页复核" : "周期内运行平稳"}</small>
                </div>
              </div>

              <div className="digest-top-grid">
                <div className="digest-top-card">
                  <h3>Top 5 用户</h3>
                  {digest.topUsers.length === 0 ? (
                    <p className="digest-empty">暂无数据</p>
                  ) : (
                    <ol>
                      {digest.topUsers.slice(0, 5).map((row, idx) => (
                        <li key={`${row.user}-${idx}`}>
                          <span className="rank-num">{idx + 1}</span>
                          <span className="digest-name" title={row.user}>
                            {row.aliasName || row.user}
                          </span>
                          <b>{bytes(row.down + row.up)}</b>
                        </li>
                      ))}
                    </ol>
                  )}
                </div>

                <div className="digest-top-card">
                  <h3>Top 5 网站</h3>
                  {digest.topSites.length === 0 ? (
                    <p className="digest-empty">暂无数据</p>
                  ) : (
                    <ol>
                      {digest.topSites.slice(0, 5).map((row, idx) => (
                        <li key={`${row.host}-${idx}`}>
                          <span className="rank-num">{idx + 1}</span>
                          <span className="digest-name" title={row.host}>
                            {row.host}
                          </span>
                          <b>{bytes(row.down + row.up)}</b>
                        </li>
                      ))}
                    </ol>
                  )}
                </div>

                <div className="digest-top-card">
                  <h3>Top 5 出站节点</h3>
                  {digest.topNodes.length === 0 ? (
                    <p className="digest-empty">暂无数据</p>
                  ) : (
                    <ol>
                      {digest.topNodes.slice(0, 5).map((row, idx) => (
                        <li key={`${row.node}-${idx}`}>
                          <span className="rank-num">{idx + 1}</span>
                          <span className="digest-name" title={row.node}>
                            {row.node}
                          </span>
                          <b>{bytes(row.down + row.up)}</b>
                        </li>
                      ))}
                    </ol>
                  )}
                </div>

                <div className="digest-top-card">
                  <h3>Top 5 命中规则</h3>
                  {digest.topRules.length === 0 ? (
                    <p className="digest-empty">暂无数据</p>
                  ) : (
                    <ol>
                      {digest.topRules.slice(0, 5).map((row, idx) => {
                        const label = row.payload ? `${row.rule}:${row.payload}` : row.rule;
                        return (
                          <li key={`${label}-${idx}`}>
                            <span className="rank-num">{idx + 1}</span>
                            <span className="digest-name" title={label}>
                              {label}
                            </span>
                            <b>{bytes(row.down + row.up)}</b>
                          </li>
                        );
                      })}
                    </ol>
                  )}
                </div>
              </div>
            </section>
          )}
        </div>
      )}
    </div>
  );
}
