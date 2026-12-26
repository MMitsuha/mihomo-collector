import { collector } from "../../../lib/collector.ts";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export function GET() {
  const body = collector().prometheusMetrics(Date.now());
  return new Response(body, {
    headers: {
      "Content-Type": "text/plain; version=0.0.4; charset=utf-8",
      "Cache-Control": "no-store",
    },
  });
}
