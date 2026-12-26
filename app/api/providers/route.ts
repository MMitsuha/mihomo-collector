import type { DatabaseSync } from "node:sqlite";
import { collector } from "../../../lib/collector.ts";
import { parseQuery } from "../../../lib/model.ts";
import { windowFor } from "../../../lib/report.ts";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const NO_STORE = { "Cache-Control": "private, no-store" };

function normalizeRuleKey(type: string, payload: string): string {
  const normType = type.trim().replace(/[-_\s]/g, "").toUpperCase();
  const normPayload = normType === "MATCH" ? "" : payload.trim().toLowerCase();
  return `${normType}\0${normPayload}`;
}

function collectObservedRules(database: DatabaseSync, start: number, end: number, observed: Set<string>) {
  const tables = new Set(
    (database.prepare("SELECT name FROM sqlite_master WHERE type = 'table'").all() as Array<{ name: string }>).map(
      row => row.name,
    ),
  );
  if (tables.has("rule_activity")) {
    const rows = database
      .prepare("SELECT DISTINCT rule, payload FROM rule_activity WHERE minute >= ? AND minute < ?")
      .all(start, end) as Array<{ rule: string; payload: string }>;
    for (const row of rows) {
      observed.add(normalizeRuleKey(String(row.rule), String(row.payload)));
    }
  }
  if (tables.has("rule_activity_hourly")) {
    const startHour = Math.ceil(start / 60);
    const endHour = Math.ceil(end / 60);
    const rows = database
      .prepare("SELECT DISTINCT rule, payload FROM rule_activity_hourly WHERE hour >= ? AND hour < ?")
      .all(startHour, endHour) as Array<{ rule: string; payload: string }>;
    for (const row of rows) {
      observed.add(normalizeRuleKey(String(row.rule), String(row.payload)));
    }
  }
}

export async function GET(request: Request) {
  const params = new URL(request.url).searchParams;
  const instance = params.get("instance") || "";
  const force = params.get("refresh") === "1" || params.get("refresh") === "true" || params.get("force") === "1";
  const now = Date.now();
  const col = collector();

  const data = await col.providers(instance, now, force);
  if (!data) return Response.json({ error: "采集实例不存在。" }, { status: 404, headers: NO_STORE });

  if (!params.has("range")) params.set("range", "30d");
  const query = parseQuery(params);
  const observed = new Set<string>();
  if (instance === "all") {
    const all = col.readAll(now);
    for (const source of all.sources) {
      const { start, end } = windowFor(query, now, source.billingDay);
      collectObservedRules(source.database, start, end, observed);
    }
  } else {
    const source = col.read(instance, now);
    if (source) {
      const { start, end } = windowFor(query, now, source.billingDay);
      collectObservedRules(source.database, start, end, observed);
    }
  }

  const unusedRules = data.configuredRules.filter(rule => !observed.has(normalizeRuleKey(rule.type, rule.payload)));
  return Response.json(
    {
      providers: data.providers,
      configuredRules: data.configuredRules,
      unusedRules,
      proxyDailyRateBytes: data.proxyDailyRateBytes,
      billingDay: data.billingDay,
    },
    { headers: NO_STORE },
  );
}
