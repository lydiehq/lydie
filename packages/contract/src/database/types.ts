import type { FilterOp, PropertyType } from "./entities.ts";

const TEXT: FilterOp[] = [
  "eq",
  "neq",
  "contains",
  "notContains",
  "startsWith",
  "endsWith",
  "isEmpty",
  "isNotEmpty",
];
const ORDERED: FilterOp[] = [
  "eq",
  "neq",
  "lt",
  "lte",
  "gt",
  "gte",
  "between",
  "isEmpty",
  "isNotEmpty",
];
const CHOICE: FilterOp[] = ["eq", "neq", "in", "notIn", "isEmpty", "isNotEmpty"];
const LIST: FilterOp[] = ["contains", "notContains", "in", "notIn", "isEmpty", "isNotEmpty"];

// Of text, each item of the list.
const TEXTS: FilterOp[] = [
  "contains",
  "notContains",
  "startsWith",
  "endsWith",
  "isEmpty",
  "isNotEmpty",
];

// What a property is filtered as: its type, or what a formula or rollup gives (`filterType`), which
// may be a list of values that are no options, people or pages.
export type FilterType = PropertyType | "list";

// Filter operators that make sense for a property type (what the filter UI offers). Dates read
// the operators as on / before / on or before / after / on or after; `in` on lists is "contains
// any of"; values may be relative dates and, for people, { me: true }.
export function operatorsFor(type: FilterType): readonly FilterOp[] {
  switch (type) {
    case "title":
    case "text":
    case "url":
    case "email":
    case "phone":
      return TEXT;
    case "number":
    case "uniqueId":
    case "date":
    case "createdTime":
    case "updatedTime":
      return ORDERED;
    case "select":
    case "status":
    case "createdBy":
    case "updatedBy":
      return CHOICE;
    case "multiSelect":
    case "person":
    case "relation":
    case "files":
      return LIST;
    case "list":
      return TEXTS;
    case "checkbox":
      return ["eq"];
    // Not known beforehand what it gives.
    case "formula":
    case "rollup":
      return [...new Set([...ORDERED, ...TEXT])];
    // A button has no value.
    case "button":
      return [];
  }
}

// Types whose numbers show in a number format (config.numberFormat, decimals, currency).
export function formatsNumbers(type: PropertyType): boolean {
  return type === "number" || type === "rollup" || type === "formula";
}

export function sortable(type: PropertyType): boolean {
  return type !== "files" && type !== "button";
}
