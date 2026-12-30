// A page's own values as text, for showing them in its body and outside the app: a page of a
// collection has the collection's properties (formulas, rollups and linked pages' titles through
// its row), any other page the keys of its frontmatter.
import type { DatabaseDefinition, ViewRow } from "@lydie/contract";
import { relatedRows, rowValue, valueText } from "@lydie/contract/collection";

import { userPropertyEntries } from "../page-icon.tsx";

export type PageValue = { id: string; key: string; name: string; text: string };

function plain(value: unknown): string {
  if (value === null || value === undefined) return "";
  if (Array.isArray(value)) return value.map(plain).filter(Boolean).join(", ");
  if (typeof value === "boolean") return value ? "Yes" : "No";
  return typeof value === "object" ? JSON.stringify(value) : String(value);
}

export function pageValues(
  properties: Record<string, unknown> | null | undefined,
  definition: Pick<DatabaseDefinition, "properties"> | null,
  row: ViewRow | null,
): PageValue[] {
  if (definition && row) {
    return definition.properties
      .filter((p) => p.type !== "title" && p.type !== "button")
      .map((p) => ({
        id: p.id,
        key: p.key,
        name: p.name,
        text: valueText(p, rowValue(p, row), relatedRows(p, row)),
      }));
  }
  return userPropertyEntries(properties).map(([key, value]) => ({
    id: key,
    key,
    name: key,
    text: plain(value),
  }));
}

// Inline code that names a value of the page it is on, in Dataview's inline syntax:
// `= this.total`, `= this.Due date`, `= this.file.name`. The part after `this.`, or null for
// any other code.
export function inlineValueKey(code: string): string | null {
  const m = /^=\s*this\.(\S.*)$/.exec(code.trim());
  return m ? m[1]!.trim() : null;
}

const fold = (name: string) =>
  name
    .trim()
    .toLowerCase()
    .replace(/[\s_]+/g, "-");

// What `= this.<key>` shows: the page's title for `file.name`, else the property with that key,
// or that name (case and spaces aside, as Dataview reads `this.due-date`). Null: no such value,
// and the code stays as written. A property without a value shows nothing.
export function inlineValueText(
  key: string,
  title: string,
  values: readonly PageValue[],
): string | null {
  if (key === "file.name" || key === "file.title") return title;
  const wanted = fold(key);
  const found =
    values.find((v) => v.key === key) ??
    values.find((v) => fold(v.key) === wanted) ??
    values.find((v) => fold(v.name) === wanted);
  return found ? found.text : null;
}
