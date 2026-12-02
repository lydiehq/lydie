// The first pass over an export: every page's title, properties and tables, the tree they make, its
// files and its databases. The import converts the bodies after it (read.ts); the report
// (report.ts) needs nothing more.
import { importEntries, newImportId } from "@lydie/plugin-api/import";
import type { ImportEntry, ImportFile, ImportProgress } from "@lydie/plugin-api/import";

import { inferDayFirst } from "./dates.ts";
import { basename, contentTypeOf, dirname, extensionOf, notionIdOf, titleOfName } from "./names.ts";
import { parsePage, readPage } from "./page.ts";
import type { CollectionTable, PageInfo } from "./page.ts";
import { buildDatabase } from "./schema.ts";
import type { BuiltDatabase } from "./schema.ts";

// Each part of Notion's export starts with this folder.
const EXPORT_ROOT = /^Export-[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}\//i;

export const exportEntries = (files: readonly File[]): Promise<ImportEntry[]> =>
  importEntries(files, { stripRoot: EXPORT_ROOT });

export type Node = {
  key: string;
  id: string;
  title: string;
  parent: Node | null;
  info: PageInfo | null;
  children: Node[];
  database: boolean;
};

export function stop(signal: AbortSignal) {
  if (signal.aborted) throw new DOMException("The import was stopped", "AbortError");
}

const byTitle = (a: Node, b: Node) =>
  a.title.localeCompare(b.title, undefined, { numeric: true, sensitivity: "base" });

export const isPage = (e: ImportEntry) =>
  extensionOf(e.path) === "html" && notionIdOf(basename(e.path)) !== null;
// A page or a database of a Markdown & CSV export, or the CSV copy of a database in an HTML one.
export const isTable = (e: ImportEntry) =>
  ["md", "csv"].includes(extensionOf(e.path)) && notionIdOf(basename(e.path)) !== null;

export type TreeContext = {
  onProgress(progress: ImportProgress): void;
  signal: AbortSignal;
  warn(message: string, source?: string): void;
  // Each page as it is read, while its document is there.
  onPage?(info: PageInfo, doc: Document): void;
};

export type ExportTree = {
  // Parents before their children, in the order Notion shows them.
  ordered: Node[];
  nodes: ReadonlyMap<string, Node>;
  nodeOfPath: ReadonlyMap<string, Node>;
  // The database made for a page's `#index`th inline table when it had no rows (`<path>#<index>`).
  emptyInline: ReadonlyMap<string, Node>;
  databases: ReadonlyMap<Node, BuiltDatabase>;
  // The export's files that are not pages, by path, and those something links to so far.
  fileEntries: ReadonlyMap<string, ImportEntry>;
  files: ReadonlyMap<string, ImportFile>;
  fileOf(path: string, pageId: string | null): string | null;
  pageOf(path: string): string | null;
  pageOfNotionId(id: string): string | null;
};

