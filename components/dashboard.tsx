"use client";

import { Button } from "@heroui/react";
import {
  Activity,
  Bell,
  CalendarDays,
  Check,
  ChevronDown,
  ChevronRight,
  CircleAlert,
  Database,
  Download,
  Filter,
  Globe2,
  History,
  LayoutDashboard,
  Menu,
  Monitor,
  Moon,
  Network,
  RefreshCw,
  Settings2,
  ShieldAlert,
  Sun,
  Users,
  X,
} from "lucide-react";
import { useEffect, useEffectEvent, useRef, useState } from "react";
import { pages, parseQuery, ranges, type DashboardReport, type Query } from "@/lib/model";
import { ActiveFilters } from "./active-filters";
import { AlertsDigestView } from "./alerts-digest";
import { AliasesModal } from "./aliases-modal";
import { Modal } from "./confirm-dialog";
import { clearFilters, nextQuery, proxyOnly, selectNode, trafficFilter } from "./filters";
import { bytes, intervalLabel, localDay, percent } from "./format";
import { LiveView } from "./live";
import { NodesView, RulesView } from "./nodes-rules";
import { Ranking, Records } from "./records";
import { modes, Settings } from "./settings";
import { Heatmap, Metrics, Trend } from "./trend";
import { useDateLabel } from "./use-date-label";

const analyticsNav = [
  { view: "overview", icon: LayoutDashboard },
  { view: "live", icon: Activity },
  { view: "nodes", icon: Network },
  { view: "rules", icon: ShieldAlert },
  { view: "users", icon: Users },
  { view: "sites", icon: Globe2 },
  { view: "logs", icon: History },
] as const;

const opsNav = [
  { view: "alerts", icon: Bell },
  { view: "settings", icon: Settings2 },
] as const;

const themes = {
  system: { label: "跟随系统", icon: Monitor },
  light: { label: "浅色模式", icon: Sun },
  dark: { label: "深色模式", icon: Moon },
};

const SHARE_COLORS = ["#336dff", "#0dbca5", "#8a5af8", "#ff922f", "#e85d8a", "#4f9ef8"];

function serialize(query: Query, includeTz?: number) {
  const params = new URLSearchParams();
  for (const [key, value] of Object.entries(query)) {
    if (key === "tzOffset") continue;
    if (key === "group" && value === "host") continue;
    if (key === "page" && value === 1) continue;
    if (value) params.set(key, String(value));
  }
  if (includeTz !== undefined) {
    params.set("tzOffset", String(includeTz));
  } else if (query.tzOffset !== -480) {
    params.set("tzOffset", String(query.tzOffset));
  }
  return params.toString();
}

