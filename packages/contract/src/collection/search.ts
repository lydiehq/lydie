import { parseUniqueId } from "../database/index.ts";
import type { DatabaseProperty, FilterCondition, FilterNode } from "../database/index.ts";
import { completeFilter, MAX_GROUP_DEPTH } from "./filter-model.ts";

// The view's filter plus a title search, keeping within the schema's nesting depth: the search
// joins a root "and" group; otherwise the filter is wrapped, or narrowed inside. Text that reads as a unique id of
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
  const wrapped: FilterNode = { type: "group", combinator: "and", children: [filter, condition] };
  if (groupDepth(wrapped) <= MAX_GROUP_DEPTH + 1) return wrapped;
  const complete = completeFilter(filter);
  return complete ? narrowed(complete, condition) : condition;
}

// `node` and `condition` without a group around them, for a filter as deep as one may be: what any of
// a group's children may satisfy, each satisfies with the condition. Takes a complete filter, as a
// child that says nothing would come to say the condition alone.
function narrowed(node: FilterNode, condition: FilterNode): FilterNode {
  if (node.type !== "group")
    return { type: "group", combinator: "and", children: [node, condition] };
  switch (node.combinator) {
    case "and":
      return { ...node, children: [...node.children, condition] };
    case "not": {
      const all = condition.type === "group" ? condition.children : [condition];
      const fails: FilterNode = { type: "group", combinator: "not", children: all };
      return { ...node, children: [...node.children, fails] };
    }
    case "or": {
      const children = node.children.flatMap((child) => {
        const next = narrowed(child, condition);
        return next.type === "group" && next.combinator === "or" ? next.children : [next];
      });
      return { ...node, children };
    }
  }
}

function groupDepth(node: FilterNode): number {
  if (node.type !== "group") return 0;
  return 1 + Math.max(0, ...node.children.map(groupDepth));
}
