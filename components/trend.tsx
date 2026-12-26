import { Button, Card } from "@heroui/react";
import {
  AlertTriangle,
  ArrowDownRight,
  ArrowDownToLine,
  ArrowLeftRight,
  ArrowUpFromLine,
  ArrowUpRight,
  Flame,
  Maximize2,
  Minimize2,
  RotateCcw,
  ShieldCheck,
  Users,
  X,
} from "lucide-react";
import { useEffect, useId, useMemo, useRef, useState } from "react";
import type { DashboardReport, Query, Totals } from "@/lib/model";
import { trafficFilter } from "./filters";
import { amount, bytes, percent, trendTicks, units } from "./format";
import { DAYS, HOURS, nextHeatCell, trendDimension, trendDrilldown, trendLabel } from "./trend-interactions";
import { useDateLabel } from "./use-date-label";
import "./trend.css";

const SERIES_COLORS = ["#336dff", "#0dbca5", "#8a5af8", "#ff922f", "#e85d8a", "#4f9ef8"] as const;
const TREND_TITLES = { "": "流量趋势", users: "用户流量趋势", sites: "网站流量趋势", nodes: "节点流量趋势" };

function curve(values: number[], width: number, height: number, max: number) {
  if (values.length <= 1) {
    const y = height * (1 - (values[0] ?? 0) / max);
    return `M0 ${y} L${width} ${y}`;
  }
  const gap = width / (values.length - 1);
  const vertical = values.map(value => height * (1 - value / max));
  let line = `M0 ${vertical[0]}`;
  for (let index = 1; index < vertical.length; index++) {
    const before = vertical[index - 1];
    const after = vertical[index];
    const start = (index - 1) * gap;
    line += ` C${start + gap * 0.38} ${before},${start + gap * 0.62} ${after},${index * gap} ${after}`;
  }
  return line;
}

function reverseCurve(values: number[], width: number, height: number, max: number) {
  if (values.length <= 1) {
    const y = height * (1 - (values[0] ?? 0) / max);
    return `L${width} ${y} L0 ${y}`;
  }
  const gap = width / (values.length - 1);
  const vertical = values.map(value => height * (1 - value / max));
  const last = vertical.length - 1;
  let line = `L${width} ${vertical[last]}`;
  for (let index = last; index >= 1; index--) {
    const before = vertical[index - 1];
    const after = vertical[index];
    const start = (index - 1) * gap;
    line += ` C${start + gap * 0.62} ${after},${start + gap * 0.38} ${before},${start} ${before}`;
  }
  return line;
}

function Wave({ values, width, height, color, max, mini = false }: {
  values: number[]; width: number; height: number; color: string; max: number; mini?: boolean;
}) {
  const gradient = useId();
  const line = curve(values, width, height, max);
  return <>
    <defs>
      <linearGradient id={gradient} x1="0" x2="0" y1="0" y2="1">
        <stop stopColor={color} stopOpacity={mini ? 0.22 : 0.27} />
        <stop offset="1" stopColor={color} stopOpacity={mini ? 0.01 : 0.02} />
      </linearGradient>
    </defs>
    <path d={`${line} L${width} ${height}H0Z`} fill={`url(#${gradient})`} />
    <path d={line} stroke={color} fill="none" strokeWidth={mini ? 1.8 : 2.4} strokeLinecap="round" vectorEffect="non-scaling-stroke" />
  </>;
}

function StackedBand({ upper, lower, width, height, color, max }: {
  upper: number[]; lower: number[] | null; width: number; height: number; color: string; max: number;
}) {
  const gradient = useId();
  const topLine = curve(upper, width, height, max);
  const area = lower
    ? `${topLine} ${reverseCurve(lower, width, height, max)} Z`
    : `${topLine} L${width} ${height} H0 Z`;
  return <>
    <defs>
      <linearGradient id={gradient} x1="0" x2="0" y1="0" y2="1">
        <stop stopColor={color} stopOpacity={0.34} />
        <stop offset="1" stopColor={color} stopOpacity={0.12} />
      </linearGradient>
    </defs>
    <path d={area} fill={`url(#${gradient})`} />
    <path d={topLine} stroke={color} fill="none" strokeWidth={2} strokeLinecap="round" vectorEffect="non-scaling-stroke" />
  </>;
}