function Period({
  query,
  billingDay,
  mixedBillingDays,
  navigate,
}: {
  query: Query;
  billingDay?: number;
  mixedBillingDays?: boolean;
  navigate: (changes: Partial<Query>) => void;
}) {
  const dateLabel = useDateLabel();
  const [open, setOpen] = useState(false);
  const [sheet, setSheet] = useState(false);
  const [dates, setDates] = useState<{ start: string; end: string } | null>(null);
  const custom = dates !== null;
  const trigger = useRef<HTMLDivElement>(null);
  const [invalid, setInvalid] = useState(false);
  function close() {
    setOpen(false);
    trigger.current?.querySelector("button")?.focus({ preventScroll: true });
  }
  useEffect(() => {
    if (open && custom) trigger.current?.querySelector("input")?.focus({ preventScroll: true });
  }, [open, custom, sheet]);
  useEffect(() => {
    if (!open) return;
    const narrow = window.matchMedia("(max-width: 640px)");
    const changeLayout = () => setSheet(narrow.matches);
    narrow.addEventListener("change", changeLayout);
    return () => narrow.removeEventListener("change", changeLayout);
  }, [open]);
  useEffect(() => {
    if (!open || sheet) return;
    const dismiss = (event: PointerEvent) => {
      if (!trigger.current?.contains(event.target as Node)) setOpen(false);
    };
    const escape = (event: KeyboardEvent) => {
      if (event.key === "Escape") close();
    };
    document.addEventListener("pointerdown", dismiss);
    document.addEventListener("keydown", escape);
    return () => {
      document.removeEventListener("pointerdown", dismiss);
      document.removeEventListener("keydown", escape);
    };
  }, [open, sheet]);

  const options = open && (
    <div className="period-options panel" id="period-options">
      {sheet && (
        <div className="panel-heading">
          <h2 id="period-title">{custom ? "自定义日期" : "时间范围"}</h2>
          <button type="button" className="icon-btn" aria-label="关闭时间范围" onClick={close}>
            <X size={18} />
          </button>
        </div>
      )}
      {!custom ? (
        <>
          {(Object.keys(ranges) as Query["range"][]).map(range => (
            <button
              key={range}
              type="button"
              onClick={() => {
                navigate({ range, from: 0, to: 0 });
                close();
              }}
            >
              <span className="period-option-label">
                <span>{ranges[range]}</span>
                {range === "billing" && (mixedBillingDays || billingDay) ? (
                  <small className="period-sub">{mixedBillingDays ? "各实例分别计算" : `每月 ${billingDay} 日重置`}</small>
                ) : null}
              </span>
              {!query.from && range === query.range && <Check size={15} />}
            </button>
          ))}
          <button type="button" onClick={() => setDates({
            start: localDay(new Date(query.from ? query.from * 60000 : Date.now())),
            end: localDay(new Date(query.to ? (query.to - 1) * 60000 : Date.now())),
          })}>
            自定义日期
            <ChevronRight size={15} />
          </button>
        </>
      ) : (
        <form
          onSubmit={event => {
            event.preventDefault();
            const from = new Date(`${dates.start}T00:00`).getTime() / 60000;
            const end = new Date(`${dates.end}T00:00`);
            end.setDate(end.getDate() + 1);
            const to = Math.min(end.getTime() / 60000, Math.floor(Date.now() / 60000) + 1);
            if (!Number.isSafeInteger(from) || from <= 0 || !Number.isSafeInteger(to) || from >= to || to - from > 366 * 1440) {
              setInvalid(true);
              return;
            }
            navigate({ from, to, billingScope: false });
            close();
          }}
        >
          <label>
            开始日期
            <input
              required
              type="date"
              name="start"
              value={dates.start}
              onChange={event => setDates({ ...dates, start: event.target.value })}
              max={localDay(new Date())}
            />
          </label>
          <label>
            结束日期
            <input
              required
              type="date"
              name="end"
              value={dates.end}
              onChange={event => setDates({ ...dates, end: event.target.value })}
              max={localDay(new Date())}
            />
          </label>
          {invalid && <small role="alert">请选择有效日期，最长 366 天。</small>}
          <button type="button" className="action" onClick={close}>取消</button>
          <Button type="submit" className="primary">
            应用日期
          </Button>
        </form>
      )}
    </div>
  );
  return (
    <div className="period" ref={trigger}>
      <Button
        className="action date-control"
        aria-expanded={open}
        aria-controls={open ? "period-options" : undefined}
        onPress={() => {
          setSheet(window.matchMedia("(max-width: 640px)").matches);
          setOpen(!open);
          setDates(null);
          setInvalid(false);
        }}
      >
        <CalendarDays size={16} />
        <span>{query.from ? intervalLabel(query.from, query.to, dateLabel) : ranges[query.range]}</span>
        <ChevronDown size={15} />
      </Button>
      {open && sheet ? (
        <Modal labelledBy="period-title" onDismiss={close}>{options}</Modal>
      ) : options}
    </div>
  );
}

