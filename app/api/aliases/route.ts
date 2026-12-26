import { collector } from "../../../lib/collector.ts";
import type { AliasInput } from "../../../lib/meta.ts";
import type { InstancePrefs } from "../../../lib/model.ts";
import { checkSameOrigin } from "../../../lib/security.ts";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const NO_STORE = { "Cache-Control": "private, no-store" };

function resolveTargetInstance(raw: string) {
  if (raw === "all") return null;
  const found = collector().read(raw, Date.now());
  return { id: found?.instance ?? raw, billingDay: found?.billingDay };
}

export async function GET(request: Request) {
  const params = new URL(request.url).searchParams;
  const target = resolveTargetInstance(params.get("instance") || "");
  const meta = collector().meta;
  const aliases = meta.listAliases();
  const prefs = target ? meta.getInstancePrefs(target.id, { billingDay: target.billingDay }) : null;
  return Response.json({ aliases, prefs }, { headers: NO_STORE });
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
  const action = typeof body.action === "string" ? body.action : "alias";

  try {
    if (action === "prefs") {
      const target = body.instance === undefined || typeof body.instance === "string"
        ? resolveTargetInstance(body.instance ?? "")
        : null;
      if (!target) {
        return Response.json({ error: "请选择单个实例保存配置。" }, { status: 400, headers: NO_STORE });
      }
      const rawPrefs =
        body.prefs && typeof body.prefs === "object" && !Array.isArray(body.prefs)
          ? (body.prefs as Record<string, unknown>)
          : body;
      const patch: Partial<Omit<InstancePrefs, "instance">> = {};
      if (rawPrefs.billingDay !== undefined) patch.billingDay = Number(rawPrefs.billingDay);
      if (rawPrefs.digestSchedule !== undefined) patch.digestSchedule = rawPrefs.digestSchedule as InstancePrefs["digestSchedule"];
      if (rawPrefs.digestWebhookChannel !== undefined) {
        patch.digestWebhookChannel = rawPrefs.digestWebhookChannel as InstancePrefs["digestWebhookChannel"];
      }
      if (rawPrefs.digestWebhookUrl !== undefined) patch.digestWebhookUrl = String(rawPrefs.digestWebhookUrl);
      if (rawPrefs.digestWebhookToken !== undefined) patch.digestWebhookToken = String(rawPrefs.digestWebhookToken);
      if (rawPrefs.lastDigestAt !== undefined) patch.lastDigestAt = Number(rawPrefs.lastDigestAt);

      const prefs = meta.setInstancePrefs(target.id, patch);
      return Response.json({ ok: true, prefs }, { headers: NO_STORE });
    }

    if (action === "alias" || action === "upsert_alias") {
      const rawAlias =
        body.alias && typeof body.alias === "object" && !Array.isArray(body.alias)
          ? (body.alias as Record<string, unknown>)
          : body;
      const input: AliasInput = {
        id: typeof rawAlias.id === "string" ? rawAlias.id : undefined,
        name: rawAlias.name as string,
        group: typeof rawAlias.group === "string" ? rawAlias.group : undefined,
        icon: typeof rawAlias.icon === "string" ? rawAlias.icon : undefined,
        members: Array.isArray(rawAlias.members) ? (rawAlias.members as string[]) : [],
      };
      const alias = meta.upsertAlias(input);
      return Response.json({ ok: true, alias, aliases: meta.listAliases() }, { headers: NO_STORE });
    }

    return Response.json({ error: "不支持的操作类型。" }, { status: 400, headers: NO_STORE });
  } catch (error) {
    const message = error instanceof Error ? error.message : "保存失败。";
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
    return Response.json({ error: "缺少设备别名 ID。" }, { status: 400, headers: NO_STORE });
  }
  const meta = collector().meta;
  const deleted = meta.deleteAlias(id);
  if (!deleted) {
    return Response.json({ error: "设备别名不存在。" }, { status: 404, headers: NO_STORE });
  }
  return Response.json({ ok: true, aliases: meta.listAliases() }, { headers: NO_STORE });
}
