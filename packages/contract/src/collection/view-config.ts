// What a view's stored settings mean for the properties and options there are. Pure.
import { operatorsFor } from "../database/index.ts";
import type {
  DatabaseProperty,
  DatabaseView,
  FilterCondition,
  FilterNode,
  GroupBy,
  PropertyType,
  Sort,
  ViewConfig,
} from "../database/index.ts";
import { withValues } from "./chips-model.ts";
import { conditionValues, filterKind, isComplete } from "./filter-model.ts";

// The sorts that order the view. One on a deleted property stays stored, for when that is restored.
export function activeSorts(
  { sorts }: Pick<ViewConfig, "sorts">,
  properties: readonly { id: string; deletedAt?: string | null }[],
): Sort[] {
  return sorts.filter(({ propertyId }) =>
    properties.some((p) => p.id === propertyId && !p.deletedAt),
  );
}

// The groups to query a view with. `lanes`: whether the app draws a board's sub-groups; every other
// type would lose the pages in them. The stored setting stays, for when the view is a board again.
export function queriedGroups(
  { type, config }: Pick<DatabaseView, "type" | "config">,
  lanes: boolean,
): Pick<ViewConfig, "groupBy" | "subGroupBy"> {
  return {
    groupBy: config.groupBy,
    subGroupBy: lanes && type === "board" ? config.subGroupBy : null,
  };
}

// `filter` with the conditions on a property rewritten; null takes one out, and a group left empty
// goes too. The same object when nothing changed.
function rewriteConditions(
  filter: FilterNode | null,
  propertyId: string,
  rewrite: (condition: FilterCondition) => FilterCondition | null,
): FilterNode | null {
  if (!filter) return filter;
  if (filter.type === "group") {
    const children = filter.children.flatMap(
      (c) => rewriteConditions(c, propertyId, rewrite) ?? [],
    );
    const isSame =
      children.length === filter.children.length &&
      children.every((c, i) => c === filter.children[i]);
    if (isSame) return filter;
    return children.length === 0 ? null : { ...filter, children };
  }
  return filter.type === "condition" && filter.propertyId === propertyId ? rewrite(filter) : filter;
}

// `filter` after a property changed type: without the conditions whose operator the new type does
// not have. Between option types "is" and "contains" say the same, so those are said anew.
export function retypeInFilter(
  filter: FilterNode | null,
  { id, from, to }: { id: string; from: PropertyType; to: PropertyType },
): FilterNode | null {
  const offered = operatorsFor(to);
  return rewriteConditions(filter, id, (condition) => {
    if (offered.includes(condition.op)) return condition;
    if (filterKind(from) !== "options" || filterKind(to) !== "options") return null;
    const said = withValues(condition, to, conditionValues(condition));
    return offered.includes(said.op) && isComplete(said) ? said : null;
  });
}

type OptionOwner = Pick<DatabaseProperty, "id" | "type">;

// `filter` without a deleted option, as if it were unticked: a condition left without a value goes, as
// it says nothing (isComplete). The same object when it does not name the option.
export function removeOptionInFilter(
  filter: FilterNode | null,
  property: OptionOwner,
  name: string,
): FilterNode | null {
  return rewriteConditions(filter, property.id, (condition) => {
    const values = conditionValues(condition);
    if (!values.includes(name)) return condition;
    const kept = values.filter((v) => v !== name);
    const next = withValues(condition, property.type, kept);
    return isComplete(next) ? next : null;
  });
}

function removeOptionInGroup(group: GroupBy, property: OptionOwner, name: string): GroupBy {
  if (group.propertyId !== property.id) return group;
  if (!group.order?.includes(name) && !group.collapsed?.includes(name)) return group;
  const { order, collapsed, ...rest } = group;
  const shown = order?.filter((key) => key !== name);
  return {
    ...rest,
    // An empty order would hide every group.
    ...(shown?.length ? { order: shown } : {}),
    ...(collapsed ? { collapsed: collapsed.filter((key) => key !== name) } : {}),
  };
}

// A view's settings without a deleted option in its filter and groups; the same object when they do
// not name it. Expressions are left as written.
export function removeOptionInView<
  T extends Partial<Pick<ViewConfig, "filter" | "groupBy" | "subGroupBy">>,
>(config: T, property: OptionOwner, name: string): T {
  const next = { ...config };
  if (config.filter) next.filter = removeOptionInFilter(config.filter, property, name);
  if (config.groupBy) next.groupBy = removeOptionInGroup(config.groupBy, property, name);
  if (config.subGroupBy) next.subGroupBy = removeOptionInGroup(config.subGroupBy, property, name);
  return next.filter === config.filter &&
    next.groupBy === config.groupBy &&
    next.subGroupBy === config.subGroupBy
    ? config
    : next;
}
