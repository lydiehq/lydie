import { appName } from "../../app-name.ts";
import {
  isEmptyValue,
  optionFor,
  relatedRows,
  rowValue,
  valueText,
} from "../../collection/index.ts";
import type { Color, DatabaseProperty, GroupKey, ViewRow } from "../../database/index.ts";
// What the values of a row say.
import { parseActorRef } from "../../entities.ts";

export type Names = ReadonlyMap<string, string>;

// A person by user id, or the app of an agent; null for someone this phone does not know.
export function personName(names: Names, ref: string): string | null {
  const known = names.get(ref);
  if (known) return known;
  const actor = parseActorRef(ref);
  return actor.type === "agent" ? appName(actor.app) : null;
}

// What the header of a group says that its key does not: who, where that is an id.
export function groupWho(
  key: GroupKey,
  property: DatabaseProperty | undefined,
  names: Names,
): string | undefined {
  if (key === null || !property) return undefined;
  if (property.type === "createdBy" || property.type === "updatedBy")
    return personName(names, key) ?? "A former member";
  // A person property also holds names as they were typed.
  return property.type === "person" ? (personName(names, key) ?? key) : undefined;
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
