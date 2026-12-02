// The CSV copy of each database in an HTML export. It has every row and every property, whatever the
// view that was exported filters or hides, but only their text: no types, options, or page ids. The
// pages and the tables in them say more, so it fills in what they leave out (tree.ts).
import { parseDelimited } from "@lydie/plugin-api/grid";
import type { ImportEntry } from "@lydie/plugin-api/import";

import { basename, csvNameOf, dirname, resolveHref } from "./names.ts";
import type { CellLink, PropertyCell } from "./page.ts";

export type CsvTable = {
  // The database's, or the data source's when the database has several.
  id: string;
  title: string;
  // The folder the file is in, where the page that has the database keeps its sub-pages.
  dir: string;
  titleName: string;
  // The other properties.
  columns: string[];
  rows: { title: string; cells: PropertyCell[] }[];
};

export type CsvDatabase = {
  id: string;
  title: string;
  dir: string;
  // Its data sources, by id. One is the database itself; several are databases under it.
  sources: Map<string, string>;
  tables: CsvTable[];
};

// "Plan (Projects/Plan%20<id>.html)" and "Plan (https://app.notion.com/p/Plan-<id>)": a page.
const PAGE_LINK = / ?\((https?:\/\/[^\s()]*notion\.[^\s()]+|[^\s()]+\.html)\)/g;

// The text without the pages' addresses, and the pages.
export function splitPageLinks(raw: string, dir: string): { text: string; links: CellLink[] } {
  const links: CellLink[] = [];
  let text = "";
  let end = 0;
  for (const m of raw.matchAll(PAGE_LINK)) {
    const before = raw.slice(end, m.index);
    const href = m[1]!;
    links.push({ href, path: resolveHref(href, dir), text: before.replace(/^\s*,/, "").trim() });
    text += before;
    end = m.index + m[0].length;
  }
  return { text: (text + raw.slice(end)).trim(), links };
}

function cellOf(
  name: string,
  raw: string,
  dir: string,
  isFile: (path: string) => boolean,
): PropertyCell {
  let { text, links } = splitPageLinks(raw, dir);
  if (links.length === 0 && text) {
    const paths = text.split(/,\s*/).map((part) => resolveHref(part, dir));
    if (paths.every((path) => path !== null && isFile(path))) {
      links = paths.map((path) => ({ href: path!, path, text: basename(path!) }));
      text = links.map((l) => l.text).join(", ");
    }
  }
  return {
    name,
    // Read from all of the column's values (schema.ts).
    type: "",
    from: "csv",
    text,
    options: [],
    checked: null,
    links,
    times: [],
    people: [],
  };
}

export async function readCsvDatabases(
  entries: readonly ImportEntry[],
  isFile: (path: string) => boolean,
): Promise<Map<string, CsvDatabase>> {
  const out = new Map<string, CsvDatabase>();
  const chosen = new Map<string, { entry: ImportEntry; all: boolean }>();
  for (const entry of entries) {
    const name = csvNameOf(basename(entry.path));
    if (!name) continue;
    let database = out.get(name.id);
    if (!database) {
      database = {
        id: name.id,
        title: name.title,
        dir: dirname(entry.path),
        sources: new Map(),
        tables: [],
      };
      out.set(name.id, database);
    }
    if (name.source) database.sources.set(name.source.id, name.source.title);
    const key = `${name.id} ${name.source?.id ?? ""}`;
    const known = chosen.get(key);
    if (!known || (name.all && !known.all)) chosen.set(key, { entry, all: name.all });
  }
  for (const [key, { entry }] of chosen) {
    const [id, source] = key.split(" ") as [string, string];
    const database = out.get(id)!;
    const several = database.sources.size > 1;
    // A database with one source may have a file under each name, with the same rows.
    if (several ? !source : database.tables.length > 0) continue;
    const [header = [], ...rows] = parseDelimited(await entry.text(), ",");
    const names = header.map((name) => name.replace(/\s+/g, " ").trim());
    database.tables.push({
      id: several ? source : id,
      title: several ? database.sources.get(source)! : database.title,
      dir: database.dir,
      titleName: names[0] ?? "",
      columns: names.slice(1).filter(Boolean),
      rows: rows.map((row) => ({
        title: row[0] ?? "",
        cells: names.flatMap((name, i) =>
          i > 0 && name && row[i]?.trim() ? [cellOf(name, row[i], database.dir, isFile)] : [],
        ),
      })),
    });
  }
  return out;
}
