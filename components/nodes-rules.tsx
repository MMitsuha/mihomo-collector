"use client";

import { Button } from "@heroui/react";
import {
  AlertTriangle,
  ChevronDown,
  ChevronRight,
  ChevronUp,
  EyeOff,
  Filter,
  GitCompareArrows,
  Network,
  RefreshCw,
  Search,
  Server,
  ShieldAlert,
  ShieldCheck,
  SlidersHorizontal,
  X,
} from "lucide-react";
import { useCallback, useEffect, useMemo, useState } from "react";
import {
  sorts,
  type DashboardReport,
  type ProviderInfo,
  type Query,
  type UnusedRule,
} from "@/lib/model";
import { bytes, expiryLabel, percent } from "./format";
import { excludeNode, parseList, proxyOnly, selectNode, toggleListItem, trafficFilter } from "./filters";
import { Trend } from "./trend";
import { useDateLabel } from "./use-date-label";

type ProvidersPayload = {
  providers: ProviderInfo[];
  configuredRules: UnusedRule[];
  unusedRules: UnusedRule[];
  proxyDailyRateBytes: number;
  billingDay: number;
};

function daysUntilNextBilling(billingDay: number, nowMs: number): number {
  const safeDay = Math.max(1, Math.min(31, Math.trunc(billingDay) || 1));
  const now = new Date(nowMs);
  const year = now.getFullYear();
  const month = now.getMonth();
  const daysInThisMonth = new Date(year, month + 1, 0).getDate();
  const thisMonthReset = new Date(year, month, Math.min(safeDay, daysInThisMonth), 0, 0, 0, 0);
  let target = thisMonthReset;
  if (now.getTime() >= thisMonthReset.getTime()) {
    const daysInNextMonth = new Date(year, month + 2, 0).getDate();
    target = new Date(year, month + 1, Math.min(safeDay, daysInNextMonth), 0, 0, 0, 0);
  }
  const diffDays = Math.ceil((target.getTime() - nowMs) / 86400000);
  return Math.max(1, Math.min(31, diffDays));
}

function delayTone(delay: number | null): "fast" | "medium" | "slow" | "none" {
  if (delay === null || delay <= 0) return "none";
  if (delay < 80) return "fast";
  if (delay < 200) return "medium";
  return "slow";
}

function useProviders(instance: string) {
  const [payload, setPayload] = useState<ProvidersPayload | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  const [fetchedAt, setFetchedAt] = useState<number>(0);

  const load = useCallback(async (force = false, signal?: AbortSignal) => {
    setLoading(true);
    setError("");
    try {
      const url = `/api/providers?instance=${encodeURIComponent(instance)}${force ? "&refresh=1" : ""}`;
      const response = await fetch(url, { signal });
      if (!response.ok) throw new Error("failed");
      const json = (await response.json()) as Partial<ProvidersPayload>;
      if (signal?.aborted) return;
      setPayload({
        providers: Array.isArray(json.providers) ? json.providers : [],
        configuredRules: Array.isArray(json.configuredRules) ? json.configuredRules : [],
        unusedRules: Array.isArray(json.unusedRules) ? json.unusedRules : [],
        proxyDailyRateBytes: Number(json.proxyDailyRateBytes) || 0,
        billingDay: Number(json.billingDay) || 1,
      });
      setFetchedAt(Date.now());
    } catch {
      if (!signal?.aborted) setError("暂时无法获取 Mihomo 订阅与规则信息，请稍后重试。");
    } finally {
      if (!signal?.aborted) setLoading(false);
    }
  }, [instance]);

  useEffect(() => {
    const controller = new AbortController();
    void load(false, controller.signal);
    return () => controller.abort();
  }, [load]);

  return { payload, loading, error, fetchedAt, refresh: () => void load(true) };
}

