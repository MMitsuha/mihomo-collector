"use client";

import { Button } from "@heroui/react";
import {
  Activity,
  ArrowDown,
  ArrowUp,
  ArrowUpDown,
  ChevronDown,
  CircleAlert,
  Cpu,
  Pause,
  Play,
  Radio,
  RefreshCw,
  Search,
  Unplug,
  X,
} from "lucide-react";
import { useEffect, useEffectEvent, useMemo, useRef, useState, useSyncExternalStore } from "react";
import { isDirectNode, type DashboardReport, type LiveConnection, type LiveSnapshot, type Query } from "@/lib/model";
import { ConfirmDialog } from "./confirm-dialog";
import { bytes, duration, speed } from "./format";
import { useDateLabel } from "./use-date-label";
import "./live.css";

type LiveSort = "speed" | "total" | "down" | "up" | "duration";

const LIVE_SORTS: Record<LiveSort, string> = {
  speed: "总速率",
  total: "总流量",
  down: "下载",
  up: "上传",
  duration: "持续时长",
};

const compactLayout = "(max-width: 820px)";

function watchLayout(onChange: () => void) {
  const media = window.matchMedia(compactLayout);
  media.addEventListener("change", onChange);
  return () => media.removeEventListener("change", onChange);
}

function targetLabel(conn: LiveConnection) {
  if (!conn.dstPort) return conn.host;
  const host = conn.host.includes(":") && !conn.host.startsWith("[") ? `[${conn.host}]` : conn.host;
  return `${host}:${conn.dstPort}`;
}

function disconnectRestriction(conn: LiveConnection, instance: string, isDemo: boolean) {
  if (isDemo) return "演示模式下不支持断开真实连接";
  if (!conn.instance || conn.instance === "all" || (instance !== "all" && conn.instance !== instance)) {
    return "无法确定连接所属实例，请刷新后重试。";
  }
  if (!conn.id.trim() || conn.id !== conn.id.trim()) return "连接 ID 无效。";
  return "";
}

function sameConnection(a: LiveConnection, b: LiveConnection) {
  return a.instance === b.instance && a.id === b.id && a.start === b.start &&
    a.user === b.user && a.ip === b.ip && a.host === b.host && a.dstPort === b.dstPort;
}

async function readSnapshot(params: URLSearchParams, signal: AbortSignal): Promise<LiveSnapshot> {
  const res = await fetch(`/api/live?${params}`, { signal });
  if (!res.ok) {
    const body = await res.json().catch(() => null);
    throw new Error(body?.error || "无法读取实时连接快照。");
  }
  return res.json();
}

export async function disconnectLiveConnection(
  conn: LiveConnection, instance: string, isDemo: boolean, signal: AbortSignal,
) {
  const restriction = disconnectRestriction(conn, instance, isDemo);
  if (restriction) throw new Error(restriction);

  // The list may be paused. Recheck the actual source, even in the aggregate view.
  const params = new URLSearchParams({ instance: conn.instance });
  const latest = await readSnapshot(params, signal);
  const matches = latest.connections.filter(item => item.id === conn.id);
  if (latest.instance !== conn.instance || matches.length !== 1 || !sameConnection(matches[0], conn)) {
    throw new Error("连接已结束或信息已变化，未执行断开。请取消并刷新列表。");
  }
  signal.throwIfAborted();
  params.set("id", conn.id);
  const res = await fetch(`/api/live?${params}`, { method: "DELETE", signal });
  const body = await res.json().catch(() => null);
  if (!res.ok || body?.ok !== true) throw new Error(body?.error || "断开连接失败，连接可能已关闭。");
}