export function Dashboard({ initial, initialQuery }: { initial: DashboardReport; initialQuery: Query }) {
  const [query, setQuery] = useState(initialQuery);
  const [{ data, displayed }, setReport] = useState({ data: initial, displayed: initialQuery });
  const [clientTz, setClientTz] = useState<number>(initialQuery.tzOffset);
  const [refresh, setRefresh] = useState(0);
  const [paused, setPaused] = useState(false);
  const [updatedAt, setUpdatedAt] = useState(0);
  const dateLabel = useDateLabel();
  const [loading, setLoading] = useState(false);
  const [theme, setTheme] = useState<keyof typeof themes>("system");
  const ThemeIcon = themes[theme].icon;
  const [menu, setMenu] = useState(false);
  const [error, setError] = useState("");
  const [exportError, setExportError] = useState("");
  const [exporting, setExporting] = useState(false);
  const [aliasModal, setAliasModal] = useState<{ open: boolean; member?: string; aliasId?: string }>({
    open: false,
  });

  const downloadRequest = useRef<AbortController | null>(null);
  const { status, instances } = data;
  const isAll = query.instance === "all";
  const selected = isAll ? undefined : instances.find(item => item.id === query.instance);
  const switching = query.instance !== data.instance;
  const pending = query !== displayed;
  const isAnalytical =
    query.view === "overview" ||
    query.view === "nodes" ||
    query.view === "rules" ||
    query.view === "users" ||
    query.view === "sites" ||
    query.view === "logs";
  const unreadAlerts = data.unreadAlerts ?? 0;
  const canPoll = useEffectEvent(() => !paused && !document.hidden);
  const updatingRules = pending && !switching && query.view === "rules" && displayed.view === "rules";

  useEffect(() => {
    setExporting(false);
    setExportError("");
    setError("");
    return () => downloadRequest.current?.abort();
  }, [query]);

  useEffect(() => {
    setUpdatedAt(Date.now());
    const actualTz = new Date().getTimezoneOffset();
    if (actualTz !== initialQuery.tzOffset) {
      setClientTz(actualTz);
    }
    const preference = localStorage.getItem("theme");
    if (preference === "dark" || preference === "light") setTheme(preference);
    const back = () => {
      const next = parseQuery(new URLSearchParams(location.search));
      setQuery({ ...next, instance: next.instance || initial.instances[0].id });
    };
    window.addEventListener("popstate", back);
    return () => window.removeEventListener("popstate", back);
  }, [initial, initialQuery.tzOffset]);

  useEffect(() => {
    const controller = new AbortController();
    let busy = false;
    async function load(manual = false) {
      if (busy) return;
      busy = true;
      if (manual) setLoading(true);
      try {
        const result = await fetch(`/api/traffic?${serialize(query, clientTz)}`, {
          signal: controller.signal,
        });
        if (result.status === 404) {
          if (!controller.signal.aborted) setError("该采集实例已移除，请重新选择实例或返回首页。");
          return;
        }
        if (!result.ok) throw new Error();
        const next = await result.json();
        if (controller.signal.aborted || (!manual && !canPoll())) return;
        setReport({ data: next, displayed: query });
        setUpdatedAt(Date.now());
        setError("");
      } catch {
        if (!controller.signal.aborted) setError("暂时无法读取采集服务，请刷新重试。");
      } finally {
        if (!controller.signal.aborted) setLoading(false);
        busy = false;
      }
    }
    const tzChanged = clientTz !== initialQuery.tzOffset;
    let deferred: number | undefined;
    if (query !== initialQuery || refresh || tzChanged) {
      if (query.view === "rules" && query.search) deferred = window.setTimeout(() => void load(true), 180);
      else void load(true);
    }
    const timer = window.setInterval(() => {
      if (canPoll()) void load();
    }, 5000);
    return () => {
      controller.abort();
      clearTimeout(deferred);
      clearInterval(timer);
    };
  }, [query, refresh, initialQuery, clientTz]);

  function navigate(changes: Partial<Query>, replace = false) {
    const next = nextQuery(query, changes);
    const url = `?${serialize(next)}`;
    if (replace) window.history.replaceState(null, "", url);
    else window.history.pushState(null, "", url);
    setQuery(next);
    setMenu(false);
    if (query.view !== next.view) window.scrollTo(0, 0);
  }

  function switchInstance(instance: string) {
    if (query.instance !== instance) {
      navigate({ instance, ...clearFilters });
    }
  }

  function visit(view: Query["view"]) {
    navigate({
      view,
      search: "",
      user: "",
      host: "",
      rule: "",
      group: "host",
      compare: "",
      breakdown: "",
      direction: "",
      minBytes: 0,
      sort: view === "logs" ? "last" : "total",
    });
  }

  async function download() {
    if (pending || exporting || !isAnalytical) return;
    const controller = new AbortController();
    downloadRequest.current = controller;
    setExporting(true);
    setExportError("");
    try {
      const response = await fetch(`/api/traffic?${serialize(displayed, clientTz)}&export=csv`, {
        signal: controller.signal,
      });
      if (response.status === 413) {
        const message = await response.text();
        if (!controller.signal.aborted) setExportError(message);
        return;
      }
      if (!response.ok) throw new Error();
      const blob = await response.blob();
      if (controller.signal.aborted) return;
      const link = document.createElement("a");
      link.href = URL.createObjectURL(blob);
      link.download =
        response.headers.get("content-disposition")?.match(/filename="([^"]+)"/)?.[1] || "mihomo.csv";
      link.click();
      setTimeout(() => URL.revokeObjectURL(link.href), 1000);
    } catch {
      if (!controller.signal.aborted) setExportError("导出失败，请稍后重试。");
    } finally {
      if (!controller.signal.aborted) setExporting(false);
    }
  }

  const allLiveMode = instances.some(item => item.mode === "live")
    ? "live"
    : instances.some(item => item.mode === "connecting")
      ? "connecting"
      : instances.every(item => item.mode === "demo")
        ? "demo"
        : "offline";

  const props = { data, query: displayed, navigate };
  const instanceShares = data.instance === "all" && data.instanceShares?.length ? data.instanceShares : null;
  const totalShareBytes = instanceShares
    ? instanceShares.reduce((sum, item) => sum + item.down + item.up, 0)
    : 0;

  return (
    <div className={`app-shell${menu ? " menu-open" : ""}`} data-theme={theme}>
      {menu && <button className="backdrop" aria-label="关闭导航" onClick={() => setMenu(false)} />}
      <aside>
        <div className="brand">
          <img src="/icon.svg" alt="" width={39} height={39} />
          <div>
            Mihomo<small>COLLECTOR</small>
          </div>
          <button className="mobile-menu" aria-label="收起菜单" onClick={() => setMenu(false)}>
            <X size={20} />
          </button>
        </div>

        <nav aria-label="主要导航">
          <div className="nav-label">数据分析</div>
          {analyticsNav.map(({ view, icon: Icon }) => (
            <Button
              key={view}
              variant="ghost"
              className="nav-item"
              aria-current={view === query.view ? "page" : undefined}
              onPress={() => visit(view)}
            >
              <Icon size={19} />
              <span>{pages[view]}</span>
            </Button>
          ))}

          <div className="nav-label system">运维管理</div>
          {opsNav.map(({ view, icon: Icon }) => (
            <Button
              key={view}
              variant="ghost"
              className="nav-item"
              aria-current={view === query.view ? "page" : undefined}
              onPress={() => visit(view)}
            >
              <Icon size={19} />
              <span>{pages[view]}</span>
              {view === "alerts" && unreadAlerts > 0 && (
                <span className="nav-badge" aria-label={`${unreadAlerts} 条未读告警`}>
                  {unreadAlerts > 99 ? "99+" : unreadAlerts}
                </span>
              )}
            </Button>
          ))}
        </nav>

        <div className="sidebar-end">
          <button className="source" onClick={() => visit("settings")}>
            <span>
              <Database size={16} />
              数据源
              <ChevronRight size={15} />
            </span>
            <strong>
              <i className={`dot ${isAll ? allLiveMode : selected?.mode || ""}`} />
              {isAll ? "全部实例" : selected ? modes[selected.mode] : "实例不存在"}
            </strong>
            <small>
              {isAll
                ? `已汇总 ${instances.length} 个采集实例`
                : status.mode === "demo"
                  ? "配置 Mihomo 控制器"
                  : selected?.name}
            </small>
          </button>

          <label className="theme-switch select-control">
            <ThemeIcon size={18} />
            外观
            <select
              aria-label="外观"
              value={theme}
              onChange={event => {
                const value = event.target.value as keyof typeof themes;
                setTheme(value);
                localStorage.setItem("theme", value);
              }}
            >
              {Object.entries(themes).map(([key, option]) => (
                <option key={key} value={key}>
                  {option.label}
                </option>
              ))}
            </select>
            <ChevronDown size={14} />
          </label>
        </div>
      </aside>

      <main>
        <div className="workspace">
          <header>
            <div className="title-line">
              <button className="mobile-menu" aria-label="打开菜单" onClick={() => setMenu(true)}>
                <Menu size={22} />
              </button>
              <h1>{pages[query.view]}</h1>
              {status.mode === "demo" && (
                <button className="demo-label" onClick={() => visit("settings")}>
                  演示数据
                </button>
              )}
              {instances.length > 1 && (
                <label
                  className="action instance-filter select-control"
                  title={isAll ? "全部实例汇总" : selected?.name}
                >
                  <Database size={16} />
                  <select
                    aria-label="选择采集实例"
                    value={query.instance}
                    onChange={event => switchInstance(event.target.value)}
                  >
                    <option value="all">全部实例汇总</option>
                    {instances.map(item => (
                      <option key={item.id} value={item.id}>
                        {item.name}
                      </option>
                    ))}
                  </select>
                  <ChevronDown size={15} />
                </label>
              )}
            </div>

            {isAnalytical && (
              <div className="tools">
                <button
                  className="auto-refresh"
                  aria-pressed={!paused}
                  aria-label={paused ? "恢复自动刷新" : "暂停自动刷新"}
                  title={paused ? "恢复自动刷新" : "暂停自动刷新"}
                  onClick={() => {
                    if (paused) setRefresh(value => value + 1);
                    setPaused(value => !value);
                  }}
                >
                  <i className={`dot ${paused ? "paused" : "live"}`} />
                  {paused ? "恢复刷新" : "自动刷新"}
                </button>

                <button
                  type="button"
                  className="action proxy-toggle"
                  aria-pressed={proxyOnly(query)}
                  title="排除全部直连流量，保留其他节点的排除条件"
                  onClick={() => navigate(trafficFilter(query, "proxy", true))}
                >
                  <Filter size={15} />
                  <span>仅代理</span>
                </button>

                <label
                  className="action node-filter select-control"
                  data-active={Boolean(query.node)}
                  title={query.node || "全部节点"}
                >
                  <Network size={16} />
                  <select
                    aria-label="按节点筛选"
                    value={query.node}
                    onChange={event => navigate(selectNode(query, event.target.value))}
                  >
                    <option value="">全部节点</option>
                    {query.node && (pending || !data.nodes.includes(query.node)) && (
                      <option value={query.node}>
                        {query.node}
                        {!pending && "（暂无记录）"}
                      </option>
                    )}
                    {!pending &&
                      data.nodes.map(node => (
                        <option key={node} value={node}>
                          {node === "—" ? "未知节点" : node}
                        </option>
                      ))}
                  </select>
                  <ChevronDown size={15} />
                </label>

                <Period query={query} billingDay={data.billingDay} mixedBillingDays={data.mixedBillingDays} navigate={navigate} />

                <Button
                  isIconOnly
                  className="action refresh"
                  aria-label="刷新数据"
                  onPress={() => setRefresh(value => value + 1)}
                >
                  <RefreshCw className={loading ? "spinning" : ""} size={16} />
                </Button>

                <Button
                  className="action export"
                  isDisabled={pending || exporting}
                  onPress={download}
                  aria-label="导出数据"
                >
                  <Download size={16} />
                  <span>{exporting ? "正在导出…" : "导出数据"}</span>
                </Button>
              </div>
            )}
          </header>

          {isAnalytical && paused && (
            <p className="refresh-status" role="status">
              自动刷新已暂停{updatedAt > 0 && ` · 上次更新 ${dateLabel(updatedAt, "seconds")}`}
            </p>
          )}
          {isAnalytical && data.mixedBillingDays && query.range === "billing" && (!query.from || query.billingScope) && (
            <p className="panel-sub">各实例的账单日不同。仅汇总各自本账期内的流量，趋势按统一时间间隔展示。</p>
          )}
          {isAnalytical && <ActiveFilters query={query} navigate={navigate} />}

          {(error || exportError || (!switching && status.problem)) && (
            <div className="notice" role="alert">
              <CircleAlert size={18} />
              {error || exportError || `${status.problem} 采集器将自动重试。`}
              {exportError && (
                <button onClick={() => setExportError("")} aria-label="关闭提示">
                  <X size={16} />
                </button>
              )}
            </div>
          )}

          {displayed.view === "rules" && (!pending || (updatingRules && !error)) ? (
            <RulesView data={data} query={query} navigate={navigate} pending={pending} />
          ) : pending ? (
            error ? (
              <button
                className="action"
                onClick={() => {
                  setError("");
                  setRefresh(value => value + 1);
                }}
              >
                重新加载
              </button>
            ) : (
              <p className="empty" role="status">
                {switching ? "正在切换实例…" : "正在加载数据…"}
              </p>
            )
          ) : displayed.view === "settings" ? (
            <Settings
              data={data}
              switchInstance={switchInstance}
              onOpenAliases={() => setAliasModal({ open: true })}
            />
          ) : displayed.view === "live" ? (
            <LiveView data={data} query={displayed} navigate={navigate} />
          ) : displayed.view === "alerts" ? (
            <AlertsDigestView
              data={data}
              query={displayed}
              onUnreadChange={() => setRefresh(value => value + 1)}
            />
          ) : displayed.view === "nodes" ? (
            <NodesView data={data} query={displayed} navigate={navigate} />
          ) : displayed.view === "overview" ? (
            <>
              <Metrics {...props} />
              {instanceShares && (
                <section className="panel instance-shares">
                  <div className="panel-heading">
                    <h2>多实例流量占比</h2>
                    <span className="panel-sub">点击任意实例下钻查看独立数据</span>
                  </div>
                  <div className="shares-bar" aria-label="各实例流量占比">
                    {instanceShares.map((share, index) => {
                      const ratio = totalShareBytes > 0 ? (share.down + share.up) / totalShareBytes : 0;
                      return (
                        <button
                          key={share.id}
                          type="button"
                          className="shares-segment"
                          style={{
                            width: `${Math.max(2, ratio * 100)}%`,
                            background: SHARE_COLORS[index % SHARE_COLORS.length],
                          }}
                          title={`${share.name}: ${bytes(share.down + share.up)} (${percent(ratio)})`}
                          onClick={() => switchInstance(share.id)}
                        />
                      );
                    })}
                  </div>
                  <div className="shares-legend">
                    {instanceShares.map((share, index) => {
                      const total = share.down + share.up;
                      const ratio = totalShareBytes > 0 ? total / totalShareBytes : 0;
                      return (
                        <button
                          key={share.id}
                          type="button"
                          className="share-chip"
                          onClick={() => switchInstance(share.id)}
                        >
                          <i style={{ background: SHARE_COLORS[index % SHARE_COLORS.length] }} />
                          <strong>{share.name}</strong>
                          <span>{bytes(total)}</span>
                          <small>{percent(ratio)} · {share.users} 用户</small>
                        </button>
                      );
                    })}
                  </div>
                </section>
              )}
              <Trend data={data} query={displayed} navigate={navigate} />
              <Heatmap data={data} query={displayed} navigate={navigate} />
              <div className="rankings">
                <Ranking {...props} kind="users" />
                <Ranking {...props} kind="sites" />
              </div>
            </>
          ) : (
            <Records
              {...props}
              onEditAlias={(member, aliasId) => setAliasModal({ open: true, member, aliasId })}
            />
          )}
        </div>
      </main>

      <AliasesModal
        open={aliasModal.open}
        initialMember={aliasModal.member}
        initialAliasId={aliasModal.aliasId}
        instance={query.instance}
        onClose={() => setAliasModal({ open: false })}
        onSaved={() => setRefresh(value => value + 1)}
      />
    </div>
  );
}
