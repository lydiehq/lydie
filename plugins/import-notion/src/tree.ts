// The first pass over an export: every page's title, properties and tables, the databases' CSVs, and
// the tree they make. The same page, row or database shows up in several places (its own file, a
// folder of what is inside it, a table that lists it, a CSV), and which of them an export has
// depends on when and how it was made, so each becomes one node, by Notion's id where there is one.
import { newImportId } from "@lydie/plugin-api/import";
import type { ImportEntry, ImportProgress } from "@lydie/plugin-api/import";

import {
  basename,
  csvNameOf,
  dirname,
  extensionOf,
  notionIdOf,
  shortIdOf,
  titleOfName,
} from "./names.ts";
import { readPage } from "./page.ts";
import type { CollectionTable, PageInfo, PropertyCell, TableRow } from "./page.ts";
import { readCsvDatabases, splitPageLinks } from "./tables.ts";
import type { CsvDatabase, CsvTable } from "./tables.ts";

export type Node = {
  key: string;
  id: string;
  title: string;
  parent: Node | null;
  // Its page in the export; null for an inline database, a folder that only groups pages, and a row
  // whose page the export left out.
  info: PageInfo | null;
  children: Node[];
  database: boolean;
  // A row's properties, from its page, then what tables and the CSV add.
  cells: PropertyCell[];
};

export type ExportTree = {
  // Parents before their children, in the order Notion shows them.
  ordered: Node[];
  nodeOfPath: ReadonlyMap<string, Node>;
  nodeOfNotionId(id: string): Node | null;
  nodeOfFolder(dir: string): Node | null;
  // The database a page's `index`th inline table shows.
  tableNode(path: string, index: number): Node | null;
  tablesOf(database: Node): readonly CollectionTable[];
  csvOf(database: Node): CsvTable | null;
  // Pages in a database's folder that are its templates, not rows.
  templatesOf(database: Node): readonly Node[];
  // The export has no sub-pages: rows came from tables and CSVs, without their content.
  withoutSubpages: boolean;
};

export type TreeContext = {
  onProgress(progress: ImportProgress): void;
  signal: AbortSignal;
  warn(message: string, source?: string): void;
};

export function stop(signal: AbortSignal) {
  if (signal.aborted) throw new DOMException("The import was stopped", "AbortError");
}

export const isPage = (e: ImportEntry) =>
  extensionOf(e.path) === "html" && notionIdOf(basename(e.path)) !== null;

const byTitle = (a: Node, b: Node) =>
  a.title.localeCompare(b.title, undefined, { numeric: true, sensitivity: "base" });

const push = <K, V>(map: Map<K, V[]>, key: K, value: V) => {
  const list = map.get(key);
  if (list) list.push(value);
  else map.set(key, [value]);
};

// A row's title as its page, a table and a CSV all have it: a CSV writes a mentioned page with its
// address, and a page without a title as nothing.
export function rowKey(title: string): string {
  const { text } = splitPageLinks(title, "");
  const key = text.normalize("NFC").replace(/@/g, "").replace(/\s+/g, " ").trim().toLowerCase();
  return key || "untitled";
}

const valueKey = (text: string) =>
  text
    .replace(/[@\s]+/g, " ")
    .trim()
    .toLowerCase();

// How many properties of a row's own say the same as a CSV line.
function agreement(node: Node, cells: readonly PropertyCell[]): number {
  return cells.filter((cell) => {
    const own = node.cells.find((c) => c.name === cell.name);
    return own !== undefined && valueKey(own.text) === valueKey(cell.text);
  }).length;
}

