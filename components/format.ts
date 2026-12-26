export const units = ["B", "KB", "MB", "GB", "TB", "PB"];
export function amount(value: number) {
  const power = Math.min(units.length - 1, Math.max(0, Math.floor(Math.log10(Math.max(1, value)) / 3)));
  return [(value / 1000 ** power).toFixed(power === 0 ? 0 : 2), units[power]];
}

export function bytes(value: number) {
  return amount(value).join(" ");
}

export function speed(bps: number) {
  const safe = Number.isFinite(bps) && bps > 0 ? bps : 0;
  return `${bytes(safe)}/s`;
}

export function duration(seconds: number) {
  const total = Number.isFinite(seconds) && seconds > 0 ? Math.floor(seconds) : 0;
  if (total < 60) return `${total} 秒`;
  if (total < 3600) {
    const minutes = Math.floor(total / 60);
    const secs = total % 60;
    return secs ? `${minutes} 分 ${secs} 秒` : `${minutes} 分`;
  }
  if (total < 86400) {
    const hours = Math.floor(total / 3600);
    const minutes = Math.floor((total % 3600) / 60);
    return minutes ? `${hours} 小时 ${minutes} 分` : `${hours} 小时`;
  }
  const days = Math.floor(total / 86400);
  const hours = Math.floor((total % 86400) / 3600);
  return hours ? `${days} 天 ${hours} 小时` : `${days} 天`;
}

export function percent(ratio: number) {
  if (!Number.isFinite(ratio)) return "0.0%";
  const safe = Math.max(0, ratio);
  return `${(safe * 100).toFixed(1)}%`;
}

export function expiryLabel(unixSec: number, now?: number) {
  if (!Number.isFinite(unixSec) || unixSec <= 0) return "长期有效";
  const ref = now ?? Date.now();
  const nowSec = ref > 1e11 ? Math.floor(ref / 1000) : Math.floor(ref);
  const remaining = Math.floor(unixSec) - nowSec;
  if (remaining <= 0) return "已到期";
  if (remaining >= 86400) return `剩余 ${Math.floor(remaining / 86400)} 天`;
  if (remaining >= 3600) return `剩余 ${Math.floor(remaining / 3600)} 小时`;
  return `剩余 ${Math.max(1, Math.ceil(remaining / 60))} 分钟`;
}

const pad = (value: number) => String(value).padStart(2, "0");
export function localDay(date: Date) {
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`;
}

type DateFormat = "date" | "time" | "both" | "seconds";

// Use the deployment's UTC+8 clock for SSR and the first client render.
export function initialDateLabel(milliseconds: number, format: DateFormat = "both") {
  return formatDate(new Date(milliseconds + 8 * 3600000), format);
}

export function localDateLabel(milliseconds: number, format: DateFormat = "both") {
  const offset = new Date(milliseconds).getTimezoneOffset();
  return formatDate(new Date(milliseconds - offset * 60000), format);
}

export function intervalLabel(from: number, to: number, label: typeof localDateLabel) {
  const start = from * 60000;
  const end = to * 60000;
  if (label(start, "time") === "00:00" && label(end, "time") === "00:00") {
    const first = label(start, "date");
    const last = label(end - 60000, "date");
    return first === last && to - from < 2 * 1440 ? first : `${first} – ${last}`;
  }
  const sameDay = label(start, "date") === label(end, "date") && to - from < 2 * 1440;
  return `${label(start)} – ${label(end, sameDay ? "time" : "both")}`;
}

function formatDate(date: Date, format: DateFormat) {
  const day = `${pad(date.getUTCMonth() + 1)}/${pad(date.getUTCDate())}`;
  const clock = `${pad(date.getUTCHours())}:${pad(date.getUTCMinutes())}`;
  if (format === "date") return day;
  if (format === "time") return clock;
  return `${day} ${clock}${format === "seconds" ? `:${pad(date.getUTCSeconds())}` : ""}`;
}

export function trendTicks(length: number, intervals: number) {
  const last = length - 1;
  const count = Math.min(intervals, last);
  return Array.from({ length: count + 1 }, (_, i) => {
    const index = Math.round(i * last / Math.max(1, count));
    return { index, position: index / Math.max(1, last) };
  });
}
