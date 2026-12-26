"use client";

import { Button } from "@heroui/react";
import {
  Activity,
  Archive,
  Calendar,
  Check,
  CircleAlert,
  Copy,
  Database,
  Download,
  HardDrive,
  Layers,
  Radio,
  ShieldCheck,
  Tag,
  X,
} from "lucide-react";
import { useCallback, useEffect, useState } from "react";
import type { DashboardReport, StorageStats } from "@/lib/model";
import { ConfirmDialog } from "./confirm-dialog";
import { bytes, percent } from "./format";
import { useDateLabel } from "./use-date-label";

export const modes = { demo: "演示模式", connecting: "连接中", live: "采集中", offline: "连接异常" };

const TRANSPORT_LABELS: Record<string, string> = {
  ws: "WebSocket",
  http: "HTTP 轮询",
  auto: "自动 (WS 优先)",
};

export function Settings({
  data,
  switchInstance,
  onOpenAliases,
}: {
  data: DashboardReport;
  switchInstance: (id: string) => void;
  onOpenAliases?: () => void;
}) {
  const dateLabel = useDateLabel();
  const { status, instance, instances } = data;
  const demo = status.mode === "demo";
  const isAll = instance === "all";

  const [storageItems, setStorageItems] = useState<StorageStats[]>([]);
  const [storageLoading, setStorageLoading] = useState(true);
  const [storageError, setStorageError] = useState("");
  const [opBusy, setOpBusy] = useState<string | null>(null);
  const [rollupTarget, setRollupTarget] = useState<StorageStats | null>(null);
  const [opFeedback, setOpFeedback] = useState<{ kind: "ok" | "err"; text: string } | null>(null);

  const [billingDay, setBillingDay] = useState<number>(data.billingDay ?? status.billingDay ?? 1);
  const [savingBilling, setSavingBilling] = useState(false);
  const [billingSaved, setBillingSaved] = useState(false);

  const [origin, setOrigin] = useState("");
  const [copiedUrl, setCopiedUrl] = useState(false);
  const [copiedYaml, setCopiedYaml] = useState(false);

  useEffect(() => {
    setOrigin(window.location.origin);
  }, []);

  useEffect(() => {
    setBillingDay(data.billingDay ?? status.billingDay ?? 1);
    setBillingSaved(false);
  }, [instance, data.billingDay, status.billingDay]);

  const loadStorage = useCallback(async () => {
    setStorageLoading(true);
    setStorageError("");
    try {
      const res = await fetch(`/api/storage?instance=${encodeURIComponent(instance)}`);
      if (!res.ok) {
        const body = await res.json().catch(() => null);
        throw new Error(body?.error || "无法读取存储统计信息。");
      }
      const payload = (await res.json()) as { items?: StorageStats[] };
      const items = payload.items ?? [];
      setStorageItems(items);
      if (!isAll && items[0]?.billingDay) {
        setBillingDay(items[0].billingDay);
      }
    } catch (err) {
      setStorageError(err instanceof Error && err.message ? err.message : "加载存储统计失败。");
    } finally {
      setStorageLoading(false);
    }
  }, [instance, isAll]);

  useEffect(() => {
    void loadStorage();
  }, [loadStorage]);

  async function saveBillingDay(event: React.FormEvent) {
    event.preventDefault();
    if (isAll) return;
    const clamped = Math.min(31, Math.max(1, Math.trunc(Number(billingDay) || 1)));
    setBillingDay(clamped);
    setSavingBilling(true);
    setOpFeedback(null);
    try {
      const res = await fetch("/api/aliases", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          action: "prefs",
          instance,
          prefs: { billingDay: clamped },
        }),
      });
      const body = await res.json().catch(() => null);
      if (!res.ok) throw new Error(body?.error || "保存账单重置日失败。");
      setBillingSaved(true);
      window.setTimeout(() => setBillingSaved(false), 2500);
    } catch (err) {
      setOpFeedback({
        kind: "err",
        text: err instanceof Error && err.message ? err.message : "保存账单重置日失败。",
      });
    } finally {
      setSavingBilling(false);
    }
  }

  async function runMaintenance(action: "vacuum" | "rollup", item: StorageStats) {
    if (opBusy) return;
    const targetInstance = item.instance;
    const key = `${action}:${targetInstance}`;
    setOpBusy(key);
    setOpFeedback(null);
    try {
      const res = await fetch("/api/storage", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          action, instance: targetInstance, plan: action === "rollup" ? item.manualRollup : undefined,
        }),
      });
      const body = await res.json().catch(() => null);
      if (!res.ok || !body?.ok) {
        throw new Error(body?.error || `${action === "vacuum" ? "VACUUM 压缩" : "降采样"}失败。`);
      }
      setOpFeedback({
        kind: "ok",
        text:
          action === "vacuum"
            ? `实例「${targetInstance}」数据库压缩整理 (VACUUM) 已完成。`
            : `实例「${targetInstance}」历史数据降采样已完成。`,
      });
      await loadStorage();
    } catch (err) {
      setOpFeedback({
        kind: "err",
        text: err instanceof Error && err.message ? err.message : "运维操作执行失败。",
      });
    } finally {
      setOpBusy(null);
      setRollupTarget(null);
    }
  }

  const metricsUrl = origin ? `${origin}/api/metrics` : "/api/metrics";
  const scrapeTarget = origin ? origin.replace(/^https?:\/\//, "") : "127.0.0.1:3000";
  const scrapeScheme = origin.startsWith("https://") ? "https" : "http";
  const prometheusSnippet = `scrape_configs:
  - job_name: 'mihomo-collector'
    metrics_path: '/api/metrics'
    scheme: '${scrapeScheme}'
    scrape_interval: 30s
    static_configs:
      - targets: ['${scrapeTarget}']`;

  async function copyText(text: string, which: "url" | "yaml") {
    try {
      await navigator.clipboard.writeText(text);
      if (which === "url") {
        setCopiedUrl(true);
        window.setTimeout(() => setCopiedUrl(false), 2000);
      } else {
        setCopiedYaml(true);
        window.setTimeout(() => setCopiedYaml(false), 2000);
      }
    } catch {
      setOpFeedback({ kind: "err", text: "无法写入剪贴板，请手动复制。" });
    }
  }

  return (
    <div className="settings-stack">
      {rollupTarget && (
        <ConfirmDialog
          title="确认降采样范围"
          confirmLabel="确认降采样"
          onCancel={() => setRollupTarget(null)}
          onConfirm={() => void runMaintenance("rollup", rollupTarget)}
          busy={opBusy !== null}
          danger
        >
          <p>实例 <strong>{rollupTarget.name}（{rollupTarget.instance}）</strong></p>
          <p>
            将 <strong>{new Date(rollupTarget.manualRollup.beforeMinute * 60000).toLocaleString("zh-CN", {
              year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", hour12: false,
            })}</strong>（本地时间）之前的流量、连接和规则明细合并为小时数据。
            {!rollupTarget.rollupAfterDays && "当前未启用自动降采样，手动操作默认以 7 天为界。"}
          </p>
          <p>
            将删除已合并的分钟记录，并按 {rollupTarget.retentionDays} 天保留期清理过期数据。
            {rollupTarget.manualRollup.retentionBeforeMinute > rollupTarget.manualRollup.beforeMinute &&
              "保留期短于降采样期限，超出保留期的分钟明细也会删除。"}
            此操作无法撤销，建议先备份。
          </p>
          <a
            className="action link-action"
            href={`/api/storage?instance=${encodeURIComponent(rollupTarget.instance)}&action=backup`}
            download
          >
            <Download size={15} />下载 SQLite 备份
          </a>
        </ConfirmDialog>
      )}
      {opFeedback && (
        <div className={`notice ${opFeedback.kind === "ok" ? "success" : ""}`} role="status">
          <CircleAlert size={18} />
          <span>{opFeedback.text}</span>
          <button type="button" aria-label="关闭提示" onClick={() => setOpFeedback(null)}>
            <X size={16} />
          </button>
        </div>
      )}

      <div className="settings-layout">
        {/* Panel 1: 采集实例 */}
        <section className="panel preferences">
          <h2><Radio size={20} /> 采集实例</h2>
          {demo ? (
            <p>
              当前显示演示数据。将项目根目录的 <code>config.example.json</code> 复制为{" "}
              <code>config.json</code>，填写服务器可以访问的 Mihomo 控制器地址和密钥，重启服务后开始采集。
            </p>
          ) : (
            <>
              <p>
                {status.managed
                  ? "编辑服务端 config.json 中的 instances 列表，重启服务后生效。"
                  : "当前读取旧版 data/settings.json。将控制器迁移到 config.json 后重启服务，即可添加更多实例。"}
              </p>
              <div className="instance-list">
                {instances.map(item => (
                  <button
                    key={item.id}
                    type="button"
                    aria-pressed={item.id === instance}
                    onClick={() => switchInstance(item.id)}
                  >
                    <span>
                      <strong>{item.name}</strong>
                      <small>{item.id}</small>
                    </span>
                    <span>
                      <i className={`dot ${item.mode}`} />
                      {modes[item.mode]}
                    </span>
                    <small>{item.lastSample ? dateLabel(item.lastSample, "seconds") : "尚未采集"}</small>
                  </button>
                ))}
              </div>
              {!isAll && (
                <dl>
                  <div><dt>控制器地址</dt><dd>{status.endpoint}</dd></div>
                  <div><dt>API 密钥</dt><dd>{status.hasSecret ? "已配置" : "未配置"}</dd></div>
                  <div><dt>采集间隔</dt><dd>{status.interval / 1000} 秒</dd></div>
                  <div><dt>历史保留</dt><dd>{status.retention} 天</dd></div>
                  <div>
                    <dt>传输模式</dt>
                    <dd>
                      {TRANSPORT_LABELS[status.transport || "http"] || "HTTP 轮询"}
                      {status.activeTransport && (
                        <span className={`pill inline-pill ${status.activeTransport}`}>
                          当前 {status.activeTransport === "ws" ? "WebSocket" : "HTTP"}
                        </span>
                      )}
                    </dd>
                  </div>
                  <div>
                    <dt>自动降采样</dt>
                    <dd>
                      {status.rollupAfterDays && status.rollupAfterDays > 0
                        ? `${status.rollupAfterDays} 天后聚合为小时粒度`
                        : "未启用（手动操作默认按 7 天处理）"}
                    </dd>
                  </div>
                  <div>
                    <dt>核心内存</dt>
                    <dd>{status.memoryBytes != null ? bytes(status.memoryBytes) : "—"}</dd>
                  </div>
                  <div>
                    <dt>最近采集</dt>
                    <dd>{status.lastSample ? dateLabel(status.lastSample, "seconds") : "—"}</dd>
                  </div>
                  <div>
                    <dt>快照连接数</dt>
                    <dd>{status.lastSample ? status.connections : "—"}</dd>
                  </div>
                </dl>
              )}
            </>
          )}

          {!isAll && (
            <form className="billing-editor" onSubmit={saveBillingDay}>
              <div className="billing-editor-info">
                <strong><Calendar size={16} /> 账单重置日</strong>
                <small>用于「本账单周期」时间筛选及机场订阅额度超额预测（1–31 日）。</small>
              </div>
              <div className="billing-editor-controls">
                <label className="billing-input-wrap">
                  <span>每月</span>
                  <input
                    type="number"
                    min={1}
                    max={31}
                    value={billingDay}
                    onChange={event => setBillingDay(Number(event.target.value))}
                    aria-label="账单重置日"
                  />
                  <span>日</span>
                </label>
                <Button type="submit" className="primary small-btn" isDisabled={savingBilling}>
                  {savingBilling ? "保存中…" : billingSaved ? "已保存" : "保存"}
                </Button>
              </div>
            </form>
          )}

          <p>每个控制器地址独立保存历史。缩短保留天数后，采集器会清理过期记录。</p>
        </section>

        {/* Panel 2: 存储与运维 */}
        <section className="panel preferences">
          <h2><HardDrive size={19} /> 存储与运维</h2>

          {storageLoading ? (
            <p className="empty compact" role="status">正在读取数据库统计…</p>
          ) : storageError ? (
            <p className="empty compact">{storageError}</p>
          ) : storageItems.length === 0 ? (
            <p className="empty compact">暂无存储统计信息。</p>
          ) : (
            <div className="storage-cards">
              {storageItems.map(item => {
                const cov = item.coverage;
                const covRatio = Math.min(1, Math.max(0, cov?.ratio ?? 0));
                const isRealDisk = item.mode !== "demo";
                const vacuumKey = `vacuum:${item.instance}`;
                const rollupKey = `rollup:${item.instance}`;

                return (
                  <div key={item.instance} className="storage-item">
                    {storageItems.length > 1 && (
                      <div className="storage-item-head">
                        <strong>{item.name}</strong>
                        <span className="pill subtle">{item.instance}</span>
                      </div>
                    )}

                    <dl className="compact-dl">
                      <div>
                        <dt>存储方式</dt>
                        <dd>{isRealDisk ? "SQLite · 本地磁盘" : "内存 · 演示数据"}</dd>
                      </div>
                      <div>
                        <dt>数据库体积 / WAL</dt>
                        <dd>
                          {bytes(item.dbSizeBytes)}
                          <span className="muted-inline"> + WAL {bytes(item.walSizeBytes)}</span>
                        </dd>
                      </div>
                      <div>
                        <dt>记录时间跨度</dt>
                        <dd>
                          {item.earliestMinute && item.latestMinute
                            ? `${dateLabel(item.earliestMinute * 60000, "date")} – ${dateLabel(item.latestMinute * 60000, "both")}`
                            : "尚无记录"}
                        </dd>
                      </div>
                    </dl>

                    <div className="row-counts-grid">
                      <div className="row-count-cell">
                        <span>traffic</span>
                        <b>{item.trafficRows.toLocaleString()}</b>
                      </div>
                      <div className="row-count-cell">
                        <span>activity</span>
                        <b>{item.activityRows.toLocaleString()}</b>
                      </div>
                      <div className="row-count-cell">
                        <span>rule_activity</span>
                        <b>{item.ruleRows.toLocaleString()}</b>
                      </div>
                      <div className="row-count-cell">
                        <span>traffic_hourly</span>
                        <b>{item.hourlyTrafficRows.toLocaleString()}</b>
                      </div>
                      <div className="row-count-cell">
                        <span>activity_hourly</span>
                        <b>{item.hourlyActivityRows.toLocaleString()}</b>
                      </div>
                    </div>

                    <div className="coverage-box">
                      <div className="coverage-head">
                        <span>近 24 小时归属覆盖率</span>
                        <strong>{percent(covRatio)}</strong>
                      </div>
                      <div className="coverage-bar" aria-label={`归属覆盖率 ${percent(covRatio)}`}>
                        <i
                          className={covRatio >= 0.9 ? "high" : covRatio >= 0.7 ? "mid" : "low"}
                          style={{ width: `${Math.round(covRatio * 100)}%` }}
                        />
                      </div>
                      <div className="coverage-meta">
                        <span>核心总计 {bytes(cov?.coreBytes ?? 0)}</span>
                        <span>明细归属 {bytes(cov?.activityBytes ?? 0)}</span>
                        <span>未归属 {bytes(cov?.unattributedBytes ?? 0)}</span>
                      </div>
                    </div>

                    {isRealDisk && (
                      <div className="storage-actions">
                        <button
                          type="button"
                          className="action"
                          disabled={opBusy !== null}
                          onClick={() => void runMaintenance("vacuum", item)}
                        >
                          <Archive size={15} />
                          <span>{opBusy === vacuumKey ? "压缩中…" : "压缩整理 (VACUUM)"}</span>
                        </button>
                        <button
                          type="button"
                          className="action"
                          disabled={opBusy !== null || !item.manualRollup}
                          onClick={() => setRollupTarget(item)}
                        >
                          <Layers size={15} />
                          <span>{opBusy === rollupKey ? "降采样中…" : "立即降采样"}</span>
                        </button>
                        <a
                          className="action link-action"
                          href={`/api/storage?instance=${encodeURIComponent(item.instance)}&action=backup`}
                          download
                        >
                          <Download size={15} />
                          <span>下载 SQLite 备份</span>
                        </a>
                      </div>
                    )}
                  </div>
                );
              })}
            </div>
          )}
        </section>
      </div>

      {/* Panel 3: 设备别名与生态集成 */}
      <section className="panel preferences eco-panel">
        <div className="eco-grid">
          <div className="eco-block">
            <h2><Tag size={19} /> 设备别名与多 IP 合并</h2>
            <p>
              局域网设备同时存在 IPv4/IPv6 或 DHCP 租约变动时，可将多个 IP 与认证用户绑定到同一个设备名下统一聚合。
            </p>
            <div className="eco-actions">
              <Button className="primary" onPress={() => onOpenAliases?.()}>
                <Tag size={15} />
                <span>管理设备别名与合并</span>
              </Button>
            </div>

            <h2 className="sub-section-title"><ShieldCheck size={19} /> 统计说明</h2>
            <p>
              使用认证用户名区分用户，未认证时按来源 IP 统计；记录域名或目标 IP，不读取网页路径和内容。
              全局总流量来自核心计数器，明细按采样连接归属，两次采样之间结束的短连接体现在「未归属」差值中。
            </p>
          </div>

          <div className="eco-block">
            <h2><Activity size={19} /> Prometheus 指标端点</h2>
            <p>
              内置标准 Prometheus Exposition 端点，暴露采集状态、实时速率、核心内存、累计流量、节点流量、归属覆盖率、数据库体积及未读告警数。
            </p>

            <div className="endpoint-copy-row">
              <code>{metricsUrl}</code>
              <button
                type="button"
                className="action small-btn"
                onClick={() => void copyText(metricsUrl, "url")}
              >
                {copiedUrl ? <Check size={14} /> : <Copy size={14} />}
                <span>{copiedUrl ? "已复制" : "复制地址"}</span>
              </button>
            </div>

            <div className="snippet-box">
              <div className="snippet-head">
                <span>prometheus.yml 抓取配置</span>
                <button
                  type="button"
                  className="copy-mini"
                  onClick={() => void copyText(prometheusSnippet, "yaml")}
                >
                  {copiedYaml ? <Check size={13} /> : <Copy size={13} />}
                  <span>{copiedYaml ? "已复制" : "复制配置"}</span>
                </button>
              </div>
              <pre><code>{prometheusSnippet}</code></pre>
            </div>
          </div>
        </div>
      </section>
    </div>
  );
}
