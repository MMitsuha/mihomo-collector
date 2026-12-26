import { collector } from "@/lib/collector";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export function GET() {
  try {
    return new Response(null, { status: collector().ready() ? 204 : 503 });
  } catch {
    return new Response(null, { status: 503 });
  }
}
