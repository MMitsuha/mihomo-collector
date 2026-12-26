import { notFound } from "next/navigation";
import { Dashboard } from "@/components/dashboard";
import { collector } from "@/lib/collector";
import { pageParams, parseQuery } from "@/lib/model";
import { dashboardReport, dashboardReportAll } from "@/lib/reader";

export default async function Home({ searchParams }: { searchParams: Promise<Record<string, string | string[] | undefined>> }) {
  const query = parseQuery(pageParams(await searchParams));
  const now = Date.now();
  const col = collector();

  if (query.instance === "all") {
    const all = col.readAll(now);
    if (all.instances.length > 1) {
      return (
        <Dashboard
          initial={await dashboardReportAll(all, query, now, col.meta)}
          initialQuery={{ ...query, instance: "all" }}
        />
      );
    }
    const single = col.read("", now);
    if (!single) notFound();
    return (
      <Dashboard
        initial={await dashboardReport(single, query, now, col.meta)}
        initialQuery={{ ...query, instance: single.instance }}
      />
    );
  }

  const source = col.read(query.instance, now);
  if (!source) notFound();
  return (
    <Dashboard
      initial={await dashboardReport(source, query, now, col.meta)}
      initialQuery={{ ...query, instance: source.instance }}
    />
  );
}
