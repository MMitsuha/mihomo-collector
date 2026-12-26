import { ChevronRight, X } from "lucide-react";
import { categoryLabel, categoryLabels } from "@/lib/domains";
import { isDirectNode, type Query } from "@/lib/model";
import { clearFilters, parseList, toggleListItem } from "./filters";
import { bytes } from "./format";

export function ActiveFilters({ query, navigate }: {
  query: Query;
  navigate: (changes: Partial<Query>) => void;
}) {
  const { user, host, group, node, rule, direction, minBytes, search, excludeNode, excludeUser } = query;
  const nodes = parseList(excludeNode);
  const filters: { label: string; remove: Partial<Query>; className?: string }[] = [];
  if (user) filters.push({ label: `用户 ${user}`, remove: { user: "" } });
  if (host) {
    const label = group === "category" && Object.hasOwn(categoryLabels, host)
      ? `分类 ${categoryLabel(host)}`
      : `${group === "root" ? "主域名" : "网站"} ${host}`;
    filters.push({ label, remove: { host: "" } });
  }
  if (node) filters.push({ label: `节点 ${node}`, remove: { node: "" } });
  if (rule) filters.push({ label: `规则 ${rule}`, remove: { rule: "" } });
  if (query.directOnly) filters.push({ label: "仅直连", remove: { directOnly: false } });
  if (nodes.some(isDirectNode)) {
    filters.push({
      label: "排除直连", className: "chip-exclude",
      remove: { excludeNode: nodes.filter(item => !isDirectNode(item)).join(",") },
    });
  }
  for (const item of nodes.filter(item => !isDirectNode(item))) {
    filters.push({
      label: `排除节点 ${item}`, className: "chip-exclude",
      remove: { excludeNode: toggleListItem(excludeNode, item) },
    });
  }
  for (const item of parseList(excludeUser)) {
    filters.push({
      label: `排除用户 ${item}`, className: "chip-exclude",
      remove: { excludeUser: toggleListItem(excludeUser, item) },
    });
  }
  if (direction) filters.push({ label: "上传 > 下载", remove: { direction: "" } });
  if (minBytes) filters.push({ label: `流量 ≥ ${bytes(minBytes)}`, remove: { minBytes: 0 } });
  if (search.trim()) filters.push({ label: `搜索 ${search.trim()}`, remove: { search: "" } });
  if (!filters.length) return null;

  const canViewLogs = (query.view === "users" || query.view === "sites") && (user || host || rule || node);
  return (
    <div className="filter-row" role="group" aria-label="当前筛选条件">
      {filters.map(({ label, remove, className }) => (
        <button key={label} type="button" className={className} onClick={() => navigate(remove)} title={`移除筛选「${label}」`}>
          {label} <X size={14} />
        </button>
      ))}
      <button type="button" className="clear-filters" onClick={() => navigate(clearFilters)}>清空筛选</button>
      {canViewLogs && (
        <button type="button" onClick={() => navigate({ view: "logs", search: "", sort: "last" })}>
          查看访问记录 <ChevronRight size={14} />
        </button>
      )}
    </div>
  );
}
