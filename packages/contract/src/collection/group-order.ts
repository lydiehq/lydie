// A manual group order (Bases `groupOrder`): only the listed groups show, in that order. Pure.
import { groupable } from "../database/index.ts";
import type { DatabaseProperty, GroupBy, GroupKey } from "../database/index.ts";

// What the apps offer to group by: a group per title or per result of a formula is no grouping.
export const canGroupBy = ({ type }: Pick<DatabaseProperty, "type">): boolean =>
  groupable(type) && type !== "title" && type !== "formula";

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

// `null` goes back to the automatic order (and shows every group).
export function withOrder(groupBy: GroupBy, order: readonly GroupKey[] | null): GroupBy {
  const { order: _order, ...rest } = groupBy;
  return order ? { ...rest, order: [...order] } : rest;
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
