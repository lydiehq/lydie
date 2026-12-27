// The values of one row: what each says, and what an edit makes of it. The runtime checks and
// converts what is written (`database.setValues`) and keeps the other side of a two-way relation.
import { parseActorRef, STATUS_GROUPS, statusGroupOf } from "@lydie/contract";
import type {
  Color,
  DatabaseDefinition,
  DatabaseProperty,
  Document,
  PropertyValue,
  ViewRow,
} from "@lydie/contract";
import {
  isEmptyValue,
  joinDate,
  layoutOfPage,
  optionFor,
  optionsOf,
  parseDateText,
  parseDateValue,
  parseNumberInput,
  placeProperties,
  relatedRows,
  rowValue,
  titleProperty,
  valueText,
  withSearch,
} from "@lydie/contract/collection";
import type { ViewParams } from "@lydie/contract/collection";

import type { Asking } from "./collection";
import type { Core } from "./core-host";

export type Names = ReadonlyMap<string, string>;

// A person by user id, or the app of an agent; null for someone this phone does not know.
export function personName(names: Names, ref: string): string | null {
  const known = names.get(ref);
  if (known) return known;
  const actor = parseActorRef(ref);
  return actor.type === "agent" ? actor.app : null;
}

export type RowValue = {
  key: string;
  text: string;
  // Set for an option, which shows as a chip.
  color?: Color;
  // A linked page.
  page?: true;
};

const listOf = (value: unknown): string[] =>
  Array.isArray(value) ? value.map(String) : isEmptyValue(value) ? [] : [String(value)];

// What a value says; nothing for an empty one.
export function valueParts(property: DatabaseProperty, row: ViewRow, names: Names): RowValue[] {
  const value = rowValue(property, row);
  if (isEmptyValue(value)) return [];
  const { id } = property;
  const say = (text: string) => (text ? [{ key: id, text }] : []);
  switch (property.type) {
    case "select":
    case "status":
    case "multiSelect":
      return listOf(value).map((name) => ({
        key: `${id}:${name}`,
        text: name,
        color: optionFor(property, name)?.color ?? "default",
      }));
    case "files": {
      const count = listOf(value).length;
      return say(count === 1 ? "1 file" : `${count} files`);
    }
    case "person":
    case "createdBy":
    case "updatedBy":
      return say(
        listOf(value)
          .flatMap((ref) => personName(names, ref) ?? [])
          .join(", "),
      );
    case "relation":
      return (relatedRows(property, row) ?? []).map((page) => ({
        key: `${id}:${page.id}`,
        text: page.title || "Untitled",
        page: true,
      }));
    default:
      return say(valueText(property, value));
  }
}

// What a row's second line says.
export function rowValues(
  properties: readonly DatabaseProperty[],
  row: ViewRow,
  names: Names,
): RowValue[] {
  return properties.flatMap((property): RowValue[] => {
    if (property.type !== "checkbox") return valueParts(property, row, names);
    // "Yes" alone would not say what is: the property's name does.
    return rowValue(property, row) === true
      ? [{ key: property.id, text: `✓ ${property.name}` }]
      : [];
  });
}

// A list's row has its first checkbox at the front, to be ticked there; the others are values.
export function leadingCheck(properties: readonly DatabaseProperty[]): {
  check: DatabaseProperty | undefined;
  rest: readonly DatabaseProperty[];
} {
  const check = properties.find((property) => property.type === "checkbox");
  return { check, rest: check ? properties.filter((p) => p !== check) : properties };
}

// A page as a row of its collection. `rows`: the live view of that one row, for what is computed;
// the page's own values are newer than it while a write is on its way.
export function pageRow(page: Document, rows: readonly ViewRow[]): ViewRow {
  return {
    id: page.id,
    title: page.title,
    sortKey: page.sortKey,
    properties: page.properties,
    createdAt: page.createdAt,
    updatedAt: page.updatedAt,
    createdBy: page.createdBy ?? null,
    updatedBy: page.updatedBy ?? null,
    group: null,
    subGroup: null,
    computed: rows.find((row) => row.id === page.id)?.computed ?? {},
  };
}

