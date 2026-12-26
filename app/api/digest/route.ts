import { sendWebhook } from "../../../lib/alerts.ts";
import { collector } from "../../../lib/collector.ts";
import { WEBHOOK_CHANNELS } from "../../../lib/meta.ts";
import { checkSameOrigin } from "../../../lib/security.ts";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const NO_STORE = { "Cache-Control": "private, no-store" };

function parseTzOffset(raw: unknown): number {
  if (raw === null || raw === undefined || raw === "") return -480;
  const n = Number(raw);
  return Number.isInteger(n) && n >= -840 && n <= 840 ? n : -480;
}

function parseOffset(raw: unknown): number {
  const n = Math.trunc(Number(raw) || 0);
  return Math.min(0, Math.max(-24, n));
}

export async function GET(request: Request) {
  const params = new URL(request.url).searchParams;
  const instance = params.get("instance") || "";
  const period = params.get("period") === "month" ? "month" : "week";
  const offset = parseOffset(params.get("offset"));
  const tzOffset = parseTzOffset(params.get("tzOffset"));

  const report = collector().digest(instance, period, offset, Date.now(), tzOffset);
  if (!report) return Response.json({ error: "采集实例不存在。" }, { status: 404, headers: NO_STORE });
  return Response.json(report, { headers: NO_STORE });
}

export async function POST(request: Request) {
  const denied = checkSameOrigin(request);
  if (denied) return denied;

  let body: Record<string, unknown>;
  try {
    const parsed = await request.json();
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
      return Response.json({ error: "请求体必须是 JSON 对象。" }, { status: 400, headers: NO_STORE });
    }
    body = parsed as Record<string, unknown>;
  } catch {
    return Response.json({ error: "无效的 JSON 请求体。" }, { status: 400, headers: NO_STORE });
  }

  if (body.instance !== undefined && typeof body.instance !== "string") {
    return Response.json({ ok: false, error: "采集实例无效。" }, { status: 400, headers: NO_STORE });
  }
  const instance = body.instance ?? "";
  const period = body.period === "month" ? "month" : "week";
  const offset = parseOffset(body.offset);
  const tzOffset = parseTzOffset(body.tzOffset);
  const now = Date.now();
  const col = collector();

  const report = col.digest(instance, period, offset, now, tzOffset);
  if (!report) return Response.json({ error: "采集实例不存在。" }, { status: 404, headers: NO_STORE });

  if (body.expectedStart !== undefined && body.expectedStart !== report.start) {
    return Response.json(
      { ok: false, error: "报告周期已变化，请刷新报告并重新确认。" },
      { status: 409, headers: NO_STORE },
    );
  }

  // Only a single-instance request omitting both URL fields may use saved delivery settings.
  // A one-off address must never inherit the saved token, even when only the address changes.
  const explicitUrl = "webhookUrl" in body ? body.webhookUrl : body.url;
  const prefs = report.instance !== "all" && explicitUrl === undefined
    ? col.meta.getInstancePrefs(report.instance)
    : undefined;
  const url = typeof explicitUrl === "string" ? explicitUrl.trim() : prefs?.digestWebhookUrl;
  if (!url) {
    const error = report.instance === "all"
      ? "请为全部实例汇总单独指定接收方的 Webhook 地址。"
      : "请填写报告推送 Webhook 地址。";
    return Response.json({ ok: false, error }, { status: 400, headers: NO_STORE });
  }
  const explicitChannel = "webhookChannel" in body ? body.webhookChannel : body.channel;
  const channelName = explicitChannel === undefined ? prefs?.digestWebhookChannel ?? "generic" : explicitChannel;
  const channel = WEBHOOK_CHANNELS.find(item => item === channelName);
  const explicitToken = "webhookToken" in body ? body.webhookToken : body.token;
  const token = explicitToken === undefined ? prefs?.digestWebhookToken ?? "" : explicitToken;
  if (!channel || typeof token !== "string") {
    return Response.json({ ok: false, error: "推送渠道或凭据无效。" }, { status: 400, headers: NO_STORE });
  }
  const periodLabel = period === "month" ? "月报" : "周报";
  const result = await sendWebhook(channel, url, token, {
    title: `Mihomo 流量${periodLabel}（${report.instanceName}）`,
    detail: report.markdown,
    markdown: report.markdown,
    severity: "info",
    instance: report.instance,
    type: "digest",
  });

  let lastDigestAt: number | undefined;
  if (result.ok && report.instance !== "all") {
    try {
      // The scheduler also uses this timestamp. Recheck the recipient after the async send.
      const current = col.meta.getInstancePrefs(report.instance);
      if (
        current.digestWebhookUrl === url &&
        current.digestWebhookChannel === channel &&
        current.digestWebhookToken === token.trim() &&
        current.lastDigestAt < now
      ) {
        col.meta.setInstancePrefs(report.instance, { lastDigestAt: now });
        lastDigestAt = now;
      }
    } catch {
      // Non-fatal metadata update failure
    }
  }

  return Response.json({ ...result, digest: report, lastDigestAt }, { status: result.ok ? 200 : 400, headers: NO_STORE });
}
