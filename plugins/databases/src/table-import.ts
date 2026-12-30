// A table of text (a CSV or TSV file, a block pasted into an empty collection) as a collection:
// the first line names the properties, the first column gives the pages' titles, each other
// column becomes a property whose type is read from its values. Pure. The cells and the
// columns' types are read by `@lydie/plugin-api/grid` (`delimited.ts`).
import { cutText } from "@lydie/plugin-api";
import type { PropertyConfigInput, PropertyType, PropertyValue } from "@lydie/plugin-api/databases";
import {
  dayFirstIn,
  inferColumn,
  parseBooleanText,
  parseDateRangeText,
  parseNumberText,
  parseTableText,
} from "@lydie/plugin-api/grid";

export type ImportedProperty = { name: string; type: PropertyType; config: PropertyConfigInput };

export type ImportedTable = {
  titleName: string;
  properties: ImportedProperty[];
  // `values` follow `properties` (null: empty).
  rows: { title: string; values: PropertyValue[] }[];
};

const NAME_MAX = 200;
const TITLE_MAX = 255;

// A cell's value in a column `inferColumn` typed (null: empty). A date range in a column without
// ranges keeps its start.
export function cellValue(
  property: ImportedProperty,
  text: string,
  options: { dayFirst?: boolean } = {},
): PropertyValue {
  const trimmed = text.trim();
  if (trimmed === "") return null;
  switch (property.type) {
    case "number":
      return parseNumberText(trimmed);
    case "checkbox":
      return parseBooleanText(trimmed);
    case "date": {
      const date = parseDateRangeText(trimmed, options);
      return date && !property.config.range ? date.split("/")[0]! : date;
    }
    case "text":
      return text;
    default:
      return trimmed;
  }
}

// ---- Tables

const clean = (text: string, max: number) => cutText(text.replace(/\s+/g, " ").trim(), max).trim();

// Header names: "Column N" for an empty one, a number after one already used (any case).
export function columnNames(header: readonly string[], width: number): string[] {
  const taken = new Set<string>();
  const out: string[] = [];
  for (let i = 0; i < width; i++) {
    const base = clean(header[i] ?? "", NAME_MAX - 4) || (i === 0 ? "Name" : `Column ${i + 1}`);
    let name = base;
    for (let n = 2; taken.has(name.toLowerCase()); n++) name = `${base} ${n}`;
    taken.add(name.toLowerCase());
    out.push(name);
  }
  return out;
}

// Rows of cells, the first being the header, as a collection. Lines with no text are left out.
export function tableFromRows(matrix: readonly (readonly string[])[]): ImportedTable {
  const width = Math.max(1, ...matrix.map((r) => r.length));
  const names = columnNames(matrix[0] ?? [], width);
  const body = matrix.slice(1).filter((r) => r.some((c) => c.trim() !== ""));
  const columns = names.slice(1).map((name, i) => {
    const cells = body.map((r) => r[i + 1] ?? "");
    const property: ImportedProperty = { name, ...inferColumn(cells) };
    return { property, dayFirst: property.type === "date" && dayFirstIn(cells) };
  });
  return {
    titleName: names[0]!,
    properties: columns.map((c) => c.property),
    rows: body.map((r) => ({
      title: clean(r[0] ?? "", TITLE_MAX),
      values: columns.map((c, i) =>
        cellValue(c.property, r[i + 1] ?? "", { dayFirst: c.dayFirst }),
      ),
    })),
  };
}

export function tableFromText(text: string): ImportedTable {
  return tableFromRows(parseTableText(text));
}

// A file's name as a collection's title: without its extension.
export function titleFromFileName(name: string): string {
  return clean(name.replace(/\.(csv|tsv|txt)$/i, ""), TITLE_MAX) || "Imported collection";
}
