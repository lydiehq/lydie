// Derived view state: columns in order, the table's flattened items (group headers, rows, "new"
// rows), group labels and column summaries. Pure functions.
import { summaryValue } from "../database/index.ts";
import type {
  DatabaseDefinition,
  DatabaseProperty,
  DatabaseView,
  GroupKey,
  SummaryName,
  SummaryValue,
  ViewColumn,
  ViewGroup,
  ViewRow,
} from "../database/index.ts";
import { bucketLabel, isDateGrouping } from "./group-order.ts";
import { formatNumber, isInstantType, numberConfig, rowValue, valueText } from "./values.ts";
import { PAGE, windowFor } from "./virtual.ts";

export const DEFAULT_WIDTH = 180;
export const TITLE_WIDTH = 280;

export type Column = { property: DatabaseProperty; width: number; visible: boolean };

export function titleProperty(definition: DatabaseDefinition): DatabaseProperty | null {
  return definition.properties.find((p) => p.type === "title") ?? null;
}

// Every property in the view's order (title first), with visibility and width. A property the
// view does not list is shown, except on a calendar, whose items stay a title until asked for more.
export function allColumns(definition: DatabaseDefinition, view: DatabaseView): Column[] {
  const byId = new Map(definition.properties.map((p) => [p.id, p]));
  const listed = view.config.columns.filter((c) => byId.has(c.propertyId));
  const seen = new Set(listed.map((c) => c.propertyId));
  const unlisted = view.type !== "calendar";
  const rest: ViewColumn[] = definition.properties
    .filter((p) => !seen.has(p.id))
    .map((p) => ({ propertyId: p.id, visible: unlisted }));
  const columns = [...listed, ...rest].map((c) => {
    const property = byId.get(c.propertyId)!;
    return {
      property,
      visible: property.type === "title" ? true : c.visible,
      width: c.width ?? (property.type === "title" ? TITLE_WIDTH : DEFAULT_WIDTH),
    };
  });
  const title = columns.findIndex((c) => c.property.type === "title");
  if (title > 0) columns.unshift(...columns.splice(title, 1));
  return columns;
}

export function visibleColumns(definition: DatabaseDefinition, view: DatabaseView): Column[] {
  return allColumns(definition, view).filter((c) => c.visible);
}

// What a calendar item shows under its title: not the date that places it, and no buttons, which
// do not fit a day's cell.
export function calendarColumns(
  definition: DatabaseDefinition,
  view: DatabaseView,
  datePropertyId: string,
): Column[] {
  return visibleColumns(definition, view).filter(
    (c) =>
      c.property.type !== "title" &&
      c.property.type !== "button" &&
      c.property.id !== datePropertyId,
  );
}

// The `columns` config after a change to one column (keeps every column listed so order sticks).
export function withColumn(
  columns: readonly Column[],
  propertyId: string,
  patch: Partial<Pick<ViewColumn, "visible" | "width">>,
): ViewColumn[] {
  return columns.map((c) => {
    const base: ViewColumn = {
      propertyId: c.property.id,
      visible: c.visible,
      ...(c.width !== (c.property.type === "title" ? TITLE_WIDTH : DEFAULT_WIDTH)
        ? { width: c.width }
        : {}),
    };
    return c.property.id === propertyId ? { ...base, ...patch } : base;
  });
}

// Moves `propertyId` before `beforeId` (or to the end).
export function movedColumns(
  columns: readonly Column[],
  propertyId: string,
  beforeId: string | null,
): ViewColumn[] {
  const config = withColumn(columns, propertyId, {});
  const moving = config.find((c) => c.propertyId === propertyId);
  if (!moving) return config;
  const rest = config.filter((c) => c.propertyId !== propertyId);
  const at = beforeId ? rest.findIndex((c) => c.propertyId === beforeId) : -1;
  rest.splice(at === -1 ? rest.length : at, 0, moving);
  return rest;
}

export type TableItem =
  | { kind: "group"; group: ViewGroup; collapsed: boolean }
  | { kind: "row"; position: number; group: GroupKey }
  | { kind: "add"; group: GroupKey | undefined };

// What a virtualised view lays out before its rows: the total and the groups. The same object while
// they do not change, so the items stay put. A result that is loading has nothing that can stand in
// for it (`createWindowCache`), so neither can the shape before it.
export type ViewShape = { total: number; groups: readonly ViewGroup[]; pending: boolean };

export const PENDING_SHAPE: ViewShape = { total: 0, groups: [], pending: true };

export function shapeOf(
  shape: ViewShape,
  result: { isLoading: boolean; total: number; groups: readonly ViewGroup[] },
): ViewShape {
  if (result.isLoading) return PENDING_SHAPE;
  if (!shape.pending && shape.total === result.total && sameGroups(shape.groups, result.groups))
    return shape;
  return { total: result.total, groups: result.groups, pending: false };
}

function sameGroups(a: readonly ViewGroup[], b: readonly ViewGroup[]) {
  return (
    a.length === b.length &&
    a.every(
      (g, i) =>
        g.key === b[i]!.key &&
        g.subKey === b[i]!.subKey &&
        g.label === b[i]!.label &&
        g.subLabel === b[i]!.subLabel &&
        g.count === b[i]!.count &&
        g.start === b[i]!.start,
    )
  );
}

export type DataWindow = { offset: number; limit: number };

