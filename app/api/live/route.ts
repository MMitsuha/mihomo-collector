import { collector } from "../../../lib/collector.ts";
import type { LiveConnection } from "../../../lib/model.ts";
import { checkSameOrigin } from "../../../lib/security.ts";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const NO_STORE = { "Cache-Control": "private, no-store" };

function matchesSearch(conn: LiveConnection, needle: string): boolean {
  return (
    conn.host.toLowerCase().includes(needle) ||
    conn.user.toLowerCase().includes(needle) ||
    (conn.aliasName?.toLowerCase().includes(needle) ?? false) ||
    conn.ip.toLowerCase().includes(needle) ||
    conn.outbound.toLowerCase().includes(needle) ||
    conn.chain.toLowerCase().includes(needle) ||
    conn.rule.toLowerCase().includes(needle) ||
    conn.rulePayload.toLowerCase().includes(needle) ||
    conn.process.toLowerCase().includes(needle) ||
    conn.network.toLowerCase().includes(needle) ||
    conn.inboundType.toLowerCase().includes(needle) ||
    conn.dstPort.toLowerCase().includes(needle) ||
    conn.instance.toLowerCase().includes(needle)
  );
}

function sortConnections(list: LiveConnection[], sort: string): LiveConnection[] {
  const copy = [...list];
  copy.sort((a, b) => {
    switch (sort) {
      case "total":
        return (b.down + b.up) - (a.down + a.up) || (b.downSpeed + b.upSpeed) - (a.downSpeed + a.upSpeed);
      case "down":
        return b.down - a.down || b.downSpeed - a.downSpeed;
      case "up":
        return b.up - a.up || b.upSpeed - a.upSpeed;
      case "duration":
        return b.durationSec - a.durationSec || (b.down + b.up) - (a.down + a.up);
      case "speed":
      default:
        return (b.downSpeed + b.upSpeed) - (a.downSpeed + a.upSpeed) || (b.down + b.up) - (a.down + a.up);
    }
  });
  return copy;
}

export async function GET(request: Request) {
  const params = new URL(request.url).searchParams;
  const instance = params.get("instance") || "";
  const search = params.get("search")?.trim().toLowerCase().slice(0, 120) || "";
  const sort = params.get("sort") || "speed";
  const now = Date.now();
  const col = collector();
  const snapshot = col.liveSnapshot(instance, now);
  if (!snapshot) return Response.json({ error: "采集实例不存在。" }, { status: 404, headers: NO_STORE });
  const memoryBytes = snapshot.memoryBytes === null ? await col.fetchMemory(instance, now) : snapshot.memoryBytes;
  const filtered = search ? snapshot.connections.filter(conn => matchesSearch(conn, search)) : snapshot.connections;
  const connections = sortConnections(filtered, sort);
  return Response.json({ ...snapshot, memoryBytes, connections }, { headers: NO_STORE });
}

export async function DELETE(request: Request) {
  const denied = checkSameOrigin(request);
  if (denied) return denied;

  const params = new URL(request.url).searchParams;
  let instance = params.get("instance") || "";
  let id = params.get("id")?.trim() || "";

  if (!id) {
    try {
      const body = await request.json() as { instance?: unknown; id?: unknown };
      if (!instance && typeof body.instance === "string") instance = body.instance;
      if (typeof body.id === "string") id = body.id.trim();
    } catch {
      // No JSON body
    }
  }

  if (!id) {
    return Response.json({ ok: false, error: "缺少连接 ID。" }, { status: 400, headers: NO_STORE });
  }
  const result = await collector().killConnection(instance, id);
  return Response.json(result, { status: result.ok ? 200 : 400, headers: NO_STORE });
}
