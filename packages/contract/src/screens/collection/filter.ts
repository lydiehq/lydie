import {
  chipOpLabel,
  countConditions,
  formatDate,
  isMultiValueType,
  needsValue,
  relativeLabel,
  valueLabel,
  withValues,
} from "../../collection/index.ts";
// The filter of a view as someone edits it on the phone: a list of conditions that all hold. What
// the desktop's builder nests (or-groups, expressions) stays as it is, as one entry of the list.
import { FilterNode, operatorsFor } from "../../database/index.ts";
import type {
  DatabaseProperty,
  DatabaseView,
  FilterCondition,
  FilterGroup,
  FilterOp,
  FilterScalar,
  PropertyType,
  Sort,
} from "../../database/index.ts";
import { personName } from "./values.ts";
import type { Names } from "./values.ts";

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

export function conditionValues({ value }: FilterCondition): FilterScalar[] {
  const values =
    value === undefined || value === null ? [] : Array.isArray(value) ? value : [value];
  return values.filter((each) => each !== "");
}

// The operator with one value: "is any of" is picked as "is".
export const singleOp = (condition: FilterCondition, type: PropertyType): FilterOp =>
  withValues(condition, type, conditionValues(condition).slice(0, 1)).op;

// Null while it has no value to compare with: such a condition would hide every page.
export function conditionOf(
  { id: propertyId, type }: Pick<DatabaseProperty, "id" | "type">,
  op: FilterOp,
  values: readonly FilterScalar[],
): FilterCondition | null {
  const condition: FilterCondition = { type: "condition", propertyId, op };
  if (!needsValue(op)) return condition;
  const [first] = values;
  if (first === undefined) return null;
  return isMultiValueType(type)
    ? withValues(condition, type, values)
    : { ...condition, value: first };
}

const sameValue = (a: FilterScalar, b: FilterScalar) => JSON.stringify(a) === JSON.stringify(b);

export const hasValue = (values: readonly FilterScalar[], value: FilterScalar) =>
  values.some((each) => sameValue(each, value));

export const toggledValue = (values: readonly FilterScalar[], value: FilterScalar) =>
  hasValue(values, value) ? values.filter((each) => !sameValue(each, value)) : [...values, value];

function valueText(property: DatabaseProperty, value: FilterScalar, names: Names): string {
  if (typeof value === "boolean") return value ? "checked" : "not checked";
  if (typeof value === "object") return "me" in value ? "Me" : relativeLabel(value).toLowerCase();
  const kind = filterKind(property.type);
  if (kind === "people") return personName(names, String(value)) ?? "someone";
  if (kind === "date") return formatDate(String(value));
  return kind === "number" ? valueLabel(value, property) : String(value);
}

// "Status is any of Todo, Doing"
export function conditionText(
  condition: FilterCondition,
  properties: readonly DatabaseProperty[],
  names: Names,
): string {
  const property = properties.find((p) => p.id === condition.propertyId);
  if (!property) return "A property that is gone";
  const { type, name } = property;
  const said = `${name} ${chipOpLabel(condition, type)}`;
  if (!needsValue(condition.op)) return said;
  const values = conditionValues(condition);
  if (type === "relation")
    return `${said} ${values.length === 1 ? "1 page" : `${values.length} pages`}`;
  const between = condition.op === "between" ? " and " : ", ";
  return `${said} ${values.map((value) => valueText(property, value, names)).join(between) || "…"}`;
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
  // 0: beside what is there.
  replaces: 0 | 1 = 1,
): FilterNode | null {
  const list = toList(filter);
  const children = [...list.children];
  children.splice(index, replaces, ...(entry ? [entry] : []));
  return children.length === 0 ? null : { ...list, children };
}

// A filter nested as deep as one may be has no room for another condition around it.
export function takesEntry(filter: FilterNode | null, propertyId: string): boolean {
  const entry: FilterNode = { type: "condition", propertyId, op: "isEmpty" };
  return FilterNode.safeParse(withEntry(filter, filterEntries(filter).length, entry)).success;
}

// A view's sorts and filters, one by one in words.
export function narrowing(
  { config: { filter, sorts } }: Pick<DatabaseView, "config">,
  properties: readonly DatabaseProperty[],
  names: Names,
): string[] {
  return [
    ...sorts.map((sort) => sortText(sort, properties)),
    ...filterEntries(filter).map((entry) => entryText(entry, properties, names)),
  ];
}

export function sortText({ propertyId, direction }: Sort, properties: readonly DatabaseProperty[]) {
  const name = properties.find((p) => p.id === propertyId)?.name ?? "A property that is gone";
  return `${name}, ${direction === "asc" ? "ascending" : "descending"}`;
}

export function entryText(
  entry: FilterNode,
  properties: readonly DatabaseProperty[],
  names: Names,
): string {
  if (entry.type === "condition") return conditionText(entry, properties, names);
  const rules = countConditions(entry);
  return `Advanced filter, ${rules === 1 ? "1 rule" : `${rules} rules`}`;
}
