// A Notion database as a Lydie one: its properties from the rows' property tables (which say each
// property's type), the tables that show the database (column order, columns no row has a value
// in) and its CSV (properties the others hide), then each row's values. What has no equivalent becomes the closest type that
// keeps the values, with a warning: formulas and rollups keep their results, people their names.

import { cutText, plural } from "@lydie/plugin-api";
import type { PropertyConfigInput, PropertyType, PropertyValue } from "@lydie/plugin-api/databases";
import { inferColumn, parseNumberText } from "@lydie/plugin-api/grid";
import { importFileRef, importName, newImportId } from "@lydie/plugin-api/import";
import type { ImportDatabase, ImportProperty } from "@lydie/plugin-api/import";

import { parseNotionDate } from "./dates.ts";
import { notionPageOfUrl } from "./names.ts";
import { typeOfHint } from "./page.ts";
import type { CollectionTable, Option, PropertyCell } from "./page.ts";

export type DatabaseRow = {
  id: string;
  title: string;
  cells: PropertyCell[];
};

export type DatabaseInput = {
  id: string;
  title: string;
  // The title property's name, when the CSV or a table says it.
  titleName: string | null;
  // The tables that show the database, its own first.
  tables: readonly CollectionTable[];
  // Every property the CSV lists.
  names: readonly string[];
  rows: DatabaseRow[];
};

export type SchemaContext = {
  // The plan page of an export path (a page link), or null.
  pageOf(path: string): string | null;
  // The plan page of a Notion id (links to notion.so addresses), or null.
  pageOfNotionId(id: string): string | null;
  // The database a plan page is a row of, or null.
  databaseOf(pageId: string): string | null;
  // Rows with this title whose Notion id the export does not say (a CSV line without a page).
  rowsTitled(title: string): readonly string[];
  // The only database with this title, or null.
  databaseNamed(title: string): string | null;
  // The plan file for an export path, attached to `pageId`; null when it is not in the export.
  fileOf(path: string, pageId: string): string | null;
  isFile(path: string): boolean;
  dayFirst: boolean;
  warn(message: string, source?: string): void;
};

const COLORS = new Set([
  "default",
  "gray",
  "brown",
  "orange",
  "yellow",
  "green",
  "blue",
  "purple",
  "pink",
  "red",
]);

const DIRECT: Record<string, PropertyType> = {
  text: "text",
  number: "number",
  select: "select",
  multi_select: "multiSelect",
  status: "status",
  date: "date",
  checkbox: "checkbox",
  url: "url",
  email: "email",
  phone_number: "phone",
  file: "files",
  relation: "relation",
  auto_increment_id: "uniqueId",
  created_time: "date",
  last_edited_time: "date",
  person: "multiSelect",
  created_by: "text",
  last_edited_by: "text",
};

// Keys Lydie uses itself in a page's frontmatter.
const RESERVED_KEYS = new Set(["id", "icon", "cover", "cover-position", "full-width"]);

const GROUPS = ["todo", "inProgress", "complete"] as const;

function statusGroup(name: string): (typeof GROUPS)[number] {
  if (/not started|to ?do|backlog|planned|^new$/i.test(name)) return "todo";
  if (/done|complete|finish|shipped|closed|resolved|archived/i.test(name)) return "complete";
  if (/progress|doing|started|review|active|working|wip|blocked/i.test(name)) return "inProgress";
  return "todo";
}

function options(cells: readonly PropertyCell[], type: PropertyType) {
  const status = type === "status";
  const seen = new Map<string, Option>();
  // Those that have a colour first, so a CSV's names do not hide it.
  const ranked = [...cells].sort((a, b) => Number(b.from !== "csv") - Number(a.from !== "csv"));
  for (const cell of ranked) {
    for (const option of optionsIn(cell, type)) {
      if (!seen.has(option.name)) seen.set(option.name, option);
    }
  }
  const list = [...seen.values()].map((o) => ({
    name: o.name,
    color: (COLORS.has(o.color) ? o.color : "default") as "default",
    ...(status ? { group: statusGroup(o.name) } : {}),
  }));
  // Statuses as Notion lists them: to do, in progress, complete (sort is stable).
  return status ? list.sort((a, b) => GROUPS.indexOf(a.group!) - GROUPS.indexOf(b.group!)) : list;
}