export function LiveView({
  data,
  query,
  navigate,
}: {
  data: DashboardReport;
  query: Query;
  navigate: (changes: Partial<Query>) => void;
}) {
  const dateLabel = useDateLabel();
  const compact = useSyncExternalStore(watchLayout, () => window.matchMedia(compactLayout).matches, () => false);
  const [snapshot, setSnapshot] = useState<LiveSnapshot | null>(null);
  const [search, setSearch] = useState("");
  const [debouncedSearch, setDebouncedSearch] = useState("");
  const [sort, setSort] = useState<LiveSort>("speed");
  const [paused, setPaused] = useState(false);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  const [actionError, setActionError] = useState("");
  const [selected, setSelected] = useState<LiveConnection | null>(null);
  const [disconnecting, setDisconnecting] = useState(false);
  const [tick, setTick] = useState(0);
  const request = useRef<AbortController | null>(null);
  const searchInput = useRef<HTMLInputElement>(null);

  const instance = query.instance || data.instance;
  const isDemo = data.status.mode === "demo";
  const shouldPoll = useEffectEvent(() => !paused && !selected && !document.hidden);

  useEffect(() => {
    const timer = window.setTimeout(() => setDebouncedSearch(search.trim()), 180);
    return () => clearTimeout(timer);
  }, [search]);

  useEffect(() => {
    setSnapshot(null);
    setSelected(null);
    setDisconnecting(false);
    setActionError("");
    return () => {
      request.current?.abort();
      request.current = null;
    };
  }, [instance, isDemo]);

  useEffect(() => {
    const controller = new AbortController();
    let busy = false;

    async function fetchLive(manual = false) {
      if (busy) return;
      busy = true;
      if (manual) setLoading(true);
      try {
        const params = new URLSearchParams({ instance, sort });
        if (debouncedSearch) params.set("search", debouncedSearch);
        const payload = await readSnapshot(params, controller.signal);
        if (controller.signal.aborted || (!manual && !shouldPoll())) return;
        setSnapshot(payload);
        setError("");
      } catch (err) {
        if (!controller.signal.aborted) {
          setError(err instanceof Error && err.message ? err.message : "暂时无法获取实时连接。");
        }
      } finally {
        if (!controller.signal.aborted) setLoading(false);
        busy = false;
      }
    }

    void fetchLive(true);
    const timer = window.setInterval(() => {
      if (shouldPoll()) void fetchLive();
    }, 2000);
    return () => {
      controller.abort();
      clearInterval(timer);
    };
  }, [instance, isDemo, debouncedSearch, sort, tick]);

  async function handleDisconnect() {
    if (!selected || request.current) return;
    const controller = new AbortController();
    request.current = controller;
    setDisconnecting(true);
    setActionError("");
    try {
      await disconnectLiveConnection(selected, instance, isDemo, controller.signal);
      if (controller.signal.aborted) return;
      setSnapshot(prev => {
        if (!prev) return prev;
        const connections = prev.connections.filter(item => !sameConnection(item, selected));
        if (connections.length === prev.connections.length) return prev;
        return {
          ...prev,
          connections,
          totalConnections: Math.max(0, prev.totalConnections - 1),
        };
      });
      setSelected(null);
      setTick(value => value + 1);
    } catch (err) {
      if (!controller.signal.aborted) {
        setActionError(err instanceof Error && err.message ? err.message : "断开连接失败。");
      }
    } finally {
      if (request.current === controller) {
        request.current = null;
        setDisconnecting(false);
      }
    }
  }

  const connections = snapshot?.connections ?? [];
  const maxConnSpeed = useMemo(
    () => compact ? 1 : connections.reduce((max, conn) => Math.max(max, conn.downSpeed + conn.upSpeed), 1),
    [compact, connections],
  );

  const transportLabel = snapshot?.transport === "ws" ? "WebSocket" : "HTTP";
  const rows = connections.map(conn => (
    <LiveConnectionRow
      key={`${conn.instance}:${conn.id}:${isDemo ? "" : conn.start}`}
      conn={conn}
      compact={compact}
      instance={instance}
      isDemo={isDemo}
      maxSpeed={maxConnSpeed}
      busy={disconnecting}
      navigate={navigate}
      onDisconnect={setSelected}
    />
  ));

  return (
    <div className="live-view">
      <div className="live-kpis">
        <div className="panel metric blue">
          <div className="metric-label">
            <span><ArrowDown size={17} /></span>
            当前下载速率
          </div>
          <div className="metric-value">
            {snapshot ? speed(snapshot.downSpeed) : "—"}
          </div>
          <div className="change">实时下行吞吐</div>
        </div>

        <div className="panel metric cyan">
          <div className="metric-label">
            <span><ArrowUp size={17} /></span>
            当前上传速率
          </div>
          <div className="metric-value">
            {snapshot ? speed(snapshot.upSpeed) : "—"}
          </div>
          <div className="change">实时上行吞吐</div>
        </div>

        <div className="panel metric purple">
          <div className="metric-label">
            <span><Activity size={17} /></span>
            活跃连接数
          </div>
          <div className="metric-value">
            {snapshot ? snapshot.totalConnections.toLocaleString() : "—"}
            <small>条</small>
          </div>
          <div className="change">
            {snapshot && debouncedSearch
              ? `匹配 ${connections.length} / ${snapshot.totalConnections} 条`
              : "当前正在传输的连接"}
          </div>
        </div>

        <div className="panel metric orange">
          <div className="metric-label">
            <span><Cpu size={17} /></span>
            核心内存
          </div>
          <div className="metric-value">
            {snapshot && snapshot.memoryBytes !== null ? bytes(snapshot.memoryBytes) : "—"}
          </div>
          <div className="change live-kpi-meta">
            <span className={`transport-badge ${snapshot?.transport === "ws" ? "ws" : "http"}`}>
              <Radio size={12} />
              {transportLabel}
            </span>
            {snapshot ? <span>{dateLabel(snapshot.timestamp, "seconds")}</span> : null}
          </div>
        </div>
      </div>

      {error && (
        <div className="notice" role="alert">
          <CircleAlert size={18} />
          <span>{error}</span>
        </div>
      )}

      <section className="panel detail-panel">
        <div className="detail-head live-toolbar">
          <div>
            <h2>
              活跃连接明细
              <span>{connections.length}</span>
            </h2>
            <p>
              {paused ? "轮询已暂停，可手动刷新。" : "每 2 秒自动同步。"}点击用户、目标或节点查看历史分析。
            </p>
          </div>

          <div className="search">
            <Search size={15} />
            <input
              ref={searchInput}
              type="search"
              value={search}
              onChange={event => setSearch(event.target.value)}
              placeholder="搜索域名 / 用户 / IP / 节点 / 规则 / 进程"
              aria-label="筛选实时连接"
            />
            {search && (
              <button
                type="button"
                className="icon-clear"
                aria-label="清空搜索"
                onClick={() => {
                  setSearch("");
                  searchInput.current?.focus();
                }}
              >
                <X size={14} />
              </button>
            )}
          </div>

          <label className="sort select-control">
            <ArrowUpDown size={14} />
            <select
              aria-label="连接排序方式"
              value={sort}
              onChange={event => setSort(event.target.value as LiveSort)}
            >
              {(Object.keys(LIVE_SORTS) as LiveSort[]).map(key => (
                <option key={key} value={key}>
                  按{LIVE_SORTS[key]}
                </option>
              ))}
            </select>
          </label>

          <button
            type="button"
            className="action live-pause-btn"
            aria-pressed={paused}
            onClick={() => {
              if (paused) setTick(value => value + 1);
              setPaused(!paused);
            }}
          >
            {paused ? <Play size={14} /> : <Pause size={14} />}
            <span>{paused ? "恢复轮询" : "暂停轮询"}</span>
          </button>

          <Button
            isIconOnly
            className="action refresh"
            aria-label="立即刷新连接"
            onPress={() => setTick(value => value + 1)}
          >
            <RefreshCw size={15} className={loading ? "spinning" : ""} />
          </Button>
        </div>

        {loading && !snapshot ? (
          <p className="empty" role="status">正在连接实时数据流…</p>
        ) : connections.length === 0 ? (
          <p className="empty">
            {debouncedSearch ? "没有符合筛选条件的活跃连接。" : "当前暂无活跃连接。"}
          </p>
        ) : compact ? (
          <ul className="live-list" aria-label="活跃连接">{rows}</ul>
        ) : (
          <div className="table-wrap">
            <table className="live-table">
              <thead>
                <tr>
                  <th>用户</th>
                  <th>网站 / 目标</th>
                  <th>协议 / 入站</th>
                  <th>规则与策略组</th>
                  <th>出站节点</th>
                  <th>瞬时速率</th>
                  <th>累计流量</th>
                  <th>持续时长</th>
                  <th>操作</th>
                </tr>
              </thead>
              <tbody>{rows}</tbody>
            </table>
          </div>
        )}
      </section>

      {selected && (
        <LiveDisconnectDialog
          conn={selected}
          instanceName={data.instances.find(item => item.id === selected.instance)?.name}
          error={actionError}
          busy={disconnecting}
          onCancel={() => {
            if (request.current) return;
            setSelected(null);
            setActionError("");
          }}
          onConfirm={handleDisconnect}
        />
      )}
    </div>
  );
}

