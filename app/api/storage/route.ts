import { randomUUID } from "node:crypto";
import { createReadStream, rmSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { collector } from "../../../lib/collector.ts";
import { checkSameOrigin } from "../../../lib/security.ts";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const NO_STORE = { "Cache-Control": "private, no-store" };

function streamAndCleanup(filePath: string): ReadableStream<Uint8Array> {
  const nodeStream = createReadStream(filePath);
  let cleaned = false;
  const cleanup = () => {
    if (cleaned) return;
    cleaned = true;
    try {
      rmSync(filePath, { force: true });
    } catch {
      // Ignore cleanup errors
    }
  };

  return new ReadableStream<Uint8Array>({
    start(controller) {
      nodeStream.on("data", (chunk: string | Buffer) => {
        const bytes = typeof chunk === "string" ? Buffer.from(chunk) : chunk;
        controller.enqueue(new Uint8Array(bytes.buffer, bytes.byteOffset, bytes.byteLength));
      });
      nodeStream.on("end", () => {
        cleanup();
        controller.close();
      });
      nodeStream.on("error", err => {
        cleanup();
        controller.error(err);
      });
      nodeStream.on("close", cleanup);
    },
    cancel() {
      nodeStream.destroy();
      cleanup();
    },
  });
}

export async function GET(request: Request) {
  const params = new URL(request.url).searchParams;
  const instance = params.get("instance") || "";
  const action = params.get("action") || "";
  const now = Date.now();
  const col = collector();

  if (action === "backup") {
    if (instance === "all") {
      return Response.json({ error: "请选择单个实例后再下载备份。" }, { status: 400, headers: NO_STORE });
    }
    const tmpPath = join(tmpdir(), `mihomo-backup-${randomUUID()}.sqlite`);
    const result = col.backup(instance, tmpPath);
    if (!result.ok) {
      rmSync(tmpPath, { force: true });
      return Response.json({ error: result.error || "备份失败。" }, { status: 400, headers: NO_STORE });
    }
    let size = 0;
    try {
      size = statSync(tmpPath).size;
    } catch {
      rmSync(tmpPath, { force: true });
      return Response.json({ error: "无法读取备份文件。" }, { status: 500, headers: NO_STORE });
    }
    const safeId = (instance || col.read("", now)?.instance || "default").replace(/[^A-Za-z0-9_-]/g, "_");
    const stream = streamAndCleanup(tmpPath);
    return new Response(stream, {
      headers: {
        ...NO_STORE,
        "Content-Type": "application/x-sqlite3",
        "Content-Disposition": `attachment; filename="mihomo-${safeId}-${now}.sqlite"`,
        "Content-Length": String(size),
      },
    });
  }

  const items = col.storage(instance, now);
  if (!items) return Response.json({ error: "采集实例不存在。" }, { status: 404, headers: NO_STORE });
  return Response.json({ items }, { headers: NO_STORE });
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

  const action = typeof body.action === "string" ? body.action : "";
  const instance = typeof body.instance === "string" ? body.instance : "";
  const col = collector();

  if (action === "vacuum") {
    const result = col.vacuum(instance);
    return Response.json(result, { status: result.ok ? 200 : 400, headers: NO_STORE });
  }
  if (action === "rollup") {
    const plan = body.plan as Record<string, unknown> | undefined;
    if (plan !== undefined && (!instance || !plan ||
        typeof plan.beforeMinute !== "number" || typeof plan.retentionBeforeMinute !== "number")) {
      return Response.json({ error: "请选择实例并确认降采样范围。" }, { status: 400, headers: NO_STORE });
    }
    const result = col.rollupNow(instance, Date.now(), plan && {
      beforeMinute: Number(plan.beforeMinute), retentionBeforeMinute: Number(plan.retentionBeforeMinute),
    });
    return Response.json(result, { status: result.ok ? 200 : 400, headers: NO_STORE });
  }
  return Response.json({ error: "不支持的存储操作。" }, { status: 400, headers: NO_STORE });
}