// How many properties stand above a page's text; the others are behind "more".
export const HEAD_PROPERTIES = 6;

// The properties above a page's text, pinned ones first, and how many are left out. It follows from
// the collection and the page alone, so the head has its height before any value is read.
export function headProperties(
  definition: DatabaseDefinition,
  page: Pick<Document, "properties">,
  limit = HEAD_PROPERTIES,
): { shown: DatabaseProperty[]; more: number } {
  const { pinned, shown, hidden } = placeProperties(
    definition.properties,
    layoutOfPage(definition, page),
  );
  const all = [...pinned, ...shown];
  // "1 more" would take the line of the one it hides.
  const cut = all.length > limit + 1 || (hidden.length > 0 && all.length > limit);
  const kept = cut ? all.slice(0, limit) : all;
  return { shown: kept, more: all.length - kept.length + hidden.length };
}

export function allProperties(
  definition: DatabaseDefinition,
  page: Pick<Document, "properties">,
): DatabaseProperty[] {
  const placed = placeProperties(definition.properties, layoutOfPage(definition, page));
  return [...placed.pinned, ...placed.shown, ...placed.hidden];
}

export async function setValue(
  core: Pick<Core, "runtime">,
  property: Pick<DatabaseProperty, "id" | "databaseId">,
  rowId: string,
  value: PropertyValue,
): Promise<void> {
  await core.runtime.execute("database.setValues", {
    databaseId: property.databaseId,
    rowIds: [rowId],
    set: { [property.id]: value },
  });
}

export async function pressButton(
  core: Pick<Core, "runtime">,
  propertyId: string,
  rowId: string,
): Promise<void> {
  await core.runtime.execute("database.pressButton", { propertyId, rowId });
}

// What a text or number field starts with.
export const fieldText = (value: unknown): string => (isEmptyValue(value) ? "" : String(value));

// What was typed as the value to write; undefined for text that is no number.
export function typedValue(
  type: DatabaseProperty["type"],
  text: string,
): PropertyValue | undefined {
  if (text.trim() === "") return null;
  return type === "number" ? (parseNumberInput(text) ?? undefined) : text;
}

const orNull = (list: string[]): PropertyValue => (list.length > 0 ? list : null);

// A list with `item` in or out of it; with `one`, only that item.
export function toggled(value: unknown, item: string, one = false): PropertyValue {
  const list = listOf(value);
  if (list.includes(item)) return orNull(one ? [] : list.filter((other) => other !== item));
  return one ? [item] : [...list, item];
}

export type OptionChoice = {
  name: string;
  color: Color;
  selected: boolean;
  // On the first of a status property's groups: "To do", "In progress", "Complete".
  heading?: string;
};

const HEADINGS = { todo: "To do", inProgress: "In progress", complete: "Complete" } as const;

// The options matching what was typed, and the name of the one that could be made of it: writing a
// value with a new name adds the option.
export function optionChoices(
  property: DatabaseProperty,
  value: unknown,
  typed: string,
): { choices: OptionChoice[]; create: string | null } {
  const name = typed.trim();
  const query = name.toLowerCase();
  const selected = listOf(value);
  const options = optionsOf(property);
  const matching = options.filter((option) => option.name.toLowerCase().includes(query));
  const ordered =
    property.type === "status"
      ? STATUS_GROUPS.flatMap((group) => matching.filter((o) => statusGroupOf(o) === group))
      : matching;
  return {
    choices: ordered.map((option, i) => {
      const group = property.type === "status" ? statusGroupOf(option) : null;
      const before = ordered[i - 1];
      return {
        name: option.name,
        color: option.color,
        selected: selected.includes(option.name),
        ...(group && !(before && statusGroupOf(before) === group)
          ? { heading: HEADINGS[group] }
          : {}),
      };
    }),
    create: name && !options.some((o) => o.name.toLowerCase() === query) ? name : null,
  };
}

export function pickOption(property: DatabaseProperty, value: unknown, name: string) {
  if (property.type === "multiSelect") return toggled(value, name);
  return value === name ? null : name;
}

