// A filter as the builder edits it: a view filter as a root "and"/"or" group whose children are
// conditions and (up to two levels of) nested groups, edited by path. Pure functions; the UI turns
// each change into one `database.updateView`.
import { operatorsFor } from "../database/index.ts";
import type {
  FilterCondition,
  FilterGroup,
  FilterNode,
  FilterOp,
  FilterScalar,
  FilterType,
  FilterValue,
  RelativeDate,
} from "../database/index.ts";
import { parseBooleanText } from "./parse.ts";

export type Path = readonly number[];

// Nested groups allowed below the root (the contract's filter schema has three levels).
export const MAX_GROUP_DEPTH = 2;

export function toRoot(filter: FilterNode | null | undefined): FilterGroup {
  if (!filter) return { type: "group", combinator: "and", children: [] };
  if (filter.type === "group" && filter.combinator !== "not") return filter;
  return { type: "group", combinator: "and", children: [filter] };
}

// What gets saved: null for an empty filter, the root group otherwise. `complete` leaves out the
// conditions still being written.
export function fromRoot(root: FilterGroup, options?: { complete: boolean }): FilterNode | null {
  if (options?.complete) return completeFilter(root);
  return root.children.length === 0 ? null : root;
}

// A filter without the conditions that say nothing yet (isComplete): what a view is narrowed by.
export function completeFilter(node: FilterNode): FilterNode | null {
  if (node.type === "condition") return isComplete(node) ? node : null;
  if (node.type !== "group") return node;
  const children = node.children.flatMap((child) => completeFilter(child) ?? []);
  return children.length === 0 ? null : { ...node, children };
}

export function nodeAt(root: FilterGroup, path: Path): FilterNode | null {
  let node: FilterNode = root;
  for (const i of path) {
    if (node.type !== "group") return null;
    const next: FilterNode | undefined = node.children[i];
    if (!next) return null;
    node = next;
  }
  return node;
}

function replaceAt(root: FilterGroup, path: Path, fn: (node: FilterNode) => FilterNode | null) {
  const walk = (node: FilterNode, depth: number): FilterNode | null => {
    if (depth === path.length) return fn(node);
    if (node.type !== "group") return node;
    const index = path[depth]!;
    const children: FilterNode[] = [];
    node.children.forEach((child, i) => {
      const next = i === index ? walk(child, depth + 1) : child;
      if (next) children.push(next);
    });
    return { ...node, children };
  };
  return (walk(root, 0) as FilterGroup | null) ?? toRoot(null);
}

export function addCondition(root: FilterGroup, groupPath: Path, condition: FilterCondition) {
  return replaceAt(root, groupPath, (node) =>
    node.type === "group" ? { ...node, children: [...node.children, condition] } : node,
  );
}

export function canAddGroup(groupPath: Path): boolean {
  return groupPath.length < MAX_GROUP_DEPTH;
}

export function addGroup(root: FilterGroup, groupPath: Path, condition: FilterCondition) {
  if (!canAddGroup(groupPath)) return root;
  return replaceAt(root, groupPath, (node) =>
    node.type === "group"
      ? {
          ...node,
          children: [
            ...node.children,
            {
              type: "group",
              combinator: node.combinator === "and" ? "or" : "and",
              children: [condition],
            },
          ],
        }
      : node,
  );
}

// Removes a node; a nested group left empty goes too.
export function removeAt(root: FilterGroup, path: Path): FilterGroup {
  if (path.length === 0) return toRoot(null);
  let next = replaceAt(root, path, () => null);
  for (let depth = path.length - 1; depth > 0; depth--) {
    const parent = path.slice(0, depth);
    const node = nodeAt(next, parent);
    if (node?.type === "group" && node.children.length === 0)
      next = replaceAt(next, parent, () => null);
  }
  return next;
}

export function updateCondition(
  root: FilterGroup,
  path: Path,
  patch: Partial<Omit<FilterCondition, "type">>,
): FilterGroup {
  return replaceAt(root, path, (node) => {
    if (node.type !== "condition") return node;
    const next: FilterCondition = { ...node, ...patch };
    if (!needsValue(next.op)) delete next.value;
    return next;
  });
}

export function setCombinator(root: FilterGroup, groupPath: Path, combinator: "and" | "or") {
  return replaceAt(root, groupPath, (node) =>
    node.type === "group" ? { ...node, combinator } : node,
  );
}

type Arity = "none" | "one" | "many" | "pair";

function arityOf(op: FilterOp): Arity {
  switch (op) {
    case "isEmpty":
    case "isNotEmpty":
      return "none";
    case "in":
    case "notIn":
      return "many";
    case "between":
      return "pair";
    default:
      return "one";
  }
}

export const needsValue = (op: FilterOp): boolean => arityOf(op) !== "none";

export function conditionValues({ value }: Pick<FilterCondition, "value">): FilterScalar[] {
  const values =
    value === undefined || value === null ? [] : Array.isArray(value) ? value : [value];
  return values.filter((each) => each !== "");
}

const VALUES_NEEDED: Record<Arity, number> = { none: 0, one: 1, many: 1, pair: 2 };

// Whether a condition has what its operator compares with. One that has not says nothing yet: it
// must not narrow a view, nor set anything on a new page.
export const isComplete = (condition: Pick<FilterCondition, "op" | "value">): boolean =>
  conditionValues(condition).length >= VALUES_NEEDED[arityOf(condition.op)];