// Names as the collection keeps them, so a value names the option it has.
const optionsIn = (cell: PropertyCell, type: PropertyType): Option[] => {
  const list = cell.options.length
    ? cell.options
    : type === "multiSelect"
      ? splitText(cell)
      : cell.text
        ? [{ name: cell.text, color: "default" }]
        : [];
  return list.map((o) => ({ ...o, name: importName(o.name, "") })).filter((o) => o.name);
};

// A list of options written as text (a CSV, people): its parts.
function splitText(cell: PropertyCell): Option[] {
  const names = cell.people.length
    ? cell.people
    : cell.text
        .split(/,\s*/)
        .map((s) => s.trim())
        .filter(Boolean);
  return names.map((name) => ({ name, color: "default" }));
}

// Not "kr": the export does not say whether it is a Danish, Norwegian or Swedish krone.
const CURRENCIES: [RegExp, string][] = [
  [/R\$/, "BRL"],
  [/US\$|\$/, "USD"],
  [/€/, "EUR"],
  [/£/, "GBP"],
  [/¥|円/, "JPY"],
  [/₹/, "INR"],
  [/₩/, "KRW"],
  [/CHF/, "CHF"],
];

function numberConfig(texts: readonly string[]): PropertyConfigInput {
  const sample = texts.find((t) => t.trim());
  if (!sample) return {};
  if (sample.trim().endsWith("%")) return { numberFormat: "percent" };
  for (const [pattern, currency] of CURRENCIES) {
    if (pattern.test(sample)) return { numberFormat: "currency", currency };
  }
  if (/\d,\d{3}/.test(sample)) return { numberFormat: "commas" };
  return {};
}

// A formula's or rollup's results, as the type that keeps them best.
function computedType(cells: readonly PropertyCell[]): PropertyType {
  const filled = cells.filter((c) => c.text || c.checked !== null);
  if (!filled.length) return "text";
  if (filled.every((c) => c.checked !== null)) return "checkbox";
  if (filled.every((c) => parseNumberText(c.text) !== null)) return "number";
  if (filled.every((c) => c.times.length > 0)) return "date";
  return "text";
}

function uniqueKey(name: string, taken: Set<string>): string {
  let base = cutText(name, 120).trim() || "Property";
  if (RESERVED_KEYS.has(base.toLowerCase()) || /^(file|formula|note|this)\./i.test(base)) {
    base = `${base} (Notion)`;
  }
  let key = base;
  for (let n = 2; taken.has(key.toLowerCase()); n++) key = `${base} ${n}`;
  taken.add(key.toLowerCase());
  return key;
}

type Column = {
  name: string;
  notionType: string;
  cells: (PropertyCell | undefined)[];
};

// Which cells say a property's type: the rows' own pages, else a table, else the CSV's text.
const SOURCES = ["page", "table", "csv"] as const;

function columnsOf(
  input: DatabaseInput,
  ctx: SchemaContext,
): {
  titleName: string;
  columns: Column[];
} {
  const names: string[] = [];
  const known = new Set<string>();
  // Each row lists the properties in the database's order, leaving some out: a property a row
  // shows first goes after the one the row showed before it.
  for (const row of input.rows) {
    let previous: string | null = null;
    for (const cell of row.cells) {
      if (cell.from !== "page") continue;
      if (!known.has(cell.name)) {
        names.splice(previous === null ? 0 : names.indexOf(previous) + 1, 0, cell.name);
        known.add(cell.name);
      }
      previous = cell.name;
    }
  }
  const shown = input.tables.flatMap((t) => t.columns);
  // The title is the one the rows' property tables leave out (it is the heading).
  const titleName =
    input.titleName ??
    input.tables.find((t) => t.titleName)?.titleName ??
    (known.size ? shown.find((c) => !known.has(c.name))?.name : null) ??
    null;
  const ordered = new Set([...shown.map((c) => c.name), ...names, ...input.names]);
  if (titleName) ordered.delete(titleName);
  const cellsOf = input.rows.map((row) => new Map(row.cells.map((c) => [c.name, c])));
  const columns: Column[] = [];
  for (const name of ordered) {
    const cells = cellsOf.map((row) => row.get(name));
    const column = shown.find((c) => c.name === name);
    const hint = column ? (typeOfHint(column.hint) ?? "text") : null;
    const notionType = typeOf(cells, hint, ctx);
    // Only in the CSV and always empty: a button, or a property nobody uses.
    if (notionType !== null) columns.push({ name, notionType, cells });
  }
  return { titleName: titleName || "Name", columns };
}

