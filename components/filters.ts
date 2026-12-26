import { isDirectNode, type Query } from "../lib/model.ts";

export function parseList(raw: string) {
  return [...new Set(raw.split(",").map(value => value.trim()).filter(Boolean))];
}

export function toggleListItem(current: string, key: string, max?: number) {
  const items = parseList(current);
  if (items.includes(key)) return items.filter(item => item !== key).join(",");
  if (max !== undefined && items.length >= max) return items.join(",");
  return [...items, key].join(",");
}

export function proxyOnly(query: Query) {
  return !query.directOnly && parseList(query.excludeNode).some(isDirectNode);
}

export function trafficFilter(query: Query, kind: "direct" | "proxy", toggle = false): Partial<Query> {
  const excluded = parseList(query.excludeNode).filter(node => !isDirectNode(node));
  if (kind === "proxy" && !(toggle && proxyOnly(query))) excluded.unshift("DIRECT");
  return {
    node: kind === "proxy" && !isDirectNode(query.node) ? query.node : "",
    directOnly: kind === "direct" && !(toggle && query.directOnly),
    excludeNode: excluded.join(","),
  };
}

export function selectNode(query: Query, node: string): Partial<Query> {
  const excluded = parseList(query.excludeNode).filter(item =>
    item !== node && !(isDirectNode(node) && isDirectNode(item)),
  );
  return { node, directOnly: false, excludeNode: excluded.join(",") };
}

export function excludeNode(query: Query, node: string): Partial<Query> {
  if (isDirectNode(node)) return trafficFilter(query, "proxy");
  return {
    node: query.node === node ? "" : query.node,
    excludeNode: toggleListItem(query.excludeNode, node),
  };
}

export const clearFilters: Partial<Query> = {
  node: "", directOnly: false, excludeNode: "", user: "", excludeUser: "", host: "",
  rule: "", direction: "", minBytes: 0, search: "", compare: "", breakdown: "",
};

export function nextQuery(query: Query, changes: Partial<Query>): Query {
  const next = { ...query, page: 1, ...changes };
  if (changes.from !== undefined && changes.billingScope === undefined) {
    // Only chart zooms and drilldowns inherit an existing per-instance billing scope.
    next.billingScope = !!changes.from && query.range === "billing" && (!query.from || !!query.billingScope);
  }
  if (!next.from || next.range !== "billing") next.billingScope = false;
  if (changes.view && changes.view !== query.view && changes.breakdown === undefined) {
    next.compare = "";
    next.breakdown = "";
  }
  return next;
}
