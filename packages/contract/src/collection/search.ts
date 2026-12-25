import { parseUniqueId } from "../database/index.ts";
import type { DatabaseProperty, FilterCondition, FilterNode } from "../database/index.ts";

// The view's filter plus a title search, keeping within the schema's nesting depth: the search
// joins a root "and" group; otherwise the filter is wrapped. Text that reads as a unique id of
// one of `uniqueIds` ("LYD-12", or "12" without a prefix) also finds that page.
export function withSearch(
  filter: FilterNode | null,
  titlePropertyId: string | null,
  search: string,
  uniqueIds: readonly Pick<DatabaseProperty, "id" | "config">[] = [],
): FilterNode | null {
  const q = search.trim();
  if (!q || !titlePropertyId) return filter;
  const title: FilterCondition = {
    type: "condition",
    propertyId: titlePropertyId,
    op: "contains",
    value: q,
  };
  const ids = uniqueIds.flatMap((p): FilterCondition[] => {
    const n = parseUniqueId(q, p.config.prefix);
    return n === null ? [] : [{ type: "condition", propertyId: p.id, op: "eq", value: n }];
  });
  const condition: FilterNode =
    ids.length > 0 ? { type: "group", combinator: "or", children: [title, ...ids] } : title;
  if (!filter) return condition;
  if (filter.type === "group" && filter.combinator === "and") {
    return { ...filter, children: [...filter.children, condition] };
  }
  if (groupDepth(filter) >= 3) return filter;
  return { type: "group", combinator: "and", children: [filter, condition] };
}

function groupDepth(node: FilterNode): number {
  if (node.type !== "group") return 0;
  return 1 + Math.max(0, ...node.children.map(groupDepth));
}