// `hint` is for a property without values: what its column's icon stands for, or null when no table
// shows it.
function typeOf(
  cells: readonly (PropertyCell | undefined)[],
  hint: string | null,
  ctx: SchemaContext,
): string | null {
  for (const from of SOURCES) {
    const counts = new Map<string, number>();
    for (const cell of cells) {
      if (cell?.from === from && cell.type) counts.set(cell.type, (counts.get(cell.type) ?? 0) + 1);
    }
    if (counts.size) return [...counts.entries()].sort((a, b) => b[1] - a[1])[0]![0];
  }
  const filled = cells.filter((c): c is PropertyCell => Boolean(c?.text || c?.links.length));
  if (filled.length === 0) return hint === "title" ? "text" : hint;
  if (filled.every((c) => isPageList(c))) return "relation";
  if (filled.every((c) => c.links.some((l) => l.path && ctx.isFile(l.path)))) return "file";
  if (filled.every((c) => parseNotionDate(c.text, null, { dayFirst: ctx.dayFirst }))) return "date";
  const { type } = inferColumn(filled.map((c) => c.text));
  return type;
}

// Nothing but links to pages, as a relation shows them.
function isPageList(cell: PropertyCell): boolean {
  if (!cell.links.length || !cell.links.every((l) => pageIdOf(l.href))) return false;
  const bare = (text: string) => text.replace(/[\s,]/g, "");
  return bare(cell.text) === bare(cell.links.map((l) => l.text).join(""));
}

