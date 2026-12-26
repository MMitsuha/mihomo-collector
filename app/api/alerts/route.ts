import { sendWebhook } from "../../../lib/alerts.ts";
import { collector } from "../../../lib/collector.ts";
import type { AlertRuleInput } from "../../../lib/meta.ts";
import type { AlertRuleType, WebhookChannel } from "../../../lib/model.ts";
import { checkSameOrigin } from "../../../lib/security.ts";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const NO_STORE = { "Cache-Control": "private, no-store" };

export async function GET(request: Request) {
  const params = new URL(request.url).searchParams;
  const rawInstance = params.get("instance") || "";
  const filterInstance = rawInstance && rawInstance !== "all" ? rawInstance : undefined;
  const limit = Math.min(500, Math.max(1, Math.trunc(Number(params.get("limit")) || 100)));
  const meta = collector().meta;

  return Response.json(
    {
      rules: meta.listAlertRules(filterInstance),
      events: meta.listAlertEvents({ instance: filterInstance, limit }),
      unread: meta.countUnreadAlerts(filterInstance),
    },
    { headers: NO_STORE },
  );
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

  const meta = collector().meta;
  const action = typeof body.action === "string" ? body.action : "";

  try {
    if (action === "upsert_rule") {
      const raw =
        body.rule && typeof body.rule === "object" && !Array.isArray(body.rule)
          ? (body.rule as Record<string, unknown>)
          : body;
      const input: AlertRuleInput = {
        id: typeof raw.id === "string" ? raw.id : undefined,
        name: raw.name as string,
        instance: typeof raw.instance === "string" ? (raw.instance === "all" ? "" : raw.instance) : "",
        type: raw.type as AlertRuleType,
        enabled: raw.enabled !== undefined ? Boolean(raw.enabled) : true,
        thresholdMB: raw.thresholdMB !== undefined ? Number(raw.thresholdMB) : undefined,
        windowMinutes: raw.windowMinutes !== undefined ? Number(raw.windowMinutes) : undefined,
        cooldownMinutes: raw.cooldownMinutes !== undefined ? Number(raw.cooldownMinutes) : undefined,
        webhookChannel: raw.webhookChannel as WebhookChannel | undefined,
        webhookUrl: typeof raw.webhookUrl === "string" ? raw.webhookUrl : undefined,
        webhookToken: typeof raw.webhookToken === "string" ? raw.webhookToken : undefined,
      };
      const rule = meta.upsertAlertRule(input);
      const filterInstance = rule.instance || undefined;
      return Response.json({ ok: true, rule, rules: meta.listAlertRules(filterInstance) }, { headers: NO_STORE });
    }

    if (action === "ack") {
      const id = typeof body.id === "string" ? body.id.trim() : "";
      if (!id) return Response.json({ error: "缺少告警事件 ID。" }, { status: 400, headers: NO_STORE });
      const updated = meta.acknowledgeAlertEvent(id);
      if (!updated) return Response.json({ error: "告警事件不存在。" }, { status: 404, headers: NO_STORE });
      const inst = typeof body.instance === "string" && body.instance && body.instance !== "all" ? body.instance : undefined;
      return Response.json({ ok: true, unread: meta.countUnreadAlerts(inst) }, { headers: NO_STORE });
    }

    if (action === "ack_all") {
      const inst = typeof body.instance === "string" && body.instance && body.instance !== "all" ? body.instance : undefined;
      const acknowledged = meta.acknowledgeAllAlertEvents(inst);
      return Response.json({ ok: true, acknowledged, unread: meta.countUnreadAlerts(inst) }, { headers: NO_STORE });
    }

    if (action === "test_webhook") {
      const channel = (body.webhookChannel ?? body.channel ?? "generic") as WebhookChannel;
      const url = typeof (body.webhookUrl ?? body.url) === "string" ? String(body.webhookUrl ?? body.url) : "";
      const token = typeof (body.webhookToken ?? body.token) === "string" ? String(body.webhookToken ?? body.token) : "";
      const instance = typeof body.instance === "string" && body.instance ? body.instance : "default";
      const result = await sendWebhook(channel, url, token, {
        title: "Mihomo Collector 测试通知",
        detail: "这是一条来自 Mihomo Collector 的 Webhook 连通性测试消息。",
        severity: "info",
        instance,
        type: "test",
      });
      return Response.json(result, { status: result.ok ? 200 : 400, headers: NO_STORE });
    }

    return Response.json({ error: "不支持的操作类型。" }, { status: 400, headers: NO_STORE });
  } catch (error) {
    const message = error instanceof Error ? error.message : "操作失败。";
    return Response.json({ error: message }, { status: 400, headers: NO_STORE });
  }
}

export async function DELETE(request: Request) {
  const denied = checkSameOrigin(request);
  if (denied) return denied;

  const params = new URL(request.url).searchParams;
  let id = params.get("id")?.trim() || "";
  if (!id) {
    try {
      const body = await request.json() as { id?: unknown };
      if (typeof body.id === "string") id = body.id.trim();
    } catch {
      // Ignore missing body
    }
  }
  if (!id) {
    return Response.json({ error: "缺少告警规则 ID。" }, { status: 400, headers: NO_STORE });
  }
  const deleted = collector().meta.deleteAlertRule(id);
  if (!deleted) {
    return Response.json({ error: "告警规则不存在。" }, { status: 404, headers: NO_STORE });
  }
  return Response.json({ ok: true }, { headers: NO_STORE });
}