export async function readTree(
  entries: readonly ImportEntry[],
  isFile: (path: string) => boolean,
  context: TreeContext,
): Promise<ExportTree> {
  const { signal, warn } = context;
  const csvs = await readCsvDatabases(entries, isFile);
  const csvTables = new Map([...csvs.values()].flatMap((c) => c.tables).map((t) => [t.id, t]));

  // ---- The pages
  const pageEntries = entries.filter(isPage);
  const pages = new Map<string, PageInfo>();
  for (const [index, entry] of pageEntries.entries()) {
    stop(signal);
    context.onProgress({ done: index, total: pageEntries.length, label: "Reading pages" });
    const key = notionIdOf(basename(entry.path))!;
    if (pages.has(key)) continue;
    try {
      pages.set(key, readPage(entry.path, await entry.text()));
    } catch (error) {
      warn(
        `Could not be read: ${error instanceof Error ? error.message : String(error)}`,
        entry.path,
      );
    }
  }

  // ---- Folders: which page or database each belongs to
  const keyOfFolder = folderKeys(entries, pages, csvs);

  const nodes = new Map<string, Node>();
  const nodeOfPath = new Map<string, Node>();
  const add = (key: string, title: string, parent: Node | null, more: Partial<Node> = {}): Node => {
    const node: Node = {
      key,
      id: newImportId(),
      title,
      parent,
      info: null,
      children: [],
      database: false,
      cells: [],
      ...more,
    };
    nodes.set(key, node);
    parent?.children.push(node);
    return node;
  };
  const move = (node: Node, parent: Node) => {
    for (let n: Node | null = parent; n; n = n.parent) if (n === node) return;
    if (node.parent) node.parent.children = node.parent.children.filter((c) => c !== node);
    node.parent = parent;
    parent.children.push(node);
  };
  const addKnown = (key: string): Node | null => {
    const known = nodes.get(key);
    if (known) return known;
    const info = pages.get(key);
    const csv = csvs.get(key);
    if (!info && !csv) return null;
    const dir = info ? dirname(info.path) : csv!.dir;
    // A page kept inside its own folder.
    const inside = dir && keyOfFolder(dir) === key;
    const parent = folderNode(inside ? dirname(dir) : dir);
    // Making the parent can have made this one, when the folders are each other's.
    const made = nodes.get(key);
    if (made) return made;
    const name = info ? basename(info.path) : "";
    const node = add(key, info?.title || titleOfName(name) || csv?.title || "Untitled", parent, {
      info: info ?? null,
      cells: info?.properties ?? [],
      database: Boolean(info?.collection) || (csv !== undefined && csv.sources.size < 2),
    });
    if (info) nodeOfPath.set(info.path, node);
    // Several data sources are databases of their own in it.
    if (csv && csv.sources.size > 1) {
      for (const [id, title] of csv.sources) {
        if (!nodes.has(id)) add(id, title || "Untitled", node, { database: true });
      }
    }
    return node;
  };
  const folderNode = (dir: string): Node | null => {
    if (!dir) return null;
    const key = keyOfFolder(dir);
    const known = nodes.get(key) ?? addKnown(key);
    if (known) return known;
    const parent = folderNode(dirname(dir));
    // Making a database made its data sources.
    return nodes.get(key) ?? add(key, titleOfName(basename(dir)) || "Untitled", parent);
  };
  for (const key of pages.keys()) addKnown(key);
  for (const key of csvs.keys()) addKnown(key);

  for (const node of nodes.values()) {
    if (!csvs.has(node.key)) node.database ||= node.children.some((c) => c.info?.properties);
  }

  // A workspace export of one teamspace (or "Private & Shared") alone: its pages go at the top.
  const tops = [...nodes.values()].filter((n) => !n.parent);
  if (tops.length === 1 && !tops[0]!.info && !tops[0]!.database && !csvs.has(tops[0]!.key)) {
    const only = tops[0]!;
    for (const child of only.children) child.parent = null;
    nodes.delete(only.key);
  }

  // ---- Tables: which database each shows
  const tables = new Map<Node, CollectionTable[]>();
  const tableNodes = new Map<string, Node>();
  const rowNode = (row: TableRow): Node | null =>
    (row.path ? nodeOfPath.get(row.path) : null) ?? (row.id ? nodes.get(row.id) : null) ?? null;
  const columnsOf = (database: Node) =>
    new Set([
      ...(tables.get(database) ?? []).flatMap((t) => t.columns.map((c) => c.name)),
      ...(csvTables.get(database.key)?.columns ?? []),
      ...database.children.flatMap((row) => row.cells.map((c) => c.name)),
    ]);
  const show = (database: Node, table: CollectionTable) => {
    database.database = true;
    // The database's own table first: its columns are in the order people know.
    if (table.id === database.key) tables.set(database, [table, ...(tables.get(database) ?? [])]);
    else push(tables, database, table);
    for (const [index, row] of table.rows.entries()) {
      const known = rowNode(row);
      const node =
        known ??
        add(row.id ?? `${database.key}:${String(index)}`, row.title || "Untitled", database);
      // A row beside its database rather than in it: an export without folders.
      if (known && known.parent !== database && !known.parent?.database) move(known, database);
      fill(node, row.cells);
    }
  };

  const views: { page: Node; index: number; table: CollectionTable }[] = [];
  for (const page of [...nodes.values()]) {
    if (page.info?.collection) show(page, { ...page.info.collection, id: page.key });
    for (const [index, table] of (page.info?.inline ?? []).entries()) {
      views.push({ page, index, table });
    }
  }
  const settle = (find: (view: (typeof views)[number]) => Node | null) => {
    for (const view of views.splice(0)) {
      const database = find(view);
      if (!database) {
        views.push(view);
        continue;
      }
      tableNodes.set(`${view.page.info!.path}#${String(view.index)}`, database);
      show(database, view.table);
    }
  };
  // Where a database lives, its block has its id.
  settle(({ table }) => {
    const node = table.id ? nodes.get(table.id) : undefined;
    return node?.database ? node : null;
  });
  // A linked view, or a database of an export before 2025: the one its rows are in. A folder that is
  // no page's is one when a table lists what is in it (its rows need not have properties).
  settle(({ page, table }) => {
    for (const row of table.rows) {
      const parent = rowNode(row)?.parent;
      if (parent && parent !== page && (parent.database || !parent.info)) return parent;
    }
    return null;
  });
  // A linked view that shows no row the export has: the database with its title and columns. One
  // that is not there becomes a database of what the view shows, shared with other views of it.
  settle(({ page, index, table }) => {
    const title = rowKey(table.title ?? "");
    const same = [...nodes.values()].filter((node) => {
      if (!node.database || rowKey(node.title) !== title) return false;
      const columns = columnsOf(node);
      return table.columns.every((c) => columns.has(c.name));
    });
    if (same.length === 1) return same[0]!;
    const key = table.id ?? `inline:${page.key}:${String(index)}`;
    const database = add(key, table.title ?? "Untitled", page, { database: true });
    if (table.rows.length) {
      warn(
        "Shows a Notion database that is not in the export. What it shows was imported, as a collection of its own.",
        database.title,
      );
    }
    return database;
  });

  // ---- CSVs: the rows a view's filter hid, and the properties it and the pages do not show
  const csvOrder = new Map<Node, Node[]>();
  const templates = new Map<Node, Node[]>();
  for (const csv of csvTables.values()) {
    stop(signal);
    const database = nodes.get(csv.id);
    if (!database) continue;
    // The file name is cut, and "New data source" is what Notion calls the only one.
    const shown = tables.get(database)?.find((t) => t.id === csv.id)?.title;
    if (!database.info && shown) database.title = shown;
    const waiting = new Map<string, Node[]>();
    for (const row of database.children) push(waiting, rowKey(row.title), row);
    // In an export without folders, rows no table shows are beside everything else.
    for (const node of nodes.values()) {
      if (node.parent || !node.info?.properties || node === database) continue;
      const fits = node.cells.every((c) => csv.columns.includes(c.name));
      if (fits) push(waiting, rowKey(node.title), node);
    }
    const order: Node[] = [];
    const left: CsvTable["rows"] = [];
    for (const line of csv.rows) {
      const same = waiting.get(rowKey(line.title)) ?? [];
      const best = same.reduce<Node | null>(
        (a, b) => (a && agreement(a, line.cells) >= agreement(b, line.cells) ? a : b),
        null,
      );
      if (!best) {
        left.push(line);
        continue;
      }
      same.splice(same.indexOf(best), 1);
      if (best.parent !== database) move(best, database);
      fill(best, line.cells);
      order.push(best);
    }
    // A line without a page is a row the export left out, unless a title is written in a way that
    // was not recognized: then there are as many rows as lines already.
    for (const line of left.slice(0, Math.max(0, csv.rows.length - database.children.length))) {
      const title = splitPageLinks(line.title, "").text.replace(/\s+/g, " ") || "Untitled";
      order.push(
        add(`${database.key}:csv:${String(order.length)}`, title, database, {
          cells: line.cells,
        }),
      );
    }
    csvOrder.set(database, order);
    // A CSV has every row, so a page it leaves out is a template for new ones.
    const listed = new Set<Node | null>([
      ...order,
      ...(tables.get(database) ?? []).flatMap((t) => t.rows.map(rowNode)),
    ]);
    const others = database.children.filter((child) => child.info && !listed.has(child));
    if (left.length === 0 && others.length) templates.set(database, others);
  }

  // ---- An export without folders says what is inside what only by its links.
  const flat =
    pageEntries.length > 1 && new Set(pageEntries.map((e) => dirname(e.path))).size === 1;
  if (flat) {
    for (const page of [...nodes.values()]) {
      for (const shown of page.info?.order ?? []) {
        const table = "table" in shown ? page.info!.inline[shown.table] : undefined;
        const child = "path" in shown ? nodeOfPath.get(shown.path) : nodes.get(table?.id ?? "");
        if (child && !child.parent && child !== page) move(child, page);
      }
    }
  }

  // ---- Siblings in the order their parent shows them (a page's links and databases, a database's
  // table, then its CSV), then by title.
  const shownIn = (parent: Node): (Node | null)[] => {
    const inPage = (parent.info?.order ?? []).map((shown) =>
      "path" in shown
        ? (nodeOfPath.get(shown.path) ?? null)
        : (tableNodes.get(`${parent.info!.path}#${String(shown.table)}`) ?? null),
    );
    const inTables = (tables.get(parent) ?? []).flatMap((t) => t.rows.map(rowNode));
    return [...inPage, ...inTables, ...(csvOrder.get(parent) ?? [])];
  };
  const ordered: Node[] = [];
  const visit = (list: Node[], parent: Node | null) => {
    const position = new Map<Node, number>();
    for (const node of parent ? shownIn(parent) : []) {
      if (node && !position.has(node)) position.set(node, position.size);
    }
    const at = (node: Node) => position.get(node) ?? Infinity;
    for (const node of list.sort((a, b) => (at(a) === at(b) ? byTitle(a, b) : at(a) - at(b)))) {
      ordered.push(node);
      visit(node.children, node);
    }
  };
  visit(
    [...nodes.values()].filter((n) => !n.parent),
    null,
  );

  const bare = ordered.filter((n) => n.parent?.database && csvTables.has(n.parent.key));
  return {
    ordered,
    nodeOfPath,
    nodeOfNotionId: (id) => nodes.get(id) ?? null,
    nodeOfFolder: (dir) => nodes.get(keyOfFolder(dir)) ?? null,
    tableNode: (path, index) => tableNodes.get(`${path}#${String(index)}`) ?? null,
    tablesOf: (database) => tables.get(database) ?? [],
    templatesOf: (database) => templates.get(database) ?? [],
    csvOf: (database) => csvTables.get(database.key) ?? null,
    withoutSubpages: bare.length
      ? bare.every((row) => !row.info)
      : pageEntries.length === 1 && [...pages.values()].some((p) => p.missing > 0),
  };
}