export function NodesView({ data, query, navigate }: {
  data: DashboardReport;
  query: Query;
  navigate: (changes: Partial<Query>) => void;
}) {
  const dateLabel = useDateLabel();
  const { payload, loading, error, fetchedAt, refresh } = useProviders(data.instance);
  const [expandedProviders, setExpandedProviders] = useState<Record<string, boolean>>({});

  const nodeRows = data.nodeRows ?? [];
  const totalNodeBytes = useMemo(
    () => nodeRows.reduce((sum, row) => sum + row.down + row.up, 0),
    [nodeRows],
  );
  const directBytes = data.directBytes ?? nodeRows.filter(row => row.isDirect).reduce((sum, row) => sum + row.down + row.up, 0);
  const proxyBytes = data.proxyBytes ?? nodeRows.filter(row => !row.isDirect).reduce((sum, row) => sum + row.down + row.up, 0);
  const splitTotal = directBytes + proxyBytes;
  const proxyRatio = splitTotal > 0 ? proxyBytes / splitTotal : 0;
  const directRatio = splitTotal > 0 ? directBytes / splitTotal : 0;
  const compareItems = parseList(query.compare);
  const excludedNodes = parseList(query.excludeNode);

  return <>
    <section className="panel split-card">
      <div className="panel-heading split-card-head">
        <div>
          <h2>直连与代理分流占比</h2>
          <p className="panel-sub">统计时段内代理节点与直连流量分布，共 {bytes(splitTotal)}</p>
        </div>
        <div className="split-actions">
          <button
            type="button"
            className="action quick-toggle"
            aria-pressed={proxyOnly(query)}
            onClick={() => navigate(trafficFilter(query, "proxy", true))}
          >只看代理</button>
          <button
            type="button"
            className="action quick-toggle"
            aria-pressed={!!query.directOnly}
            onClick={() => navigate(trafficFilter(query, "direct", true))}
          >只看直连</button>
        </div>
      </div>

      <div className="split-bar-lg" role="img" aria-label={`代理占比 ${percent(proxyRatio)}，直连占比 ${percent(directRatio)}`}>
        <i className="split-proxy" style={{ width: `${proxyRatio * 100}%` }} />
        <i className="split-direct" style={{ width: `${directRatio * 100}%` }} />
      </div>

      <div className="split-legend">
        <div className="split-metric">
          <i className="split-dot proxy" />
          <span>代理出站</span>
          <strong>{bytes(proxyBytes)}</strong>
          <em>{percent(proxyRatio)}</em>
        </div>
        <div className="split-metric">
          <i className="split-dot direct" />
          <span>直连出站</span>
          <strong>{bytes(directBytes)}</strong>
          <em>{percent(directRatio)}</em>
        </div>
      </div>
    </section>

    {data.points.length > 0 && <Trend data={data} query={query} navigate={navigate} />}

    <section className="panel detail-panel">
      <div className="detail-head">
        <div>
          <h2>出站节点流量排行<span>{nodeRows.length.toLocaleString("zh-CN")}</span></h2>
          <p>按出站节点汇总下载、上传、活跃用户与连接热度</p>
        </div>
        <label className="sort"><SlidersHorizontal size={15} />
          <select value={query.sort} aria-label="节点排序方式" onChange={event => navigate({ sort: event.target.value as Query["sort"] })}>
            {Object.entries(sorts).map(([key, text]) => <option value={key} key={key}>{text}</option>)}
          </select>
        </label>
      </div>

      <div className="table-wrap"><table>
        <thead>
          <tr>
            <th>出站节点</th>
            <th>策略组</th>
            <th>总流量</th>
            <th>下载</th>
            <th>上传</th>
            <th>用户</th>
            <th>网站</th>
            <th>连接数</th>
            <th>最近活跃</th>
            <th>操作</th>
          </tr>
        </thead>
        <tbody>
          {nodeRows.map(row => {
            const volume = row.down + row.up;
            const share = totalNodeBytes > 0 ? volume / totalNodeBytes : 0;
            const inCompare = compareItems.includes(row.node);
            const compareFull = !inCompare && compareItems.length >= 5;
            const isExcluded = excludedNodes.includes(row.node);
            return <tr key={row.node}>
              <td>
                <span className="node-name-cell">
                  <button
                    type="button"
                    className="node-link"
                    title={row.node}
                    onClick={() => navigate({ view: "overview", ...selectNode(query, row.node) })}
                  >{row.node === "—" ? "未知节点" : row.node}</button>
                  <span className={row.isDirect ? "badge-direct" : "badge-proxy"}>{row.isDirect ? "直连" : "代理"}</span>
                </span>
              </td>
              <td>{row.group || <span className="muted-dash">—</span>}</td>
              <td>
                <div className="share-cell">
                  <b>{bytes(volume)}</b>
                  <span className="share-bar"><i style={{ width: `${share * 100}%` }} /></span>
                  <small>{percent(share)}</small>
                </div>
              </td>
              <td>{bytes(row.down)}</td>
              <td>{bytes(row.up)}</td>
              <td>{row.users}</td>
              <td>{row.sites}</td>
              <td>{row.hits.toLocaleString("zh-CN")}</td>
              <td>{dateLabel(row.last)}</td>
              <td>
                <div className="row-actions">
                  <button
                    type="button"
                    className="icon-btn"
                    title="按此节点筛选流量概览"
                    aria-label={`筛选节点 ${row.node}`}
                    onClick={() => navigate({ view: "overview", ...selectNode(query, row.node) })}
                  ><Filter size={14} /></button>
                  <button
                    type="button"
                    className="icon-btn"
                    aria-pressed={isExcluded}
                    title={isExcluded ? "取消排除此节点" : "排除此节点"}
                    aria-label={`排除节点 ${row.node}`}
                    onClick={() => navigate(excludeNode(query, row.node))}
                  ><EyeOff size={14} /></button>
                  <button
                    type="button"
                    className="icon-btn"
                    aria-pressed={inCompare}
                    disabled={compareFull}
                    title={compareFull ? "最多同时对比 5 个节点" : inCompare ? "移出对比" : "加入节点趋势对比"}
                    aria-label={`对比节点 ${row.node}`}
                    onClick={() => navigate({ compare: toggleListItem(query.compare, row.node, 5), breakdown: "" })}
                  ><GitCompareArrows size={14} /></button>
                </div>
              </td>
            </tr>;
          })}
        </tbody>
      </table></div>
      {!nodeRows.length && <div className="empty">此时间段内暂无节点流量记录</div>}
    </section>

    <section className="panel providers-panel">
      <div className="panel-heading providers-head">
        <div>
          <h2><Server size={17} />机场订阅额度与节点健康</h2>
          <p className="panel-sub">实时读取 Mihomo Proxy Providers 剩余额度、到期时间与节点延迟，并结合近 7 天日均代理消耗预测周期余量</p>
        </div>
        <Button className="action" size="sm" isDisabled={loading} onPress={refresh}>
          <RefreshCw size={14} className={loading ? "spinning" : ""} />刷新状态
        </Button>
      </div>

      {error && <div className="notice" role="alert"><AlertTriangle size={16} />{error}</div>}
      {loading && !payload && <div className="empty">正在读取订阅与节点健康状态…</div>}
      {!loading && !error && payload && !payload.providers.length && (
        <div className="empty">未检测到订阅提供者（Proxy Providers），若使用外部订阅请确认 Mihomo 已配置 proxy-providers。</div>
      )}

      {payload && payload.providers.length > 0 && <div className="providers-grid">
        {payload.providers.map(provider => {
          const key = `${provider.instance}:${provider.name}`;
          const expanded = Boolean(expandedProviders[key]);
          const used = provider.upload + provider.download;
          const hasQuota = provider.total > 0;
          const remaining = hasQuota ? Math.max(0, provider.total - used) : 0;
          const usedRatio = hasQuota ? used / provider.total : 0;
          const quotaLevel = usedRatio >= 0.9 ? "danger" : usedRatio >= 0.75 ? "warn" : "ok";
          const daysLeft = daysUntilNextBilling(provider.billingDay ?? payload.billingDay, fetchedAt);
          const proxyDailyRateBytes = provider.proxyDailyRateBytes ?? payload.proxyDailyRateBytes;
          const projectedAdditional = proxyDailyRateBytes * daysLeft;
          const willExceed = hasQuota && projectedAdditional > remaining;
          const expireText = expiryLabel(provider.expire, fetchedAt || undefined);
          const expiringSoon = provider.expire > 0 && fetchedAt > 0 && (provider.expire - Math.floor(fetchedAt / 1000)) < 7 * 86400;
          const updatedMs = provider.updatedAt ? Date.parse(provider.updatedAt) : NaN;

          return <article key={key} className="provider-card">
            <div className="provider-top">
              <div>
                <h3>{provider.name}</h3>
                <div className="provider-meta">
                  {data.instance === "all" && <span className="meta-pill">{provider.instance}</span>}
                  {provider.vehicleType && <span className="meta-pill">{provider.vehicleType}</span>}
                  {Number.isFinite(updatedMs) && <span>更新于 {dateLabel(updatedMs)}</span>}
                </div>
              </div>
              <span className="expiry-pill" data-warn={expiringSoon || expireText === "已到期" || undefined}>
                {expireText}
              </span>
            </div>

            {hasQuota ? <div className="quota-section">
              <div className="quota-numbers">
                <span>已用 <b>{bytes(used)}</b> / {bytes(provider.total)} ({percent(usedRatio)})</span>
                <span className="quota-remain">剩余 <b>{bytes(remaining)}</b></span>
              </div>
              <div className="quota-bar" data-level={quotaLevel}>
                <i style={{ width: `${Math.min(100, usedRatio * 100)}%` }} />
              </div>
              <div className="quota-sub">
                <span>下载 {bytes(provider.download)}</span>
                <span>上传 {bytes(provider.upload)}</span>
              </div>

              <div className="forecast-box" data-level={willExceed ? "danger" : "ok"}>
                <div className="forecast-line">
                  {willExceed ? <AlertTriangle size={14} /> : <ShieldCheck size={14} />}
                  <span>
                    {willExceed
                      ? `预计本周期超额 ${bytes(projectedAdditional - remaining)}（剩余 ${daysLeft} 天按日均 ${bytes(proxyDailyRateBytes)} 估算）`
                      : `预计周期末余量 ${bytes(remaining - projectedAdditional)}（剩余 ${daysLeft} 天 · 日均代理 ${bytes(proxyDailyRateBytes)}）`}
                  </span>
                </div>
              </div>
            </div> : <div className="quota-unlimited">该订阅未返回流量配额信息（或为不限量套餐）</div>}

            <div className="provider-health">
              <div className="health-stats">
                <span className="health-pill">
                  <Network size={13} />可用 <b>{provider.aliveCount}</b> / {provider.nodeCount}
                </span>
                <span className="latency-pill" data-tone={delayTone(provider.avgDelay)}>
                  {provider.avgDelay !== null ? `平均 ${provider.avgDelay} ms` : "暂无延迟"}
                </span>
              </div>

              {provider.proxies.length > 0 && <button
                type="button"
                className="expand-nodes-btn"
                aria-expanded={expanded}
                onClick={() => setExpandedProviders(prev => ({ ...prev, [key]: !prev[key] }))}
              >
                {expanded ? "收起节点" : `查看节点 (${provider.proxies.length})`}
                {expanded ? <ChevronUp size={14} /> : <ChevronDown size={14} />}
              </button>}
            </div>

            {expanded && provider.proxies.length > 0 && <div className="proxy-nodes-grid">
              {provider.proxies.map(proxy => <div key={proxy.name} className="proxy-node-chip" title={`${proxy.name} (${proxy.type})`}>
                <i className={`dot ${proxy.alive ? "live" : "offline"}`} />
                <span className="proxy-node-name">{proxy.name}</span>
                <small className="proxy-node-type">{proxy.type}</small>
                <span className="latency-mini" data-tone={proxy.alive ? delayTone(proxy.delay) : "none"}>
                  {proxy.alive && proxy.delay !== null ? `${proxy.delay}ms` : proxy.alive ? "可用" : "离线"}
                </span>
              </div>)}
            </div>}
          </article>;
        })}
      </div>}
    </section>
  </>;
}