export function LiveDisconnectDialog({
  conn, instanceName, error, busy, onCancel, onConfirm,
}: {
  conn: LiveConnection;
  instanceName?: string;
  error: string;
  busy: boolean;
  onCancel: () => void;
  onConfirm: () => void;
}) {
  const dateLabel = useDateLabel();
  const source = instanceName && instanceName !== conn.instance ? `${instanceName}（${conn.instance}）` : conn.instance;
  return (
    <ConfirmDialog
      title="断开这条连接？"
      confirmLabel="确认断开"
      danger
      busy={busy}
      onCancel={onCancel}
      onConfirm={onConfirm}
    >
      <p>当前传输将中断，请核对连接信息。</p>
      <dl className="live-disconnect-details">
        <div><dt>用户</dt><dd>{conn.aliasName ? `${conn.aliasName}（${conn.user}）` : conn.user}</dd></div>
        {conn.ip && conn.ip !== conn.user && <div><dt>来源 IP</dt><dd>{conn.ip}</dd></div>}
        <div><dt>目标</dt><dd>{targetLabel(conn)}</dd></div>
        <div><dt>实例</dt><dd>{source}</dd></div>
        <div><dt>开始时间</dt><dd>{dateLabel(conn.start, "seconds")}</dd></div>
      </dl>
      {error && <p className="live-disconnect-error" role="alert">{error}</p>}
    </ConfirmDialog>
  );
}