const cards = [
  { title: "总流量", icon: ArrowLeftRight, color: "purple", value: (row: Totals) => row.down + row.up },
  { title: "下载流量", icon: ArrowDownToLine, color: "blue", value: (row: Totals) => row.down },
  { title: "上传流量", icon: ArrowUpFromLine, color: "cyan", value: (row: Totals) => row.up },
  { title: "活跃用户", icon: Users, color: "orange", value: (row: Totals) => row.users },
];

export function Metrics({ data, query, navigate }: {
  data: DashboardReport;
  query: Query;
  navigate?: (changes: Partial<Query>) => void;
}) {
  const hasSplit = data.directBytes !== undefined || data.proxyBytes !== undefined;
  const direct = data.directBytes ?? 0;
  const proxy = data.proxyBytes ?? 0;
  const splitTotal = direct + proxy;
  const proxyRatio = splitTotal > 0 ? proxy / splitTotal : 0;
  const directRatio = splitTotal > 0 ? direct / splitTotal : 0;
  const coverage = data.coverage;
  const coverageLevel = !coverage ? "ok" : coverage.ratio >= 0.9 ? "ok" : coverage.ratio >= 0.7 ? "warn" : "low";
  const leakCount = data.leakCount ?? 0;
  const leakBytes = data.leakBytes ?? 0;
  const showStrip = hasSplit || Boolean(coverage) || leakCount > 0;

  return <div className="metrics-section">
    <div className="metrics">
      {cards.map(({ title, icon: Icon, color, value }) => {
        const current = value(data.current);
        const previous = value(data.previous);
        const change = previous ? (current / previous - 1) * 100 : null;
        const [number, unit] = color === "orange" ? [current.toLocaleString("zh-CN"), "人"] : amount(current);
        const raw = data.points.map(point => value({ ...point, hits: 0, sites: 0 }));
        const group = Math.max(1, Math.round(raw.length / 24));
        const series = raw.length
          ? raw.filter((_, index) => index % group === 0).map((_, index) =>
              Math.max(...raw.slice(index * group, (index + 1) * group)))
          : [0];
        const minimum = Math.min(...series) * 0.88;
        const values = series.map(item => item - minimum);
        return <Card key={color} className={`panel metric ${color}`}>
          <div className="metric-label"><span><Icon size={18} strokeWidth={2.15} /></span>{title}</div>
          <div className="metric-value">{number}<small>{unit}</small></div>
          <div className="change">
            {change === null ? "暂无上期数据" : <><span className={change < 0 ? "decrease" : "increase"}>
              {change < 0 ? <ArrowDownRight size={14} /> : <ArrowUpRight size={14} />}{Math.abs(change).toFixed(1)}%
            </span>较上期</>}
          </div>
          <svg className="sparkline" viewBox="-2 -2 106 44" preserveAspectRatio="none" aria-hidden>
            <Wave values={values} width={102} height={41} color="var(--tone)" max={Math.max(...values, 1)} mini />
          </svg>
        </Card>;
      })}
    </div>

    {showStrip && <div className="panel metrics-strip">
      {hasSplit && <div className="split-summary">
        <button
          type="button"
          className="split-stat proxy"
          disabled={!navigate}
          title="点击仅看代理流量"
          onClick={() => navigate?.(trafficFilter(query, "proxy"))}
        >
          <i className="split-dot proxy" />
          <span>代理</span>
          <b>{percent(proxyRatio)}</b>
          <small>{bytes(proxy)}</small>
        </button>
        <button
          type="button"
          className="split-bar"
          disabled={!navigate}
          title={`代理 ${percent(proxyRatio)} / 直连 ${percent(directRatio)} · 点击查看节点分流`}
          aria-label={`代理占比 ${percent(proxyRatio)}，直连占比 ${percent(directRatio)}`}
          onClick={() => navigate?.({ view: "nodes" })}
        >
          <i className="split-proxy" style={{ width: `${proxyRatio * 100}%` }} />
          <i className="split-direct" style={{ width: `${directRatio * 100}%` }} />
        </button>
        <button
          type="button"
          className="split-stat direct"
          disabled={!navigate}
          title="点击仅看直连流量"
          onClick={() => navigate?.(trafficFilter(query, "direct"))}
        >
          <i className="split-dot direct" />
          <span>直连</span>
          <b>{percent(directRatio)}</b>
          <small>{bytes(direct)}</small>
        </button>
      </div>}

      <div className="strip-badges">
        {coverage && <span
          className="coverage-badge"
          data-level={coverageLevel}
          title={`核心总流量 ${bytes(coverage.coreBytes)} · 已归属连接明细 ${bytes(coverage.activityBytes)} · 未归属 ${bytes(coverage.unattributedBytes)}（采样间隔内结束的短连接仅计入核心总量）`}
        >
          <ShieldCheck size={14} />
          覆盖率 {percent(coverage.ratio)}
        </span>}

        {leakCount > 0 && <button
          type="button"
          className="leak-pill"
          disabled={!navigate}
          title="存在 MATCH 兜底规则误走代理的流量，点击前往规则诊断"
          onClick={() => navigate?.({ view: "rules" })}
        >
          <AlertTriangle size={14} />
          规则兜底 {leakCount} 处 · {bytes(leakBytes)}
        </button>}
      </div>
    </div>}
  </div>;
}

