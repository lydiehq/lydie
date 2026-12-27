// The filter of a view as someone edits it on the phone: a list of conditions that all hold. What
// the desktop's builder nests (or-groups, expressions) stays as it is, as one entry of the list.
import { FilterNode, operatorsFor } from "@lydie/contract";
import type {
  DatabaseProperty,
  FilterCondition,
  FilterGroup,
  FilterOp,
  FilterScalar,
  PropertyType,
  RelativeDate,
} from "@lydie/contract";
import { formatDate, valueText } from "@lydie/contract/collection";

import { personName } from "./collection-row";
import type { Names } from "./collection-row";

// How a condition's value is picked; "presence": only whether there is one.
export type FilterKind =
  "options" | "people" | "checkbox" | "date" | "text" | "number" | "presence";

export function filterKind(type: PropertyType): FilterKind {
  switch (type) {
    case "select":
    case "status":
    case "multiSelect":
      return "options";
    case "person":
    case "createdBy":
    case "updatedBy":
      return "people";
    case "checkbox":
      return "checkbox";
    case "date":
    case "createdTime":
    case "updatedTime":
      return "date";
    case "title":
    case "text":
    case "url":
    case "email":
    case "phone":
      return "text";
    case "number":
    case "uniqueId":
      return "number";
    default:
      return "presence";
  }
}

export const canFilter = ({ type }: DatabaseProperty) => operatorsFor(type).length > 0;

const NO_VALUE: readonly FilterOp[] = ["isEmpty", "isNotEmpty"];
export const needsValue = (op: FilterOp) => !NO_VALUE.includes(op);

const OFFERED: Record<FilterKind, readonly FilterOp[]> = {
  options: ["eq", "neq", "contains", "notContains", ...NO_VALUE],
  people: ["eq", "neq", "contains", "notContains", ...NO_VALUE],
  checkbox: ["eq"],
  date: ["eq", "lt", "gt", "lte", "gte", ...NO_VALUE],
  text: ["contains", "notContains", "eq", ...NO_VALUE],
  number: ["eq", "neq", "gt", "lt", "gte", "lte", ...NO_VALUE],
  presence: NO_VALUE,
};

export function offeredOps(type: PropertyType): FilterOp[] {
  const known = operatorsFor(type);
  return OFFERED[filterKind(type)].filter((op) => known.includes(op));
}

const LABELS: Record<FilterOp, string> = {
  eq: "is",
  neq: "is not",
  contains: "contains",
  notContains: "does not contain",
  startsWith: "starts with",
  endsWith: "ends with",
  lt: "<",
  lte: "≤",
  gt: ">",
  gte: "≥",
  between: "is between",
  in: "is",
  notIn: "is not",
  isEmpty: "is empty",
  isNotEmpty: "is not empty",
};
const DATE_LABELS: Partial<Record<FilterOp, string>> = {
  eq: "is on",
  neq: "is not on",
  lt: "is before",
  lte: "is on or before",
  gt: "is after",
  gte: "is on or after",
};

export function opLabel(op: FilterOp, type: PropertyType): string {
  return (filterKind(type) === "date" ? DATE_LABELS[op] : undefined) ?? LABELS[op];
}

// "is any of" is "is" with several values.
export function singleOp(op: FilterOp, type: PropertyType): FilterOp {
  if (op !== "in" && op !== "notIn") return op;
  const list = operatorsFor(type).includes("contains");
  return op === "in" ? (list ? "contains" : "eq") : list ? "notContains" : "neq";
}

export function conditionValues({ value }: FilterCondition): FilterScalar[] {
  const values =
    value === undefined || value === null ? [] : Array.isArray(value) ? value : [value];
  return values.filter((each) => each !== "");
}

// Null while it has no value to compare with: such a condition would hide every page.
export function conditionOf(
  { id: propertyId, type }: Pick<DatabaseProperty, "id" | "type">,
  op: FilterOp,
  values: readonly FilterScalar[],
): FilterCondition | null {
  if (!needsValue(op)) return { type: "condition", propertyId, op };
  const [first] = values;
  if (first === undefined) return null;
  const kind = filterKind(type);
  if (values.length > 1 && (kind === "options" || kind === "people")) {
    const negative = op === "neq" || op === "notContains";
    return { type: "condition", propertyId, op: negative ? "notIn" : "in", value: [...values] };
  }
  return { type: "condition", propertyId, op, value: first };
}

