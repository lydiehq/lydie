// A manual group order (Bases `groupOrder`): only the listed groups show, in that order. Pure.
import type {
  DatabaseProperty,
  DateBucket,
  GroupBy,
  GroupKey,
  PropertyType,
  ViewGroup,
} from "../database/index.ts";

const NOT_GROUPED = new Set<PropertyType>([
  "title",
  "files",
  "rollup",
  "formula",
  "uniqueId",
  "button",
]);

// What the apps offer to group by: a group per title or per result of a formula is no grouping.
export const canGroupBy = ({ type }: Pick<DatabaseProperty, "type">): boolean =>
  !NOT_GROUPED.has(type);

export type GroupEntry = { key: GroupKey; shown: boolean };

// The groups to offer: the shown ones in order, then the rest. `automatic` is every group the
// view would show without a manual order, empty ones included.
export function groupEntries(groupBy: GroupBy, automatic: readonly GroupKey[]): GroupEntry[] {
  const order = groupBy.order;
  const all = automatic.includes(null) ? automatic : [...automatic, null];
  if (!order) return all.map((key) => ({ key, shown: automatic.includes(key) }));
  return [
    ...order.map((key) => ({ key, shown: true })),
    ...all.filter((key) => !order.includes(key)).map((key) => ({ key, shown: false })),
  ];
}

// The same with the groups' labels. `listed`: the groups the view shows in its manual order, empty
// ones included, for the labels of those `automatic` has no pages for. A page that is gone has none
// in either, and is left out.
export function groupChoices(
  groupBy: GroupBy,
  property: Pick<DatabaseProperty, "type">,
  automatic: readonly ViewGroup[],
  listed: readonly ViewGroup[],
): (GroupEntry & { label?: string })[] {
  const labels = new Map(
    [...listed, ...automatic].flatMap(({ key, label }) =>
      label === undefined ? [] : [[key, label]],
    ),
  );
  const keys = [...new Set(automatic.map(({ key }) => key))];
  return groupEntries(groupBy, keys).flatMap((entry) => {
    const label = labels.get(entry.key);
    if (label !== undefined) return [{ ...entry, label }];
    return property.type === "relation" && entry.key !== null ? [] : [entry];
  });
}

// `null` goes back to the automatic order (and shows every group).
export function withOrder(groupBy: GroupBy, order: readonly GroupKey[] | null): GroupBy {
  const { order: _order, ...rest } = groupBy;
  return order ? { ...rest, order: [...order] } : rest;
}

// Dates grouped by another length of time have other keys: an order of the old ones would hide every
// group. Only "no value" is the same group.
export function withBucket(groupBy: GroupBy, dateBucket: DateBucket): GroupBy {
  if (dateBucket === (groupBy.dateBucket ?? "month")) return groupBy;
  const { collapsed, ...rest } = withOrder(groupBy, null);
  return { ...rest, dateBucket, ...(collapsed?.includes(null) ? { collapsed: [null] } : {}) };
}

export function moveGroup(
  order: readonly GroupKey[],
  key: GroupKey,
  target: GroupKey,
  side: "before" | "after",
): GroupKey[] {
  if (key === target) return [...order];
  const rest = order.filter((k) => k !== key);
  const at = rest.indexOf(target);
  if (at === -1) return [...rest, key];
  rest.splice(side === "before" ? at : at + 1, 0, key);
  return rest;
}

// A group shown again goes after the shown ones, where the list draws it.
export function showGroup(order: readonly GroupKey[], key: GroupKey, shown: boolean): GroupKey[] {
  const rest = order.filter((k) => k !== key);
  return shown ? [...rest, key] : rest;
}
