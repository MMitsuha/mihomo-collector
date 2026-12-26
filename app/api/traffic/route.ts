import { collector } from "../../../lib/collector.ts";
import { parseQuery } from "../../../lib/model.ts";
import { dashboardCsv, dashboardCsvAll, dashboardReport, dashboardReportAll } from "../../../lib/reader.ts";

export const runtime = "nodejs";

function exportRejectedMessage(view: ReturnType<typeof parseQuery>["view"]): string | null {
  if (view === "settings") return "采集设置不支持导出。";
  if (view === "live" || view === "alerts") return "当前视图不支持导出。";
  return null;
}

export async function GET(request: Request) {
  const params = new URL(request.url).searchParams;
  const query = parseQuery(params);
  const now = Date.now();
  const headers = { "Cache-Control": "private, no-store" };
  const col = collector();

  if (query.instance === "all") {
    const all = col.readAll(now);
    if (!params.has("export")) {
      return Response.json(await dashboardReportAll(all, query, now, col.meta), { headers });
    }
    const rejected = exportRejectedMessage(query.view);
    if (rejected) return new Response(rejected, { status: 400, headers });
    const content = await dashboardCsvAll(all, query, now, col.meta);
    if (!content) return new Response("导出超过 5 万行，请缩小时间范围或添加筛选条件。", { status: 413, headers });
    return new Response(content, {
      headers: {
        ...headers,
        "Content-Type": "text/csv; charset=utf-8",
        "Content-Disposition": `attachment; filename="mihomo-all-${query.view}-${now}.csv"`,
      },
    });
  }

  const source = col.read(query.instance, now);
  if (!source) return Response.json({ error: "采集实例不存在。" }, { status: 404, headers });
  if (!params.has("export")) {
    return Response.json(await dashboardReport(source, query, now, col.meta), { headers });
  }
  const { instance } = source;
  const { view } = query;
  const rejected = exportRejectedMessage(view);
  if (rejected) return new Response(rejected, { status: 400, headers });
  const content = await dashboardCsv(source, query, now, col.meta);
  if (!content) return new Response("导出超过 5 万行，请缩小时间范围或添加筛选条件。", { status: 413, headers });
  return new Response(content, {
    headers: {
      ...headers,
      "Content-Type": "text/csv; charset=utf-8",
      "Content-Disposition": `attachment; filename="mihomo-${instance}-${view}-${now}.csv"`,
    },
  });
}