type LiveConnectionRowProps = {
  conn: LiveConnection;
  compact: boolean;
  instance: string;
  isDemo: boolean;
  maxSpeed: number;
  busy: boolean;
  navigate: (changes: Partial<Query>) => void;
  onDisconnect: (conn: LiveConnection) => void;
};

export function LiveConnectionRow({
  conn, compact, instance, isDemo, maxSpeed, busy, navigate, onDisconnect,
}: LiveConnectionRowProps) {
  const [expanded, setExpanded] = useState(false);
  const user = conn.aliasName || conn.user;
  const target = targetLabel(conn);
  const ruleDisplay = conn.rulePayload ? `${conn.rule}: ${conn.rulePayload}` : conn.rule;
  const source = instance === "all" && conn.instance ? <span className="pill subtle">{conn.instance}</span> : null;
  const network = (conn.network || "TCP").toUpperCase();
  const restriction = disconnectRestriction(conn, instance, isDemo);
  const userLink = (
    <button
      type="button"
      className="cell-link"
      title={`查看 ${user} 的历史网站统计`}
      onClick={() => navigate({ view: "sites", user: conn.user, host: "", search: "" })}
    >
      {user}
    </button>
  );
  const targetLink = (
    <button
      type="button"
      className="cell-link"
      title={target}
      onClick={() => navigate({ view: "users", host: conn.host, user: "", search: "" })}
    >
      {target}
    </button>
  );
  const ruleLink = conn.rule ? (
    <button
      type="button"
      className="cell-link rule-link"
      title={`查看规则 ${ruleDisplay} 的访问记录`}
      onClick={() => navigate({
        view: "logs",
        rule: conn.rulePayload ? `${conn.rule}:${conn.rulePayload}` : conn.rule,
      })}
    >
      {ruleDisplay}
    </button>
  ) : <span className="muted-val">—</span>;
  const nodeLink = (
    <button
      type="button"
      className={`node-link pill ${isDirectNode(conn.outbound) ? "direct" : "proxy"}`}
      title={`按节点 ${conn.outbound} 筛选历史数据`}
      onClick={() => navigate({ view: "overview", node: conn.outbound, excludeNode: "", directOnly: false })}
    >
      {conn.outbound || "—"}
    </button>
  );
  const rates = (
    <div className="live-speed-nums">
      <span className="down-num">↓ {speed(conn.downSpeed)}</span>
      <span className="up-num">↑ {speed(conn.upSpeed)}</span>
    </div>
  );
  const disconnect = (
    <button
      type="button"
      className="kill-btn"
      disabled={busy || Boolean(restriction)}
      aria-label={`断开 ${user} 到 ${target} 的连接`}
      title={restriction || (busy ? "正在断开连接，请稍候" : "断开此活跃连接")}
      onClick={() => onDisconnect(conn)}
    >
      <Unplug size={13} />
      <span>断开</span>
    </button>
  );

  if (compact) {
    return (
      <li className="live-item">
        <div className="live-item-main">
          <div className="live-item-user">{userLink}{source}</div>
          {targetLink}
          {rates}
        </div>
        <div className="live-item-actions">
          {disconnect}
          <button
            type="button"
            className="live-expand"
            aria-expanded={expanded}
            aria-label={`${expanded ? "收起" : "展开"} ${user} 到 ${target} 的连接详情`}
            onClick={() => setExpanded(value => !value)}
          >
            {expanded ? "收起" : "详情"} <ChevronDown size={14} />
          </button>
        </div>
        {expanded && (
          <dl className="live-fields">
            <div><dt>用户 / IP</dt><dd>{conn.user !== conn.ip ? `${conn.user} · ${conn.ip}` : conn.ip}</dd></div>
            <div><dt>协议 / 入站</dt><dd>{network}{conn.inboundType && ` · ${conn.inboundType}`}</dd></div>
            {conn.process && <div><dt>进程</dt><dd>{conn.process}</dd></div>}
            <div><dt>规则</dt><dd>{ruleLink}</dd></div>
            {conn.chain && <div><dt>策略组</dt><dd>{conn.chain}</dd></div>}
            <div><dt>出站节点</dt><dd>{nodeLink}</dd></div>
            <div><dt>累计流量</dt><dd>{bytes(conn.down + conn.up)} · ↓ {bytes(conn.down)} / ↑ {bytes(conn.up)}</dd></div>
            <div><dt>持续时长</dt><dd>{duration(conn.durationSec)}</dd></div>
          </dl>
        )}
      </li>
    );
  }

  const totalSpeed = conn.downSpeed + conn.upSpeed;
  const speedRatio = totalSpeed > 0 ? Math.max(4, Math.round((totalSpeed / maxSpeed) * 100)) : 0;
  const downShare = totalSpeed > 0 ? Math.round((conn.downSpeed / totalSpeed) * 100) : 100;
  return (
    <tr>
      <td>
        <div className="live-cell-stack">
          {userLink}
          <small className="cell-sub" title={conn.ip}>
            {conn.aliasName ? `${conn.user} · ${conn.ip}` : conn.ip !== conn.user ? conn.ip : ""}
          </small>
        </div>
      </td>
      <td>
        <div className="live-cell-stack">
          {targetLink}
          {(conn.process || source) && (
            <small className="cell-sub" title={conn.process}>
              {source}
              {conn.process && <span>{conn.process}</span>}
            </small>
          )}
        </div>
      </td>
      <td>
        <div className="live-proto">
          <span className="pill">{network}</span>
          {conn.inboundType && <small className="cell-sub">{conn.inboundType}</small>}
        </div>
      </td>
      <td>
        <div className="live-cell-stack">
          {ruleLink}
          {conn.chain && <small className="cell-sub" title={conn.chain}>{conn.chain}</small>}
        </div>
      </td>
      <td>{nodeLink}</td>
      <td>
        <div className="live-speed-cell">
          {rates}
          <div className="live-speed-bar" aria-hidden="true">
            <span className="live-speed-fill" style={{ width: `${speedRatio}%` }}>
              <i className="live-speed-down" style={{ width: `${downShare}%` }} />
              <i className="live-speed-up" style={{ width: `${100 - downShare}%` }} />
            </span>
          </div>
        </div>
      </td>
      <td>
        <div className="live-cell-stack num">
          <b>{bytes(conn.down + conn.up)}</b>
          <small className="cell-sub">↓ {bytes(conn.down)} / ↑ {bytes(conn.up)}</small>
        </div>
      </td>
      <td className="num">{duration(conn.durationSec)}</td>
      <td>{disconnect}</td>
    </tr>
  );
}