export function RulesView({ data, query, navigate, pending = false }: {
  data: DashboardReport;
  query: Query;
  navigate: (changes: Partial<Query>, replace?: boolean) => void;
  pending?: boolean;
}) {
  const dateLabel = useDateLabel();
  const { payload, loading, error, refresh } = useProviders(data.instance);
  const [unusedOpen, setUnusedOpen] = useState(false);
  const [unusedSearch, setUnusedSearch] = useState("");

  const ruleRows = data.ruleRows ?? [];
  const totalRuleBytes = useMemo(
    () => ruleRows.reduce((sum, row) => sum + row.down + row.up, 0),
    [ruleRows],
  );
  const leakRows = useMemo(() => ruleRows.filter(row => row.isLeak), [ruleRows]);
  const leakCount = data.leakCount ?? leakRows.length;
  const leakBytes = data.leakBytes ?? leakRows.reduce((sum, row) => sum + row.down + row.up, 0);

  const unusedRules = payload?.unusedRules ?? [];
  const configuredCount = payload?.configuredRules.length ?? 0;
  const filteredUnused = useMemo(() => {
    const keyword = unusedSearch.trim().toLowerCase();
    if (!keyword) return unusedRules;
    return unusedRules.filter(item =>
      item.type.toLowerCase().includes(keyword) ||
      item.payload.toLowerCase().includes(keyword) ||
      item.proxy.toLowerCase().includes(keyword),
    );
  }, [unusedRules, unusedSearch]);

  return <>
    <section aria-busy={pending} inert={pending} className={`panel leak-panel${leakCount > 0 ? " has-leaks" : ruleRows.length ? " clean" : ""}`}>
      {leakCount === 0 ? <div className="leak-healthy">
        {ruleRows.length
          ? <span className="leak-icon ok"><ShieldCheck size={22} /></span>
          : <span className="leak-icon"><Search size={22} /></span>}
        <div>
          <h2>{ruleRows.length ? "当前筛选范围内未发现兜底代理流量" : "当前筛选范围内没有规则记录"}</h2>
          <p>仅检查所选时段和筛选条件内经 MATCH 兜底规则转发至代理节点的流量。</p>
        </div>
      </div> : <>
        <div className="leak-alert-head">
          <span className="leak-icon warn"><ShieldAlert size={22} /></span>
          <div>
            <h2>发现 {leakCount} 项 MATCH 兜底走代理流量 · 共 {bytes(leakBytes)}</h2>
            <p>以下流量来自当前筛选范围，未命中精确规则并经 MATCH 走代理。可查看明细排查域名。</p>
          </div>
        </div>
        <div className="leak-list">
          {leakRows.slice(0, 8).map((row, idx) => <div key={`${row.rule}-${row.chain}-${row.outbound}-${idx}`} className="leak-item">
            <div className="leak-item-info">
              <span className="leak-tag">MATCH</span>
              <strong>{row.chain || "默认策略组"}</strong>
              <ChevronRight size={14} className="muted-arrow" />
              <span className="badge-proxy">{row.outbound}</span>
            </div>
            <div className="leak-item-stats">
              <b>{bytes(row.down + row.up)}</b>
              <small>{row.sites} 个网站 · {row.users} 位用户 · {row.hits.toLocaleString("zh-CN")} 次命中</small>
            </div>
            <button
              type="button"
              className="action leak-drill"
              onClick={() => navigate({ view: "logs", rule: row.rule, ...selectNode(query, row.outbound), search: "", sort: "last" })}
            >查看明细 <ChevronRight size={14} /></button>
          </div>)}
        </div>
      </>}
    </section>

    <section className="panel detail-panel">
      <div className="detail-head">
        <div>
          <h2>规则命中排行<span>{pending ? "…" : ruleRows.length.toLocaleString("zh-CN")}</span></h2>
          <p role="status">{pending ? "正在更新匹配结果…" : "搜索同时应用于兜底诊断、规则排行与导出。点击规则查看明细。"}</p>
        </div>
        <div className="search">
          <Search size={16} />
          <input
            maxLength={120}
            aria-label="过滤规则、策略组或节点"
            placeholder="过滤规则、策略组或节点"
            value={query.search}
            onChange={event => navigate({ search: event.target.value }, !!query.search && !!event.target.value)}
          />
          {!!query.search && <button type="button" aria-label="清空过滤" onClick={() => navigate({ search: "" })}><X size={14} /></button>}
        </div>
        <label className="sort"><SlidersHorizontal size={15} />
          <select value={query.sort} aria-label="规则排序方式" onChange={event => navigate({ sort: event.target.value as Query["sort"] })}>
            {Object.entries(sorts).map(([key, text]) => <option value={key} key={key}>{text}</option>)}
          </select>
        </label>
      </div>

      <div className="table-wrap" aria-busy={pending} inert={pending}><table>
        <thead>
          <tr>
            <th>规则</th>
            <th>策略组</th>
            <th>出站节点</th>
            <th>总流量</th>
            <th>下载</th>
            <th>上传</th>
            <th>用户</th>
            <th>网站</th>
            <th>命中次数</th>
            <th>最近命中</th>
          </tr>
        </thead>
        <tbody>
          {ruleRows.map((row, index) => {
            const volume = row.down + row.up;
            const share = totalRuleBytes > 0 ? volume / totalRuleBytes : 0;
            const ruleDisplay = row.payload ? `${row.rule}:${row.payload}` : row.rule;
            const ruleFilterKey = row.payload ? `${row.rule}:${row.payload}` : row.rule;
            return <tr key={`${row.rule}-${row.payload}-${row.chain}-${row.outbound}-${index}`}>
              <td>
                <button
                  type="button"
                  className="rule-cell-btn"
                  title={ruleDisplay}
                  onClick={() => navigate({ view: "logs", rule: ruleFilterKey, ...selectNode(query, row.outbound), search: "", sort: "last" })}
                >
                  <span className="rule-text">{ruleDisplay}</span>
                  {row.isLeak && <span className="leak-tag">兜底</span>}
                </button>
              </td>
              <td>{row.chain || <span className="muted-dash">—</span>}</td>
              <td>
                <button
                  type="button"
                  className="node-link"
                  title={row.outbound}
                  onClick={() => navigate({ view: "logs", rule: ruleFilterKey, ...selectNode(query, row.outbound), search: "", sort: "last" })}
                >{row.outbound}</button>
              </td>
              <td>
                <div className="share-cell">
                  <b>{bytes(volume)}</b>
                  <span className="share-bar"><i style={{ width: `${share * 100}%` }} /></span>
                  <small>{percent(share)}</small>
                </div>
              </td>
              <td>{bytes(row.down)}</td>
              <td>{bytes(row.up)}</td>
              <td>{row.users}</td>
              <td>{row.sites}</td>
              <td>{row.hits.toLocaleString("zh-CN")}</td>
              <td>{dateLabel(row.last)}</td>
            </tr>;
          })}
        </tbody>
      </table></div>
      {!pending && !ruleRows.length && <div className="empty">当前筛选范围内暂无规则命中记录</div>}
    </section>

    <section className="panel unused-rules-panel">
      <div className="panel-heading unused-head">
        <div>
          <h2>零命中冗余规则审计<span>{unusedRules.length}</span></h2>
          <p className="panel-sub">
            {configuredCount > 0
              ? `Mihomo 当前共加载 ${configuredCount} 条配置规则，其中 ${unusedRules.length} 条在近 30 天内未观测到流量命中`
              : "对比 Mihomo 配置规则与历史命中记录，识别长期未命中的冗余规则"}
          </p>
        </div>
        <div className="unused-actions">
          <Button className="action" size="sm" isDisabled={loading} onPress={refresh}>
            <RefreshCw size={14} className={loading ? "spinning" : ""} />刷新
          </Button>
          <button
            type="button"
            className="action"
            aria-expanded={unusedOpen}
            onClick={() => setUnusedOpen(open => !open)}
          >
            {unusedOpen ? "收起列表" : `展开审计 (${unusedRules.length})`}
            {unusedOpen ? <ChevronUp size={15} /> : <ChevronDown size={15} />}
          </button>
        </div>
      </div>

      {error && <div className="notice" role="alert"><AlertTriangle size={16} />{error}</div>}

      {unusedOpen && <>
        {loading && !payload ? <div className="empty">正在拉取 Mihomo 规则集…</div> :
        !unusedRules.length ? <div className="empty">太棒了！当前未发现零命中冗余规则。</div> : <>
          <div className="unused-toolbar">
            <div className="search">
              <Search size={15} />
              <input
                maxLength={120}
                placeholder="筛选规则类型、匹配内容或目标策略"
                value={unusedSearch}
                onChange={event => setUnusedSearch(event.target.value)}
              />
              {!!unusedSearch && <button type="button" aria-label="清空" onClick={() => setUnusedSearch("")}><X size={14} /></button>}
            </div>
            <span className="unused-count">显示 {filteredUnused.length} / {unusedRules.length} 条</span>
          </div>
          <div className="table-wrap"><table>
            <thead>
              <tr>
                <th>规则类型</th>
                <th>匹配内容</th>
                <th>目标策略</th>
              </tr>
            </thead>
            <tbody>
              {filteredUnused.slice(0, 200).map((item, idx) => <tr key={`${item.type}-${item.payload}-${item.proxy}-${idx}`}>
                <td><span className="meta-pill">{item.type}</span></td>
                <td>{item.payload || <span className="muted-dash">—</span>}</td>
                <td>{item.proxy}</td>
              </tr>)}
            </tbody>
          </table></div>
          {filteredUnused.length > 200 && (
            <div className="unused-more">仅展示前 200 条，可使用上方搜索框缩小范围。</div>
          )}
        </>}
      </>}
    </section>
  </>;
}