const sameValue = (a: FilterScalar, b: FilterScalar) => JSON.stringify(a) === JSON.stringify(b);

export const hasValue = (values: readonly FilterScalar[], value: FilterScalar) =>
  values.some((each) => sameValue(each, value));

export const toggledValue = (values: readonly FilterScalar[], value: FilterScalar) =>
  hasValue(values, value) ? values.filter((each) => !sameValue(each, value)) : [...values, value];

const relative = (amount: number, unit: "day" | "week" | "month"): RelativeDate =>
  amount === 0 ? { relative: "today" } : { relative: "today", amount, unit };

export const RELATIVE_DAYS: readonly { label: string; value: RelativeDate }[] = [
  { label: "Today", value: relative(0, "day") },
  { label: "Tomorrow", value: relative(1, "day") },
  { label: "Yesterday", value: relative(-1, "day") },
  { label: "One week from now", value: relative(1, "week") },
  { label: "One week ago", value: relative(-1, "week") },
  { label: "One month from now", value: relative(1, "month") },
  { label: "One month ago", value: relative(-1, "month") },
];

function dayText({ relative: from, amount = 0, unit = "day" }: RelativeDate): string {
  if (amount === 0) return from === "now" ? "now" : "today";
  const known = RELATIVE_DAYS.find(({ value }) => value.amount === amount && value.unit === unit);
  if (known && from === "today") return known.label.toLowerCase();
  const count = Math.abs(amount);
  return `${count} ${unit}${count === 1 ? "" : "s"} ${amount < 0 ? "ago" : "from now"}`;
}

function valueLabel(property: DatabaseProperty, value: FilterScalar, names: Names): string {
  if (typeof value === "boolean") return value ? "checked" : "not checked";
  if (typeof value === "object") return "me" in value ? "Me" : dayText(value);
  const kind = filterKind(property.type);
  if (kind === "people") return personName(names, String(value)) ?? "someone";
  if (kind === "date") return formatDate(String(value));
  return kind === "number" ? valueText(property, value) : String(value);
}

// "Status is Todo, Doing"
export function conditionText(
  condition: FilterCondition,
  properties: readonly DatabaseProperty[],
  names: Names,
): string {
  const property = properties.find((p) => p.id === condition.propertyId);
  if (!property) return "A property that is gone";
  const { type, name } = property;
  const said = `${name} ${opLabel(singleOp(condition.op, type), type)}`;
  if (!needsValue(condition.op)) return said;
  const values = conditionValues(condition);
  if (type === "relation")
    return `${said} ${values.length === 1 ? "1 page" : `${values.length} pages`}`;
  const between = condition.op === "between" ? " and " : ", ";
  return `${said} ${values.map((value) => valueLabel(property, value, names)).join(between) || "…"}`;
}

function toList(filter: FilterNode | null): FilterGroup {
  if (filter?.type === "group") {
    if (filter.combinator === "and") return filter;
    if (filter.combinator === "or" && filter.children.length <= 1)
      return { ...filter, combinator: "and" };
  }
  return { type: "group", combinator: "and", children: filter ? [filter] : [] };
}

// What has to hold, in order; an entry's place is its index for `withEntry`.
export const filterEntries = (filter: FilterNode | null): readonly FilterNode[] =>
  toList(filter).children;

// The filter with an entry replaced (or added, for the place after the last); null takes it out.
export function withEntry(
  filter: FilterNode | null,
  index: number,
  entry: FilterNode | null,
): FilterNode | null {
  const list = toList(filter);
  const children = [...list.children];
  children.splice(index, 1, ...(entry ? [entry] : []));
  return children.length === 0 ? null : { ...list, children };
}

// A filter nested as deep as one may be has no room for another condition around it.
export function takesEntry(filter: FilterNode | null, propertyId: string): boolean {
  const entry: FilterNode = { type: "condition", propertyId, op: "isEmpty" };
  return FilterNode.safeParse(withEntry(filter, filterEntries(filter).length, entry)).success;
}

export function ruleCount(node: FilterNode): number {
  if (node.type !== "group") return 1;
  return node.children.reduce((count, child) => count + ruleCount(child), 0);
}