export function countConditions(node: FilterNode | null | undefined): number {
  if (!node) return 0;
  if (node.type === "group") return node.children.reduce((n, c) => n + countConditions(c), 0);
  return 1;
}

// A new condition on a property: its first operator and a neutral value.
export function defaultCondition(property: { id: string; type: FilterType }): FilterCondition {
  const op = filterOps(property.type)[0] ?? "eq";
  if (property.type === "checkbox")
    return { type: "condition", propertyId: property.id, op, value: true };
  if (op === "isEmpty" || op === "isNotEmpty")
    return { type: "condition", propertyId: property.id, op };
  return { type: "condition", propertyId: property.id, op, value: defaultValue(property.type, op) };
}

// How a condition's value is picked; "presence": only whether there is one.
export type FilterKind =
  "options" | "people" | "pages" | "checkbox" | "date" | "text" | "number" | "presence";

export function filterKind(type: FilterType): FilterKind {
  switch (type) {
    case "select":
    case "status":
    case "multiSelect":
      return "options";
    case "person":
    case "createdBy":
    case "updatedBy":
      return "people";
    case "relation":
      return "pages";
    case "checkbox":
      return "checkbox";
    case "date":
    case "createdTime":
    case "updatedTime":
      return "date";
    case "number":
    case "uniqueId":
      return "number";
    case "files":
    case "button":
      return "presence";
    default:
      return "text";
  }
}

// The operators a filter offers: those of the type that its kind has a value for.
export function filterOps(type: FilterType): readonly FilterOp[] {
  const ops = operatorsFor(type);
  return filterKind(type) === "presence" ? ops.filter((op) => !needsValue(op)) : ops;
}

// A checkbox's value, also as typed ("no").
export const isUnchecked = (value: unknown): boolean =>
  value !== undefined && value !== null && parseBooleanText(String(value)) === false;

const sameValue = (a: FilterScalar, b: FilterScalar) => JSON.stringify(a) === JSON.stringify(b);

export const hasValue = (values: readonly FilterScalar[], value: FilterScalar) =>
  values.some((each) => sameValue(each, value));

export const toggledValue = (values: readonly FilterScalar[], value: FilterScalar) =>
  hasValue(values, value) ? values.filter((each) => !sameValue(each, value)) : [...values, value];

export function defaultValue(type: FilterType, op: FilterOp): FilterValue {
  const kind = filterKind(type);
  switch (arityOf(op)) {
    case "none":
      return null;
    case "many":
      return [];
    case "pair":
      return kind === "date"
        ? [{ relative: "today" }, { relative: "today", amount: 7, unit: "day" }]
        : [];
    case "one":
      return kind === "checkbox" ? true : kind === "number" ? null : "";
  }
}

const DATE_TYPES = new Set<FilterType>(["date", "createdTime", "updatedTime"]);
const LIST_TYPES = new Set<FilterType>(["multiSelect", "person", "relation", "files"]);

// How an operator reads for a property type (dates read before/after, lists contain).
export function opLabel(op: FilterOp, type: FilterType): string {
  const date = DATE_TYPES.has(type);
  switch (op) {
    case "eq":
      return type === "checkbox" ? "is" : date ? "is on" : "is";
    case "neq":
      return date ? "is not on" : "is not";
    case "contains":
      return LIST_TYPES.has(type) ? "contains" : "contains";
    case "notContains":
      return "does not contain";
    case "startsWith":
      return "starts with";
    case "endsWith":
      return "ends with";
    case "lt":
      return date ? "is before" : "<";
    case "lte":
      return date ? "is on or before" : "≤";
    case "gt":
      return date ? "is after" : ">";
    case "gte":
      return date ? "is on or after" : "≥";
    case "between":
      return "is between";
    case "in":
      return LIST_TYPES.has(type) ? "contains any of" : "is any of";
    case "notIn":
      return LIST_TYPES.has(type) ? "contains none of" : "is none of";
    case "isEmpty":
      return "is empty";
    case "isNotEmpty":
      return "is not empty";
  }
}

export const RELATIVE_DATES: readonly { label: string; value: RelativeDate }[] = [
  { label: "Today", value: { relative: "today" } },
  { label: "Tomorrow", value: { relative: "today", amount: 1, unit: "day" } },
  { label: "Yesterday", value: { relative: "today", amount: -1, unit: "day" } },
  { label: "One week ago", value: { relative: "today", amount: -1, unit: "week" } },
  { label: "One week from now", value: { relative: "today", amount: 1, unit: "week" } },
  { label: "One month ago", value: { relative: "today", amount: -1, unit: "month" } },
  { label: "One month from now", value: { relative: "today", amount: 1, unit: "month" } },
];

export function isRelativeDate(value: unknown): value is RelativeDate {
  return typeof value === "object" && value !== null && "relative" in value;
}

export function relativeLabel(value: RelativeDate): string {
  const known = RELATIVE_DATES.find(
    (r) =>
      r.value.relative === value.relative &&
      (r.value.amount ?? 0) === (value.amount ?? 0) &&
      (r.value.unit ?? "day") === (value.unit ?? "day"),
  );
  if (known) return known.label;
  const amount = value.amount ?? 0;
  if (amount === 0) return value.relative === "now" ? "Now" : "Today";
  return `${Math.abs(amount)} ${value.unit ?? "day"}${Math.abs(amount) === 1 ? "" : "s"} ${amount < 0 ? "ago" : "from now"}`;
}