// What a row's own page says stays.
function fill(node: Node, cells: readonly PropertyCell[]) {
  const known = new Set(node.cells.map((c) => c.name));
  const extra = cells.filter(
    (c) => !known.has(c.name) && (c.text || c.links.length || c.checked !== null),
  );
  if (extra.length) node.cells = [...node.cells, ...extra];
}

// The page or database a folder has the insides of, by key: Notion's id, or the path of a folder that
// is neither's (a teamspace, a database of an old export without its CSV).
function folderKeys(
  entries: readonly ImportEntry[],
  pages: ReadonlyMap<string, PageInfo>,
  csvs: ReadonlyMap<string, CsvDatabase>,
): (dir: string) => string {
  // What is beside a folder and can own it: names by folder, then by title.
  const beside = new Map<string, Map<string, Set<string>>>();
  const note = (dir: string, title: string, key: string) => {
    const names = beside.get(dir) ?? new Map<string, Set<string>>();
    beside.set(dir, names);
    names.set(title, (names.get(title) ?? new Set()).add(key));
  };
  const folders = new Set<string>();
  for (const entry of entries) {
    const name = basename(entry.path);
    const dir = dirname(entry.path);
    for (let d = dir; d && !folders.has(d); d = dirname(d)) folders.add(d);
    const csv = csvNameOf(name);
    if (csv) note(dir, csv.title, csv.id);
    else if (isPage(entry)) note(dir, titleOfName(name), notionIdOf(name)!);
  }

  const known = new Map<string, string>();
  const find = (dir: string): string | null => {
    const name = basename(dir);
    const above = dirname(dir);
    const id = notionIdOf(name);
    if (id) return id;
    const names = beside.get(above);
    const short = shortIdOf(name);
    if (short) {
      for (const key of names?.get(short.title) ?? []) {
        if (key.startsWith(short.first) && key.endsWith(short.last)) return key;
      }
    }
    // Of pages with one title, those without a folder of their own by short id.
    const same = [...(names?.get(name) ?? [])].filter(
      (key) =>
        !folders.has(`${above ? `${above}/` : ""}${name} ${key.slice(0, 4)}-${key.slice(-4)}`),
    );
    if (same.length > 1) {
      const linked = same.find((key) => pages.get(key)?.folders.includes(dir));
      return linked ?? same.find((key) => csvs.has(key)) ?? same[0]!;
    }
    if (same.length === 1) return same[0]!;
    // A database's folder has one for each data source.
    const database = above ? csvs.get(keyOf(above)) : undefined;
    for (const [source, title] of database?.sources ?? []) {
      if (title === name) return database!.sources.size > 1 ? source : database!.id;
    }
    return null;
  };
  const keyOf = (dir: string): string => {
    let key = known.get(dir);
    if (key === undefined) {
      key = find(dir) ?? `folder:${dir}`;
      known.set(dir, key);
    }
    return key;
  };
  return keyOf;
}