export const FIRST_WINDOW: DataWindow = { offset: 0, limit: 2 * PAGE };

// The window to load for the items [start, end) on screen: `asked` for as long as it holds what they
// show and a page either side. The items come from a total that may be old, as a window left a moment
// ago still says it. So the total alone never moves the window: each would send the screen to the
// other. Items past the end show nothing, and move nothing. Groups can still disagree on where a page
// is: who calls this moves only so often in one turn.
export function dataWindow(
  asked: DataWindow,
  items: readonly TableItem[],
  start: number,
  end: number,
): DataWindow {
  let first = Number.POSITIVE_INFINITY;
  let last = 0;
  for (let i = start; i < end; i++) {
    const item = items[i];
    if (item?.kind === "row") {
      first = Math.min(first, item.position);
      last = Math.max(last, item.position + 1);
    }
  }
  if (last === 0) return asked;
  const isHeld =
    asked.offset <= Math.max(0, first - PAGE) && asked.offset + asked.limit >= last + PAGE;
  return isHeld ? asked : windowFor(first, last);
}

// Group headers, row slots (positions in the ordered result) and a "New" row per group.
export function tableItems(
  total: number,
  groups: readonly ViewGroup[],
  grouped: boolean,
  collapsed: readonly GroupKey[],
): TableItem[] {
  if (!grouped) {
    const items: TableItem[] = Array.from({ length: total }, (_, position) => ({
      kind: "row" as const,
      position,
      group: null,
    }));
    items.push({ kind: "add", group: undefined });
    return items;
  }
  const items: TableItem[] = [];
  for (const group of groups) {
    if (group.subKey !== null) continue;
    const isCollapsed = collapsed.includes(group.key);
    items.push({ kind: "group", group, collapsed: isCollapsed });
    if (isCollapsed) continue;
    for (let i = 0; i < group.count; i++) {
      items.push({ kind: "row", position: group.start + i, group: group.key });
    }
    items.push({ kind: "add", group: group.key });
  }
  return items;
}

// Row slots to draw before the first result says how many pages there are: no page is at these
// positions yet, so each draws as a placeholder.
export function placeholderItems(count: number): TableItem[] {
  return Array.from({ length: count }, (_, position) => ({
    kind: "row" as const,
    position,
    group: null,
  }));
}

// `label`: the group's own (ViewGroup.label), where its key is an id. `spansYears`: of all the view's
// groups (`groupsSpanYears`).
export function groupLabel(
  key: GroupKey,
  property: DatabaseProperty | undefined,
  label: string | undefined,
  spansYears: boolean,
): string {
  if (key === null) return property ? `No ${property.name}` : "No value";
  if (property?.type === "checkbox") return key === "true" ? "Checked" : "Unchecked";
  if (isDateGrouping(property)) return bucketLabel(key, spansYears);
  return label === undefined ? key : label || "Untitled";
}

export const SUMMARY_LABELS: Record<SummaryName, string> = {
  Count: "Count all",
  Filled: "Count values",
  Empty: "Count empty",
  Unique: "Count unique",
  Sum: "Sum",
  Average: "Average",
  Median: "Median",
  Min: "Min",
  Max: "Max",
  Range: "Range",
  Checked: "Checked",
  Unchecked: "Unchecked",
  PercentChecked: "Percent checked",
  Earliest: "Earliest date",
  Latest: "Latest date",
};

export function summariesFor(property: DatabaseProperty): SummaryName[] {
  const common: SummaryName[] = ["Count", "Filled", "Empty", "Unique"];
  switch (property.type) {
    case "number":
    case "rollup":
    case "formula":
      return [...common, "Sum", "Average", "Median", "Min", "Max", "Range"];
    case "checkbox":
      return ["Count", "Checked", "Unchecked", "PercentChecked"];
    case "date":
    case "createdTime":
    case "updatedTime":
      return [...common, "Earliest", "Latest"];
    default:
      return common;
  }
}

// A summary's number in the column's format. Whole numbers still average to a fraction.
function summaryNumber(n: number, property: DatabaseProperty, between = false): string {
  const config = numberConfig(property);
  const { numberFormat = "number", decimals } = config;
  const plain = numberFormat === "number" && decimals === undefined;
  if (plain || (between && numberFormat === "integer")) return String(Math.round(n * 100) / 100);
  return formatNumber(n, config);
}

// One column's summary, from the value the backend computed or `summaryValue` over the rows.
export function formatSummary(
  name: string,
  property: DatabaseProperty,
  value: SummaryValue | undefined,
): string {
  if (value === undefined) return "";
  if (value === null) return "–";
  switch (name as SummaryName) {
    case "Sum":
    case "Min":
    case "Max":
    case "Range":
      return summaryNumber(Number(value), property);
    case "Average":
    case "Median":
      return summaryNumber(Number(value), property, true);
    case "PercentChecked":
      return `${Math.round(Number(value) * 100)}%`;
    case "Earliest":
    case "Latest":
      return valueText(
        isInstantType(property.type) ? property : { ...property, type: "date" },
        value,
      );
    default:
      return String(value);
  }
}

// One column's summary over all rows of the view.
export function summarize(
  name: string,
  property: DatabaseProperty,
  rows: readonly ViewRow[],
): string {
  return formatSummary(
    name,
    property,
    summaryValue(
      name,
      property.type,
      rows.map((row) => rowValue(property, row)),
    ),
  );
}