const pageIdOf = (href: string) =>
  notionPageOfUrl(href) ??
  /([0-9a-f]{32})\.html(?:[?#].*)?$/i.exec(href)?.[1]?.toLowerCase() ??
  null;

export type BuiltDatabase = {
  database: ImportDatabase;
  // Values by row id, then by property id.
  values: Map<string, Record<string, PropertyValue>>;
};

export function buildDatabase(input: DatabaseInput, ctx: SchemaContext): BuiltDatabase {
  const { titleName, columns } = columnsOf(input, ctx);
  const keys = new Set<string>([titleName.toLowerCase()]);
  const properties: ImportProperty[] = [];
  const values = new Map<string, Record<string, PropertyValue>>(input.rows.map((r) => [r.id, {}]));
  const warnOnce = (message: string) => ctx.warn(message, input.title);

  for (const column of columns) {
    const present = column.cells.filter((c): c is PropertyCell => c !== undefined);
    const { notionType } = column;
    if (notionType === "button") continue;
    let type: PropertyType = DIRECT[notionType] ?? "text";
    const config: PropertyConfigInput = {};
    const id = newImportId();

    if (notionType === "formula" || notionType === "rollup") {
      type = computedType(present);
      warnOnce(
        `“${column.name}” is a ${notionType} in Notion. Its results were imported as values; the ${notionType} itself was not.`,
      );
    } else if (!(notionType in DIRECT)) {
      warnOnce(`“${column.name}” (${notionType.replace(/_/g, " ")}) was imported as text.`);
    } else if (notionType === "person") {
      warnOnce(`“${column.name}” lists people by name, as a multi-select.`);
    } else if (notionType === "created_by" || notionType === "last_edited_by") {
      warnOnce(`“${column.name}” keeps the names Notion showed, as text.`);
    } else if (notionType === "created_time" || notionType === "last_edited_time") {
      warnOnce(`“${column.name}” keeps Notion's times as a date property.`);
    }

    // Relations need to know which database they point at: the one the linked rows belong to.
    let relationTarget: string | null = null;
    if (type === "relation") {
      const counts = new Map<string, number>();
      for (const cell of column.cells) {
        for (const page of linkedPages(cell, ctx, null).pages) {
          const db = ctx.databaseOf(page);
          if (db) counts.set(db, (counts.get(db) ?? 0) + 1);
        }
      }
      relationTarget = [...counts.entries()].sort((a, b) => b[1] - a[1])[0]?.[0] ?? null;
      // Without links only its name can say: Notion names a relation after its database.
      const empty = !present.some((c) => c.text || c.links.length);
      if (empty) relationTarget = ctx.databaseNamed(column.name);
      if (relationTarget) config.relation = { databaseId: relationTarget };
      else {
        type = "text";
        warnOnce(
          empty
            ? `“${column.name}” is a relation without any pages, and the export doesn't say which database it is to. It was imported as an empty text property.`
            : `“${column.name}” relates to a database that is not in the export; its titles were imported as text.`,
        );
      }
    }

    if (type === "select" || type === "multiSelect" || type === "status") {
      config.options = options(present, type);
    }
    if (type === "number") Object.assign(config, numberConfig(present.map((c) => c.text)));

    if (type === "uniqueId") {
      const prefix =
        present
          .map((c) => /^([A-Za-z][A-Za-z0-9]*)-\d+$/.exec(c.text.trim())?.[1])
          .find(Boolean)
          ?.slice(0, 16) ?? null;
      if (prefix) config.prefix = prefix;
    }

    let missing = 0;
    const converted: (PropertyValue | undefined)[] = column.cells.map((cell, index) => {
      if (!cell) return undefined;
      if (type === "relation") {
        const linked = linkedPages(cell, ctx, relationTarget);
        missing += linked.missing;
        return [...new Set(linked.pages)];
      }
      const row = input.rows[index]!;
      return valueOf(type, cell, row, ctx, (message) => warnOnce(`“${column.name}”: ${message}`));
    });
    if (missing) {
      warnOnce(
        `“${column.name}”: ${plural(missing, "linked page")} not in the export ${missing === 1 ? "was" : "were"} left out.`,
      );
    }

    if (type === "date") {
      const dates = converted.filter((v): v is string => typeof v === "string");
      if (dates.some((d) => d.includes("T"))) config.includeTime = true;
      if (dates.some((d) => d.includes("/"))) config.range = true;
    }

    properties.push({
      id,
      name: importName(column.name),
      type,
      key: uniqueKey(column.name, keys),
      config,
    });
    for (const [index, value] of converted.entries()) {
      if (value === undefined || value === null) continue;
      if (Array.isArray(value) && value.length === 0) continue;
      if (value === "") continue;
      values.get(input.rows[index]!.id)![id] = value;
    }
  }

  return { database: { titleName, properties }, values };
}

// The plan pages a relation's links lead to, by path or Notion id, else by title among rows the
// export has no id for (only in `database` when it is known). `missing`: links that lead nowhere.
function linkedPages(
  cell: PropertyCell | undefined,
  ctx: SchemaContext,
  database: string | null,
): { pages: string[]; missing: number } {
  const pages: string[] = [];
  let missing = 0;
  for (const link of cell?.links ?? []) {
    const page =
      (link.path ? ctx.pageOf(link.path) : null) ??
      ctx.pageOfNotionId(pageIdOf(link.href) ?? "") ??
      onlyOne(ctx.rowsTitled(link.text).filter((p) => !database || ctx.databaseOf(p) === database));
    if (page) pages.push(page);
    else missing++;
  }
  return { pages, missing };
}

const onlyOne = (list: readonly string[]) => (list.length === 1 ? list[0]! : null);

function valueOf(
  type: PropertyType,
  cell: PropertyCell,
  row: DatabaseRow,
  ctx: SchemaContext,
  warn: (message: string) => void,
): PropertyValue | undefined {
  const text = cell.text;
  switch (type) {
    case "checkbox":
      return cell.checked ?? (/^(yes|true|checked)$/i.test(text) ? true : text ? false : undefined);
    case "number":
    case "uniqueId": {
      if (!text) return undefined;
      const raw = type === "uniqueId" ? text.replace(/^[A-Za-z][A-Za-z0-9]*-/, "") : text;
      const n = parseNumberText(raw);
      if (n === null) warn(`“${text}” is not a number and was left out.`);
      return n ?? undefined;
    }
    case "select":
    case "status":
      return optionsIn(cell, type)[0]?.name;
    case "multiSelect":
      return optionsIn(cell, type).map((o) => o.name);
    case "date": {
      const sources = cell.times.length ? cell.times : text ? [{ text, datetime: null }] : [];
      const first = sources[0];
      if (!first) return undefined;
      // A range can be one <time> or two.
      const joined =
        sources.length > 1 ? `${first.text} → ${sources[1]!.text}` : (first.text ?? text);
      const date = parseNotionDate(joined, first.datetime, { dayFirst: ctx.dayFirst });
      if (!date) {
        warn(`the date “${joined}” could not be read and was left out.`);
        return undefined;
      }
      return date.value;
    }
    case "files": {
      const out: string[] = [];
      for (const link of cell.links) {
        const file = link.path ? ctx.fileOf(link.path, row.id) : null;
        if (file) out.push(importFileRef(file));
        else if (/^https?:\/\//i.test(link.href)) out.push(link.href);
      }
      return out;
    }
    case "url":
      return cell.links[0]?.href && /^[a-z]+:/i.test(cell.links[0].href)
        ? cell.links[0].href
        : text || undefined;
    default:
      return text || undefined;
  }
}
