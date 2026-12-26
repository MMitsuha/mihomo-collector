import type { Query, TrendSeries } from "../lib/model.ts";

export function trendDimension(query?: Query): Query["breakdown"] {
  if (query?.breakdown) return query.breakdown;
  if (!query?.compare) return "";
  // Match computeSeries before switching to logs, where the source view is lost.
  return query.view === "users" || query.view === "sites" ? query.view : "nodes";
}

export function trendDrilldown(query: Query | undefined, minute: number, step: number, end: number): Partial<Query> {
  return {
    view: "logs",
    from: minute,
    to: Math.min(end, minute + step),
    sort: "total",
    ...(query?.compare ? { breakdown: trendDimension(query) } : {}),
  };
}

export function trendLabel(dimension: Query["breakdown"], item: Pick<TrendSeries, "key" | "label">) {
  const name = item.label || item.key;
  return dimension === "users" && !name.includes(item.key) ? `${name} (${item.key})` : name;
}

export const DAYS = ["周一", "周二", "周三", "周四", "周五", "周六", "周日"] as const;
export const HOURS = Array.from({ length: 24 }, (_, hour) => hour);

export function nextHeatCell(index: number, key: string): number | null {
  const first = index - index % HOURS.length;
  const last = first + HOURS.length - 1;
  switch (key) {
    case "ArrowLeft": return Math.max(first, index - 1);
    case "ArrowRight": return Math.min(last, index + 1);
    case "ArrowUp": return first === 0 ? index : index - HOURS.length;
    case "ArrowDown": return first === (DAYS.length - 1) * HOURS.length ? index : index + HOURS.length;
    case "Home": return first;
    case "End": return last;
    default: return null;
  }
}