export type Choice = { id: string; label: string; selected: boolean };

export function personChoices(names: Names, value: unknown, typed: string): Choice[] {
  const selected = listOf(value);
  const query = typed.trim().toLowerCase();
  // Someone who left the workspace stays a value until taken off.
  const gone = selected.filter((id) => !names.has(id));
  return [...names, ...gone.map((id) => [id, personName(names, id) ?? id] as const)]
    .map(([id, label]) => ({ id, label, selected: selected.includes(id) }))
    .filter((person) => person.label.toLowerCase().includes(query));
}

const CHOICES = 50;

// The pages a relation offers. `everything` lifts the relation's own filter.
export function relationParams(
  property: DatabaseProperty,
  target: DatabaseDefinition,
  { me, today }: Asking,
  typed: string,
  everything = false,
): ViewParams {
  const uniqueIds = target.properties.filter((p) => p.type === "uniqueId");
  const offered = everything ? null : (property.config.relation?.filter ?? null);
  return {
    databaseId: target.database.id,
    view: {
      config: {
        filter: withSearch(offered, titleProperty(target)?.id ?? null, typed, uniqueIds),
        groupBy: null,
        subGroupBy: null,
        limit: null,
      },
    },
    window: { offset: 0, limit: CHOICES },
    me,
    today,
  };
}

// The linked pages first (when nothing is typed), then what the search found, without the page
// itself.
export function relationChoices(
  property: DatabaseProperty,
  row: ViewRow,
  found: readonly ViewRow[],
  typed: string,
): Choice[] {
  const selected = listOf(rowValue(property, row));
  const label = (title: string) => title || "Untitled";
  const linked = typed.trim() ? [] : (relatedRows(property, row) ?? []);
  const ids = new Set(linked.map((page) => page.id));
  return [
    ...linked.map((page) => ({
      id: page.id,
      label: label(page.title),
      selected: selected.includes(page.id),
    })),
    ...found
      .filter((page) => page.id !== row.id && !ids.has(page.id))
      .map((page) => ({
        id: page.id,
        label: label(page.title),
        selected: selected.includes(page.id),
      })),
  ];
}

export type DateEnd = "start" | "end";

// Whether a date is edited with a time: as the property says, else as the value has it.
export function hasTime(property: DatabaseProperty, value: unknown): boolean {
  return property.config.includeTime ?? Boolean(parseDateValue(value)?.start.includes("T"));
}

const NEW_TIME = "T09:00";

// The value with one end on another day, keeping its time. An end left behind follows, so a range
// never ends before it starts.
export function withDay(value: unknown, which: DateEnd, day: string, time: boolean): string {
  const parts = parseDateValue(value);
  const at = (part: string | null | undefined) =>
    time ? `${day}${part?.includes("T") ? part.slice(10, 16) : NEW_TIME}` : day;
  if (!parts) return at(null);
  if (which === "start") {
    const start = at(parts.start);
    return joinDate({ start, end: parts.end && parts.end < start ? start : parts.end });
  }
  const end = at(parts.end ?? parts.start);
  return joinDate({ start: end < parts.start ? end : parts.start, end });
}

// The value with a time as typed ("9:30", "2 pm"); null for text that is none.
export function withTime(value: unknown, which: DateEnd, text: string): string | null {
  const parts = parseDateValue(value);
  const part = parts?.[which];
  if (!parts || !part) return null;
  const typed = text.trim().replace(/^(\d{1,2})\s*([ap]\.?m\.?)$/i, "$1:00 $2");
  const next = typed ? parseDateText(`${part.slice(0, 10)} ${typed}`)?.slice(0, 16) : null;
  if (!next) return null;
  const other = which === "start" ? { ...parts, start: next } : { ...parts, end: next };
  if (other.end && other.end < other.start) return null;
  return joinDate(other);
}

export function withEnd(value: unknown, on: boolean, today: string): string {
  const start = parseDateValue(value)?.start ?? today;
  return joinDate({ start, end: on ? start : null });
}