const defaultSeries = [
  { key: "down", name: "下载", color: "var(--blue)" },
  { key: "up", name: "上传", color: "var(--teal)" },
] as const;

const breakdownOptions: Array<{ key: Query["breakdown"]; label: string }> = [
  { key: "", label: "上下行" },
  { key: "nodes", label: "按节点" },
  { key: "users", label: "按用户" },
  { key: "sites", label: "按网站" },
];

function axisCeiling(value: number) {
  const scale = 10 ** Math.floor(Math.log10(value || 1));
  return ([1, 1.25, 1.5, 2, 2.5, 3, 4, 5, 6, 8, 10].find(step => step * scale >= value) ?? 10) * scale;
}

type DragState = { startX: number; currentX: number };

export function Trend({ data, query, navigate }: {
  data: DashboardReport;
  query?: Query;
  navigate?: (changes: Partial<Query>) => void;
}) {
  const dateLabel = useDateLabel();
  const [rate, setRate] = useState(false);
  const [hiddenKeys, setHiddenKeys] = useState<string[]>([]);
  const [focus, setFocus] = useState<number | null>(null);
  const [large, setLarge] = useState(false);
  const [drag, setDrag] = useState<DragState | null>(null);
  const plot = useRef<HTMLDivElement>(null);
  const [size, setSize] = useState({ width: 970, height: 220 });

  const { points, step, end } = data;
  const hasMultiSeries = Boolean(data.series && data.series.length > 0);
  const isCompare = Boolean(query?.compare);
  const dimension = trendDimension(query);
  const seriesSignature = hasMultiSeries
    ? data.series!.map(item => item.key).join("\0")
    : "down\0up";

  useEffect(() => {
    setHiddenKeys([]);
  }, [seriesSignature]);

  useEffect(() => {
    const element = plot.current;
    if (!element) return;
    const observer = new ResizeObserver(([entry]) => {
      if (entry.contentRect.width > 0) {
        setSize({ width: entry.contentRect.width, height: entry.contentRect.height });
      }
    });
    observer.observe(element);
    return () => observer.disconnect();
  }, [points.length]);

  useEffect(() => {
    if (!large) return;
    const escape = (event: KeyboardEvent) => { if (event.key === "Escape") setLarge(false); };
    document.addEventListener("keydown", escape);
    return () => document.removeEventListener("keydown", escape);
  }, [large]);

  const { width, height } = size;
  const last = Math.max(0, points.length - 1);
  const active = focus === null || !points.length ? null : Math.min(focus, last);
  const suffix = rate ? "/s" : "";

  const bucketSeconds = useMemo(
    () => points.map(point => Math.max(1, Math.min(end - point.minute, step) * 60)),
    [points, end, step],
  );

  const legendItems = useMemo(() => {
    if (hasMultiSeries) {
      return data.series!.map((item, index) => ({
        key: item.key,
        name: trendLabel(dimension, item),
        color: SERIES_COLORS[index % SERIES_COLORS.length],
        values: points.map((_, idx) => (item.values[idx] ?? 0) / (rate ? bucketSeconds[idx] : 1)),
      }));
    }
    return defaultSeries.map(item => ({
      key: item.key,
      name: item.name,
      color: item.color,
      values: points.map((point, idx) => point[item.key] / (rate ? bucketSeconds[idx] : 1)),
    }));
  }, [hasMultiSeries, data.series, dimension, points, rate, bucketSeconds]);

  const visibleLines = useMemo(
    () => legendItems.filter(item => !hiddenKeys.includes(item.key)),
    [legendItems, hiddenKeys],
  );

  const stacked = hasMultiSeries && !isCompare;

  const stackedCumulative = useMemo(() => {
    if (!stacked) return [] as number[][];
    const layers: number[][] = [];
    for (let s = 0; s < visibleLines.length; s++) {
      const prev = s > 0 ? layers[s - 1] : null;
      const cur = visibleLines[s].values.map((val, idx) => (prev ? prev[idx] : 0) + val);
      layers.push(cur);
    }
    return layers;
  }, [stacked, visibleLines]);

  const max = useMemo(() => {
    if (!visibleLines.length || !points.length) return 1;
    if (stacked && stackedCumulative.length) {
      return axisCeiling(Math.max(1, ...stackedCumulative[stackedCumulative.length - 1]));
    }
    return axisCeiling(Math.max(1, ...visibleLines.flatMap(line => line.values)));
  }, [visibleLines, points.length, stacked, stackedCumulative]);

  const power = Math.min(units.length - 1, Math.floor(Math.log10(max) / 3));
  const tickCount = width < 450 ? 4 : width < 820 ? 6 : 8;
  const span = points.length ? end - points[0].minute : 0;
  const ratio = active === null || last === 0 ? 0 : active / last;
  const label = step >= 1440 ? `${step / 1440} 天` : step >= 60 ? `${step / 60} 小时` : `${step} 分钟`;

  const toggleSeries = (key: string) => {
    setHiddenKeys(prev => {
      if (prev.includes(key)) return prev.filter(item => item !== key);
      if (legendItems.length - prev.length <= 1) return prev;
      return [...prev, key];
    });
  };

  const clampX = (clientX: number, rect: DOMRect) => Math.max(0, Math.min(width, clientX - rect.left));
  const indexFromX = (x: number) => (last === 0 ? 0 : Math.max(0, Math.min(last, Math.round(x / Math.max(1, width) * last))));

  function drill(index: number) {
    const point = points[index];
    if (!navigate || !point) return;
    setLarge(false);
    navigate(trendDrilldown(query, point.minute, step, end));
  }

  const dragging = Boolean(drag && Math.abs(drag.currentX - drag.startX) > 4);
  const selection = useMemo(() => {
    if (!drag || !points.length) return null;
    const leftPx = Math.min(drag.startX, drag.currentX);
    const rightPx = Math.max(drag.startX, drag.currentX);
    const startIdx = last === 0 ? 0 : Math.max(0, Math.min(last, Math.floor(leftPx / Math.max(1, width) * last)));
    const endIdx = last === 0 ? 0 : Math.max(startIdx, Math.min(last, Math.ceil(rightPx / Math.max(1, width) * last)));
    const startMin = points[startIdx].minute;
    const endMin = Math.min(end, points[endIdx].minute + step);
    return { leftPx, rightPx, startMin, endMin };
  }, [drag, points, last, width, end, step]);

  const activeTotal = active !== null && visibleLines.length > 1 && stacked
    ? visibleLines.reduce((sum, line) => sum + (line.values[active] ?? 0), 0)
    : null;

  return <section className={`panel trend${large ? " enlarged" : ""}`}>
    <div className="panel-heading trend-head">
      <div className="trend-title">
        <h2>{TREND_TITLES[dimension]}</h2>
        {isCompare && navigate && <button
          type="button"
          className="trend-reset"
          onClick={() => navigate({ compare: "", breakdown: "" })}
        >
          <X size={13} />退出对比
        </button>}
        {Boolean(query?.from) && navigate && <button
          type="button"
          className="trend-reset"
          onClick={() => navigate({ from: 0, to: 0 })}
        >
          <RotateCcw size={13} />重置缩放
        </button>}
      </div>

      {navigate && !isCompare && <div className="segments breakdown-segments" role="group" aria-label="趋势维度">
        {breakdownOptions.map(option => <button
          key={option.key || "default"}
          type="button"
          aria-pressed={(query?.breakdown ?? "") === option.key}
          onClick={() => navigate({ breakdown: option.key })}
        >{option.label}</button>)}
      </div>}

      <div className="legend">
        {legendItems.map(({ key, color, name }) => <button
          key={key}
          type="button"
          title={name}
          aria-pressed={!hiddenKeys.includes(key)}
          onClick={() => toggleSeries(key)}
        >
          <i style={{ background: color }} /><span>{name}</span>
        </button>)}
      </div>

      <div className="segments">
        <button type="button" aria-pressed={!rate} onClick={() => setRate(false)}>流量</button>
        <button type="button" aria-pressed={rate} onClick={() => setRate(true)}>速率</button>
      </div>

      <Button isIconOnly variant="ghost" className="expand" aria-label={large ? "退出放大" : "放大图表"} onPress={() => setLarge(!large)}>
        {large ? <Minimize2 size={17} /> : <Maximize2 size={17} />}
      </Button>
    </div>

    {!points.length ? <div className="empty">此时间段内暂无趋势数据</div> :
    <div
      className={`plot${dragging ? " dragging" : ""}`}
      ref={plot}
      tabIndex={0}
      role="group"
      aria-label={`每 ${label}${rate ? "平均速率" : "流量"}，按左右键浏览${navigate ? "，回车或点击查看明细，拖拽框选缩放" : ""}`}
      onFocus={event => {
        if (event.currentTarget.matches(":focus-visible")) setFocus(current => current ?? 0);
      }}
      onPointerDown={event => {
        if (!navigate || event.button !== 0) return;
        const rect = event.currentTarget.getBoundingClientRect();
        const x = clampX(event.clientX, rect);
        try { event.currentTarget.setPointerCapture(event.pointerId); } catch {}
        setDrag({ startX: x, currentX: x });
      }}
      onPointerMove={event => {
        const rect = event.currentTarget.getBoundingClientRect();
        const x = clampX(event.clientX, rect);
        setFocus(indexFromX(x));
        if (drag) setDrag({ startX: drag.startX, currentX: x });
      }}
      onPointerUp={event => {
        if (!drag) return;
        try { event.currentTarget.releasePointerCapture(event.pointerId); } catch {}
        const rect = event.currentTarget.getBoundingClientRect();
        const endX = clampX(event.clientX, rect);
        const delta = Math.abs(endX - drag.startX);
        const startX = drag.startX;
        setDrag(null);
        if (!navigate || !points.length) return;
        if (delta > 10) {
          const leftPx = Math.min(startX, endX);
          const rightPx = Math.max(startX, endX);
          const startIdx = last === 0 ? 0 : Math.max(0, Math.min(last, Math.floor(leftPx / Math.max(1, width) * last)));
          const endIdx = last === 0 ? 0 : Math.max(startIdx, Math.min(last, Math.ceil(rightPx / Math.max(1, width) * last)));
          const startMin = points[startIdx].minute;
          const endMin = Math.min(end, points[endIdx].minute + step);
          if (endMin > startMin) navigate({ from: startMin, to: endMin });
        } else {
          drill(indexFromX(startX));
        }
      }}
      onPointerCancel={() => setDrag(null)}
      onPointerLeave={() => { if (!drag) setFocus(null); }}
      onBlur={() => { if (!drag) setFocus(null); }}
      onKeyDown={event => {
        if (event.key === "ArrowRight" || event.key === "ArrowLeft") {
          event.preventDefault();
          setFocus(Math.min(last, Math.max(0, (active ?? 0) + (event.key === "ArrowRight" ? 1 : -1))));
        }
        if (event.key === "Enter" && active !== null && navigate) {
          event.preventDefault();
          drill(active);
        }
        if (event.key === "Escape") {
          setDrag(null);
          setFocus(null);
        }
      }}
    >
      {[0, 1, 2, 3, 4, 5].map(tick => <div className="grid-line" key={tick} style={{ bottom: `${tick * 20}%` }}>
        <span>{tick ? `${Number((max / 1000 ** power * tick / 5).toFixed(3))} ${units[power]}${suffix}` : "0"}</span>
      </div>)}

      <svg width="100%" height="100%" viewBox={`0 0 ${width} ${height}`} preserveAspectRatio="none" aria-hidden>
        {stacked
          ? visibleLines.map((line, index) => <StackedBand
              key={line.key}
              upper={stackedCumulative[index]}
              lower={index > 0 ? stackedCumulative[index - 1] : null}
              color={line.color}
              width={width}
              height={height}
              max={max}
            />)
          : visibleLines.map(line => <Wave
              key={line.key}
              values={line.values}
              color={line.color}
              width={width}
              height={height}
              max={max}
            />)}
        {active !== null && !dragging && <>
          <line x1={ratio * width} x2={ratio * width} y1={0} y2={height} stroke="var(--muted-text)" strokeDasharray="4 4" />
          {visibleLines.map((line, index) => {
            const yVal = stacked ? stackedCumulative[index][active] : line.values[active];
            return <circle
              key={line.key}
              cx={ratio * width}
              cy={height * (1 - yVal / max)}
              r={4.5}
              fill={line.color}
              stroke="white"
              strokeWidth={2.2}
            />;
          })}
        </>}
      </svg>

      {dragging && selection && <div
        className="drag-selection"
        style={{ left: `${selection.leftPx}px`, width: `${Math.max(2, selection.rightPx - selection.leftPx)}px` }}
      >
        <span className="drag-preview">
          {dateLabel(selection.startMin * 60000, span > 1440 ? "both" : "time")} – {dateLabel(selection.endMin * 60000, span > 1440 ? "both" : "time")}
        </span>
      </div>}

      {trendTicks(points.length, tickCount).map(({ index, position }) => {
        const time = points[index].minute * 60000;
        return <span className="axis-time" key={index} style={{ left: `${position * 100}%`, transform: `translateX(-${position * 100}%)` }}>
          {dateLabel(time, span > 1440 ? "date" : "time")}
        </span>;
      })}

      {active !== null && !dragging && <div
        role="status"
        className="plot-tip"
        style={{ left: Math.max(-35, Math.min(width - 196, width * ratio + (ratio > 0.62 ? -212 : 16))) }}
      >
        <strong>{dateLabel(points[active].minute * 60000)}</strong>
        <small>每 {label}{rate && "平均"}</small>
        {visibleLines.map(line => <div key={line.key}>
          <i style={{ background: line.color }} />
          <span className="tip-name">{hasMultiSeries && dimension === "users" ? line.key : line.name}</span>
          <b>{bytes(line.values[active])}{suffix}</b>
        </div>)}
        {activeTotal !== null && <div className="tip-total">
          <span>合计</span>
          <b>{bytes(activeTotal)}{suffix}</b>
        </div>}
        {navigate && <p className="plot-hint">点击或回车查看明细 · 拖拽缩放</p>}
      </div>}
    </div>}
  </section>;
}

