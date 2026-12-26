import { collector } from "@/lib/collector";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export function GET() {
  const health = collector().health(Date.now());
  const revision = process.env.RELEASE_IMAGE?.split(":").at(-1);
  return Response.json({ ...health, revision }, {
    status: health.ready ? 200 : 503,
    headers: { "Cache-Control": "no-store" },
  });
}
