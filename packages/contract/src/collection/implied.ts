import { isStoredType } from "../database/index.ts";
import type {
  DatabaseProperty,
  FilterNode,
  FilterOp,
  GroupBy,
  GroupKey,
} from "../database/index.ts";
import type { PropertyValue } from "../entities.ts";
// What a new page or a group move must set to show up in a view. `database.createRow` and
// `database.moveRow` use it for the saved view; an app, for a view with personal changes on top.
import { ownValue } from "../own-value.ts";
import { addDays, daysBetween, moveDate, shiftAnchor, span, weekStart } from "./calendar-model.ts";
import { conditionValues, isComplete } from "./filter-model.ts";

const LISTED = new Set(["multiSelect", "person", "relation"]);

// The value that puts a page without one in a group.
export function groupValue(
  p: DatabaseProperty,
  key: GroupKey,
  bucket: "day" | "week" | "month" | "year" = "month",
): PropertyValue | undefined {
  if (key === null) return null;
  switch (p.type) {
    case "select":
    case "status":
    case "text":
    case "url":
    case "email":
    case "phone":
      return key;
    case "number":
      return Number.isFinite(Number(key)) ? Number(key) : undefined;
    case "checkbox":
      return key === "true";
    case "date":
      return bucket === "year" ? `${key}-01-01` : bucket === "month" ? `${key}-01` : key;
    case "multiSelect":
    case "person":
    case "relation":
      return [key];
    default:
      return undefined;
  }
}

const listOf = (v: unknown): string[] =>
  Array.isArray(v) ? v.map(String) : typeof v === "string" ? [v] : [];

type DateBucket = NonNullable<GroupBy["dateBucket"]>;

// The day of another period that is as far into it, or its last one (Jan 31 → Feb 28).
function dayInPeriod(day: string, key: string, bucket: DateBucket): string {
  if (bucket === "day") return key;
  if (bucket === "week") return addDays(key, daysBetween(weekStart(day), day));
  const first = `${key}${bucket === "year" ? day.slice(4, 7) : ""}-01`;
  const last = addDays(shiftAnchor(first, "month", 1), -1);
  const same = `${first.slice(0, 8)}${day.slice(8, 10)}`;
  return same < last ? same : last;
}

// `current` with as little changed as puts it in the group: a list keeps its other values, a date
// its time, length and place in the period.
function valueInGroup(
  p: DatabaseProperty,
  { dateBucket = "month" }: GroupBy,
  key: GroupKey,
  current: unknown,
  from?: GroupKey,
): PropertyValue | undefined {
  if (LISTED.has(p.type)) {
    if (key === null && from === undefined) return null;
    const rest = listOf(current).filter((x) => x !== from && x !== key);
    const next = key === null ? rest : [...rest, key];
    return next.length > 0 ? next : null;
  }
  const days = p.type === "date" && key !== null ? span(current) : null;
  return days && key !== null
    ? moveDate(current, "move", days.start, dayInPeriod(days.start, key, dateBucket))
    : groupValue(p, key, dateBucket);
}

const BOUNDS = new Set<FilterOp>(["gte", "lte", "between"]);

// Values a filter implies, from the conditions that all have to hold. `who.me` is the user id for
// "me" conditions and `who.thisPage` the page the view is shown on for "this page" ones (each
// skipped when unknown).
export function impliedValues(
  node: FilterNode | null,
  properties: readonly DatabaseProperty[],
  who: { me: string | null; thisPage?: string | null },
  out: Record<string, PropertyValue> = {},
): Record<string, PropertyValue> {
  if (!node) return out;
  if (node.type === "group") {
    if (node.combinator === "and" || (node.combinator === "or" && node.children.length === 1))
      for (const c of node.children) impliedValues(c, properties, who, out);
    return out;
  }
  if (node.type !== "condition" || !isComplete(node)) return out;
  const p = properties.find((x) => x.id === node.propertyId);
  // Unique ids are assigned by createRow, never implied.
  if (!p || !isStoredType(p.type) || p.type === "uniqueId") return out;
  const values = conditionValues(node).flatMap((v) =>
    typeof v !== "object"
      ? [v]
      : "me" in v && who.me !== null
        ? [who.me]
        : "thisPage" in v && who.thisPage
          ? [who.thisPage]
          : [],
  );
  const [first] = values;
  if (first === undefined) return out;
  const current = out[p.id];
  if (LISTED.has(p.type) || p.type === "files") {
    const items = listOf(current);
    const wanted = node.op === "contains" ? [first] : node.op === "in" ? values : [];
    if (wanted.length > 0 && !wanted.some((v) => items.includes(String(v))))
      out[p.id] = [...items, String(first)];
  } else if (
    node.op === "eq" ||
    (node.op === "in" && !values.some((v) => v === current)) ||
    (p.type === "date" && BOUNDS.has(node.op) && current === undefined)
  )
    out[p.id] = first;
  return out;
}

// The values of a new page in a group (and sub-group) of the effective view, over those its filter
// implies (`out`).
export function groupedValues(
  properties: readonly DatabaseProperty[],
  pairs: readonly (readonly [GroupBy | null, GroupKey | undefined])[],
  out: Record<string, PropertyValue> = {},
): Record<string, PropertyValue> {
  for (const [g, key] of pairs) {
    if (!g || key === undefined) continue;
    const p = properties.find((x) => x.id === g.propertyId);
    const v = p && isStoredType(p.type) ? valueInGroup(p, g, key, out[p.id]) : undefined;
    if (p && v !== undefined) out[p.id] = v;
  }
  return out;
}

export type GroupMove = {
  groupBy: GroupBy | null;
  key: GroupKey | undefined;
  // The group it was in (list-valued properties keep their other values).
  from?: GroupKey | undefined;
};

// What moving a page between groups sets and unsets; null when a group is computed (cannot move).
export function groupMoveValues(
  properties: readonly DatabaseProperty[],
  rowProperties: Readonly<Record<string, unknown>>,
  moves: readonly GroupMove[],
): { set: Record<string, PropertyValue>; unset: string[] } | null {
  const set: Record<string, PropertyValue> = {};
  const unset: string[] = [];
  for (const { groupBy: g, key, from } of moves) {
    if (!g || key === undefined) continue;
    const p = properties.find((x) => x.id === g.propertyId);
    if (!p || !isStoredType(p.type)) return null;
    const v = valueInGroup(p, g, key, ownValue(rowProperties, p.key), from);
    if (v === undefined) continue;
    if (v === null) unset.push(p.id);
    else set[p.id] = v;
  }
  return { set, unset };
}