export async function readTree(
  entries: readonly ImportEntry[],
  context: TreeContext,
): Promise<ExportTree> {
  const { signal, warn } = context;
  const pageEntries = entries.filter(isPage);

  const nodes = new Map<string, Node>();
  const nodeOfPath = new Map<string, Node>();
  const folderNode = (dir: string): Node | null => {
    if (!dir) return null;
    const segment = basename(dir);
    const notionId = notionIdOf(segment);
    const key = notionId ?? `folder:${dir}`;
    let node = nodes.get(key);
    if (!node) {
      node = {
        key,
        id: newImportId(),
        title: titleOfName(segment) || "Untitled",
        parent: folderNode(dirname(dir)),
        info: null,
        children: [],
        database: false,
      };
      nodes.set(key, node);
    }
    return node;
  };

  for (const [index, entry] of pageEntries.entries()) {
    stop(signal);
    context.onProgress({ done: index, total: pageEntries.length, label: "Reading pages" });
    const key = notionIdOf(basename(entry.path))!;
    const existing = nodes.get(key);
    if (existing?.info) continue;
    let info: PageInfo;
    try {
      const doc = parsePage(await entry.text());
      info = readPage(entry.path, doc);
      context.onPage?.(info, doc);
    } catch (error) {
      warn(
        `Could not be read: ${error instanceof Error ? error.message : String(error)}`,
        entry.path,
      );
      continue;
    }
    let parent = folderNode(dirname(entry.path));
    // A page kept inside its own folder.
    if (parent?.key === key) parent = parent.parent;
    const node = existing ?? {
      key,
      id: newImportId(),
      title: "",
      parent,
      info: null,
      children: [],
      database: false,
    };
    node.info = info;
    node.title = info.title || titleOfName(basename(entry.path)) || "Untitled";
    if (!existing) nodes.set(key, node);
    nodeOfPath.set(entry.path, node);
  }

  for (const node of nodes.values()) node.parent?.children.push(node);
  for (const node of nodes.values()) {
    node.database = Boolean(node.info?.collection) || node.children.some((c) => c.info?.properties);
  }

  // A workspace export of one teamspace (or "Private & Shared") alone: its pages go at the top.
  let roots = [...nodes.values()].filter((n) => !n.parent);
  if (roots.length === 1 && !roots[0]!.info && !roots[0]!.database) {
    const only = roots[0]!;
    for (const child of only.children) child.parent = null;
    roots = only.children;
    nodes.delete(only.key);
  }

  // The tables of inline databases, from the pages that show them. The rows of one are in a folder
  // with no page of its own, the database (also when the rows have no properties besides their
  // title, so no row says it is one). An empty one has no folder: a database of the table's
  // columns, under the page that shows it.
  const inlineTable = new Map<Node, CollectionTable>();
  const emptyInline = new Map<string, Node>();
  for (const node of [...nodes.values()]) {
    for (const [index, table] of (node.info?.inline ?? []).entries()) {
      const row = table.rows.map((p) => nodeOfPath.get(p)).find(Boolean);
      if (row?.parent && !row.parent.info && row.parent !== node) {
        row.parent.database = true;
        inlineTable.set(row.parent, table);
      } else if (table.rows.length === 0 && node.info) {
        const database: Node = {
          key: `inline:${node.key}:${String(index)}`,
          id: newImportId(),
          title: table.title || "Untitled",
          parent: node,
          info: null,
          children: [],
          database: true,
        };
        nodes.set(database.key, database);
        node.children.push(database);
        inlineTable.set(database, table);
        emptyInline.set(`${node.info.path}#${String(index)}`, database);
      }
    }
  }

  // Siblings in the order their parent shows them (its links to sub-pages, a database's table),
  // then by title.
  const childOf = (parent: Node, path: string): Node | null => {
    for (let n = nodeOfPath.get(path) ?? null; n; n = n.parent) if (n.parent === parent) return n;
    return null;
  };
  const sortChildren = (parent: Node | null, list: Node[]) => {
    const order = parent?.info?.order ?? (parent ? (inlineTable.get(parent)?.rows ?? []) : []);
    const position = new Map<Node, number>();
    if (parent) {
      for (const path of order) {
        const child = childOf(parent, path);
        if (child && !position.has(child)) position.set(child, position.size);
      }
    }
    return list.sort((a, b) => {
      const pa = position.get(a);
      const pb = position.get(b);
      if (pa !== undefined && pb !== undefined) return pa - pb;
      if (pa !== undefined) return -1;
      if (pb !== undefined) return 1;
      return byTitle(a, b);
    });
  };
  const ordered: Node[] = [];
  const visit = (list: Node[], parent: Node | null) => {
    for (const node of sortChildren(parent, list)) {
      ordered.push(node);
      visit(node.children, node);
    }
  };
  visit(roots, null);

  const byId = new Map(ordered.map((n) => [n.id, n]));

  // ---- Files: the export's other files, uploaded with the page that shows them.
  const fileEntries = new Map(
    entries
      .filter((e) => !isPage(e) && !isTable(e) && basename(e.path) !== "index.html")
      .map((e) => [e.path, e]),
  );
  const files = new Map<string, ImportFile>();
  const fileOf = (path: string, pageId: string | null): string | null => {
    const known = files.get(path);
    if (known) return known.id;
    const entry = fileEntries.get(path);
    if (!entry) return null;
    let name = basename(path);
    try {
      name = decodeURIComponent(name);
    } catch {
      // Not encoded after all.
    }
    const file: ImportFile = {
      id: newImportId(),
      name,
      contentType: contentTypeOf(path),
      pageId,
      size: entry.size,
      read: entry.read,
    };
    files.set(path, file);
    return file.id;
  };

  const pageOf = (path: string) => nodeOfPath.get(path)?.id ?? null;
  const pageOfNotionId = (id: string) => (id ? (nodes.get(id)?.id ?? null) : null);
  const databaseOf = (pageId: string) => {
    const parent = byId.get(pageId)?.parent;
    return parent?.database ? parent.id : null;
  };

  // ---- Databases
  const dayFirst = inferDayFirst(
    ordered.flatMap((n) => n.info?.properties?.flatMap((c) => c.times.map((t) => t.text)) ?? []),
  );
  const databases = new Map<Node, BuiltDatabase>();
  for (const node of ordered) {
    if (!node.database) continue;
    databases.set(
      node,
      buildDatabase(
        {
          id: node.id,
          title: node.title,
          table: node.info?.collection ?? inlineTable.get(node) ?? null,
          rows: node.children.map((row) => ({
            id: row.id,
            title: row.title,
            dir: row.info ? dirname(row.info.path) : "",
            cells: row.info?.properties ?? [],
          })),
        },
        { pageOf, pageOfNotionId, databaseOf, fileOf, dayFirst, warn },
      ),
    );
  }

  return {
    ordered,
    nodes,
    nodeOfPath,
    emptyInline,
    databases,
    fileEntries,
    files,
    fileOf,
    pageOf,
    pageOfNotionId,
  };
}