type HeatMetric = "total" | "down" | "up";

const pad2 = (value: number) => String(value).padStart(2, "0");

export function Heatmap({ data }: {
  data: DashboardReport;
  query?: Query;
  navigate?: (changes: Partial<Query>) => void;
}) {
  const [metric, setMetric] = useState<HeatMetric>("total");
  const [selected, setSelected] = useState<number | null>(null);
  const [preview, setPreview] = useState<number | null>(null);
  const cellRefs = useRef<(HTMLButtonElement | null)[]>([]);
  const noteId = useId();
  const cells = data.heatmap;

  const { matrix, maxVal, peak, trough } = useMemo(() => {
    const grid = DAYS.map(() => HOURS.map(() => ({ down: 0, up: 0, total: 0 })));
    if (cells) {
      for (const cell of cells) {
        if (cell.day >= 0 && cell.day < DAYS.length && cell.hour >= 0 && cell.hour < HOURS.length) {
          grid[cell.day][cell.hour] = {
            down: cell.down,
            up: cell.up,
            total: cell.down + cell.up,
          };
        }
      }
    }
    let bestMax = 0;
    let bestPeak: { day: number; hour: number; value: number } | null = null;
    let bestTrough: { day: number; hour: number; value: number } | null = null;
    for (let day = 0; day < DAYS.length; day++) {
      for (const hour of HOURS) {
        const val = grid[day][hour][metric];
        if (val > bestMax) {
          bestMax = val;
          bestPeak = { day, hour, value: val };
        }
        if (val > 0 && (!bestTrough || val < bestTrough.value)) {
          bestTrough = { day, hour, value: val };
        }
      }
    }
    return { matrix: grid, maxVal: bestMax, peak: bestPeak, trough: bestTrough };
  }, [cells, metric]);

  if (!cells) return null;

  const selectedIndex = selected ?? (peak ? peak.day * HOURS.length + peak.hour : 0);
  const activeIndex = preview ?? selectedIndex;
  const activeDay = Math.floor(activeIndex / HOURS.length);
  const activeHour = activeIndex % HOURS.length;
  const activeCell = matrix[activeDay][activeHour];

  function selectCell(index: number) {
    setPreview(null);
    setSelected(index);
  }

  function levelFor(value: number) {
    if (value <= 0 || maxVal <= 0) return 0;
    const ratio = value / maxVal;
    if (ratio <= 0.2) return 1;
    if (ratio <= 0.45) return 2;
    if (ratio <= 0.72) return 3;
    return 4;
  }

  return <section className="panel heatmap">
    <div className="panel-heading heatmap-head">
      <div className="heatmap-title">
        <h2>活跃时段热力图</h2>
        <div className="heat-badges">
          {peak ? <span className="heat-badge peak" title={`最高峰流量 ${bytes(peak.value)}`}>
            <Flame size={13} />高峰 {DAYS[peak.day]} {pad2(peak.hour)}:00
          </span> : <span className="heat-badge muted">暂无高峰数据</span>}
          {trough && <span className="heat-badge trough" title={`活跃低谷流量 ${bytes(trough.value)}`}>
            低谷 {DAYS[trough.day]} {pad2(trough.hour)}:00
          </span>}
        </div>
      </div>

      <div className="segments">
        <button type="button" aria-pressed={metric === "total"} onClick={() => setMetric("total")}>总流量</button>
        <button type="button" aria-pressed={metric === "down"} onClick={() => setMetric("down")}>下载</button>
        <button type="button" aria-pressed={metric === "up"} onClick={() => setMetric("up")}>上传</button>
      </div>
    </div>

    <div className="heatmap-body" tabIndex={-1} onPointerLeave={() => setPreview(null)} onScroll={() => setPreview(null)}>
      <div
        className="heatmap-grid"
        data-metric={metric}
        role="grid"
        aria-label="7天乘24小时流量活跃热力图"
        aria-describedby={noteId}
        onKeyDown={event => {
          const next = nextHeatCell(selectedIndex, event.key);
          if (next === null) return;
          event.preventDefault();
          setPreview(null);
          cellRefs.current[next]?.focus({ preventScroll: true });
        }}
      >
        <div className="heat-axis-row" role="row">
          <span className="heat-day-label" role="columnheader" aria-label="星期" />
          {HOURS.map(hour => <span key={hour} className="heat-hour-label" role="columnheader" aria-label={`${pad2(hour)}:00`}>
            {hour % 2 === 0 ? pad2(hour) : ""}
          </span>)}
        </div>

        {DAYS.map((dayName, day) => <div className="heat-row" key={dayName} role="row">
          <span className="heat-day-label" role="rowheader">{dayName}</span>
          {HOURS.map(hour => {
            const index = day * HOURS.length + hour;
            const cell = matrix[day][hour];
            const val = cell[metric];
            return <button
              key={hour}
              ref={element => { cellRefs.current[index] = element; }}
              type="button"
              role="gridcell"
              className="heat-cell"
              data-level={levelFor(val)}
              data-active={index === activeIndex || undefined}
              tabIndex={index === selectedIndex ? 0 : -1}
              aria-selected={index === selectedIndex}
              aria-label={`${dayName} ${pad2(hour)}:00，总流量 ${bytes(cell.total)}，下载 ${bytes(cell.down)}，上传 ${bytes(cell.up)}`}
              onPointerMove={event => {
                if (event.pointerType === "mouse") setPreview(index);
              }}
              onClick={() => selectCell(index)}
              onFocus={event => {
                selectCell(index);
                event.currentTarget.scrollIntoView({ block: "nearest", inline: "nearest" });
              }}
            />;
          })}
        </div>)}
      </div>
    </div>

    <div className="heat-detail" role="group" aria-label="时段流量详情">
      <strong>{DAYS[activeDay]} {pad2(activeHour)}:00 – {pad2(activeHour + 1)}:00</strong>
      <div><span>总流量</span><b>{bytes(activeCell.total)}</b></div>
      <div><span>下载</span><b>{bytes(activeCell.down)}</b></div>
      <div><span>上传</span><b>{bytes(activeCell.up)}</b></div>
    </div>

    <div className="heatmap-footer">
      <span className="heatmap-note" id={noteId}>按本地时区统计，点选格子或用方向键查看详情</span>
      <div className="heat-scale" data-metric={metric} aria-hidden>
        <span>少</span>
        {[0, 1, 2, 3, 4].map(level => <i key={level} className="heat-swatch" data-level={level} />)}
        <span>多</span>
      </div>
    </div>
  </section>;
}
