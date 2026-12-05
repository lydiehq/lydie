// Select, multi-select and status options: where one goes in the property's order (what sorting and
// grouping follow), and the settings that name one. Pure; used by the runtime and the UI.
import type {
  DatabaseProperty,
  FilterNode,
  GroupBy,
  SelectOption,
  StatusGroup,
  ViewConfig,
} from "./entities.ts";

// Status options are shown by group, in this order.
export const STATUS_GROUPS = [
  "todo",
  "inProgress",
  "complete",
] as const satisfies readonly StatusGroup[];

export const statusGroupOf = (option: Pick<SelectOption, "group">): StatusGroup =>
  option.group ?? "todo";

/**
 * The index at which an option joins `options` (a list without it): before `beforeId`, else last;
 * a status option last in its group, so that sorting follows the order the groups are shown in.
 */
export function optionIndex(
  type: DatabaseProperty["type"],
  options: readonly SelectOption[],
  option: Pick<SelectOption, "group">,
  beforeId: string | null = null,
): number {
  const before = beforeId ? options.findIndex((o) => o.id === beforeId) : -1;
  if (before !== -1) return before;
  if (type !== "status") return options.length;
  const rank = (o: Pick<SelectOption, "group">) => STATUS_GROUPS.indexOf(statusGroupOf(o));
  const last = options.map(rank).lastIndexOf(rank(option));
  if (last !== -1) return last + 1;
  const next = options.findIndex((o) => rank(o) > rank(option));
  return next === -1 ? options.length : next;
}

// ---- Renames: filters and groups hold option names, as rows do

/** `filter` with the option's new name; the same object when it does not name the option. */
export function renameOptionInFilter<T extends FilterNode | null>(
  filter: T,
  propertyId: string,
  from: string,
  to: string,
): T {
  if (!filter) return filter;
  if (filter.type === "group") {
    const children = filter.children.map((c) => renameOptionInFilter(c, propertyId, from, to));
    return children.every((c, i) => c === filter.children[i]) ? filter : { ...filter, children };
  }
  if (filter.type !== "condition" || filter.propertyId !== propertyId) return filter;
  if (Array.isArray(filter.value)) {
    if (!filter.value.includes(from)) return filter;
    return { ...filter, value: [...new Set(filter.value.map((v) => (v === from ? to : v)))] };
  }
  return filter.value === from ? { ...filter, value: to } : filter;
}

function renameOptionInGroup<T extends GroupBy | null | undefined>(
  group: T,
  propertyId: string,
  from: string,
  to: string,
): T {
  if (!group || group.propertyId !== propertyId) return group;
  if (!group.order?.includes(from) && !group.collapsed?.includes(from)) return group;
  const rename = (keys: GroupBy["order"]) => keys?.map((k) => (k === from ? to : k));
  return {
    ...group,
    ...(group.order ? { order: rename(group.order) } : {}),
    ...(group.collapsed ? { collapsed: rename(group.collapsed) } : {}),
  };
}

/**
 * A view's settings (or part of them) with the option's new name in its filter and groups; the same
 * object when they do not name the option. Expressions are left as written.
 */
export function renameOptionInView<
  T extends Partial<Pick<ViewConfig, "filter" | "groupBy" | "subGroupBy">>,
>(config: T, propertyId: string, from: string, to: string): T {
  const next = { ...config };
  if (config.filter) next.filter = renameOptionInFilter(config.filter, propertyId, from, to);
  if (config.groupBy) next.groupBy = renameOptionInGroup(config.groupBy, propertyId, from, to);
  if (config.subGroupBy)
    next.subGroupBy = renameOptionInGroup(config.subGroupBy, propertyId, from, to);
  return next.filter === config.filter &&
    next.groupBy === config.groupBy &&
    next.subGroupBy === config.subGroupBy
    ? config
    : next;
}
