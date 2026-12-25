// Notion's HTML export as an import plan. Two passes over the pages: the first (tree.ts) reads titles,
// properties and tables, to know every page, database and file; the second converts the bodies,
// whose links need all of that.

import type { PropertyValue } from "@lydie/plugin-api/databases";
import { importEntries, importFileRef, newImportId } from "@lydie/plugin-api/import";
import type {
  ImportEntry,
  ImportFile,
  ImportPage,
  ImportPlan,
  ImportReadContext,
  ImportWarning,
} from "@lydie/plugin-api/import";

import { prepareBody } from "./body.ts";
import { inferDayFirst } from "./dates.ts";
import {
  basename,
  contentTypeOf,
  csvNameOf,
  dirname,
  extensionOf,
  normalizeNotionId,
  notionIdOf,
} from "./names.ts";
import { ownTable, parsePage } from "./page.ts";
import { pairRelations } from "./relations.ts";
import { buildDatabase } from "./schema.ts";
import { isPage, readTree, rowKey, stop } from "./tree.ts";
import type { Node } from "./tree.ts";

// Each part of Notion's export starts with this folder.
const EXPORT_ROOT = /^Export-[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}\//i;

export const MARKDOWN_EXPORT =
  "This is a Markdown & CSV export. Export again from Notion with the format set to HTML: it " +
  "keeps the types and colours of database properties and the links between databases.";

export const WITHOUT_SUBPAGES =
  "This export was made without subpages. Collections have all their rows, but what is written " +
  "inside each row, and other sub-pages, are missing. To bring them too, export again with " +
  "“Include subpages” turned on in Notion.";

const NOT_NOTION =
  "No Notion pages were found. Pick the .zip file Notion sent you, exported as HTML.";

export async function readNotionExport(
  files: readonly File[],
  context: ImportReadContext,
): Promise<ImportPlan> {
  context.onProgress({ done: 0, total: 0, label: "Opening the export" });
  return planFromEntries(await importEntries(files, { stripRoot: EXPORT_ROOT }), context);
}

export async function planFromEntries(
  entries: readonly ImportEntry[],
  context: ImportReadContext,
): Promise<ImportPlan> {
  const { signal } = context;
  const pageEntries = entries.filter(isPage);
  if (pageEntries.length === 0) {
    throw new Error(
      entries.some((e) => extensionOf(e.path) === "md") ? MARKDOWN_EXPORT : NOT_NOTION,
    );
  }

  const warnings: ImportWarning[] = [];
  const warned = new Set<string>();
  const warn = (message: string, source?: string) => {
    const key = `${source ?? ""}\n${message}`;
    if (warned.has(key)) return;
    warned.add(key);
    warnings.push(source ? { message, source } : { message });
  };

  // The export's other files, uploaded with the page that shows them.
  const fileEntries = new Map(
    entries
      .filter((e) => {
        const name = basename(e.path);
        const page = isPage(e) || (extensionOf(name) === "md" && notionIdOf(name) !== null);
        return !page && !csvNameOf(name) && name !== "index.html";
      })
      .map((e) => [e.path, e]),
  );
  const isFile = (path: string) => fileEntries.has(path);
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

  // ---- First pass: the tree.
  const tree = await readTree(entries, isFile, { signal, warn, onProgress: context.onProgress });
  const { ordered } = tree;
  if (tree.withoutSubpages) warnings.unshift({ message: WITHOUT_SUBPAGES });
  const byId = new Map(ordered.map((n) => [n.id, n]));
  const pageOf = (path: string) => tree.nodeOfPath.get(path)?.id ?? null;
  const pageOfNotionId = (id: string) => tree.nodeOfNotionId(id)?.id ?? null;
  const databaseOf = (pageId: string) => {
    const parent = byId.get(pageId)?.parent;
    return parent?.database ? parent.id : null;
  };
  const untracked = new Map<string, string[]>();
  for (const node of ordered) {
    if (!node.parent?.database || normalizeNotionId(node.key)) continue;
    const key = rowKey(node.title);
    untracked.set(key, [...(untracked.get(key) ?? []), node.id]);
  }
  const rowsTitled = (title: string) => untracked.get(rowKey(title)) ?? [];
  const databaseNamed = (title: string) => {
    const name = title.trim().toLowerCase();
    const named = ordered.filter((n) => n.database && n.title.trim().toLowerCase() === name);
    return named.length === 1 ? named[0]!.id : null;
  };

  // ---- Databases
  const dayFirst = inferDayFirst(
    ordered.flatMap((n) => n.cells.flatMap((c) => c.times.map((t) => t.text))),
  );
  const database = new Map<Node, ReturnType<typeof buildDatabase>>();
  for (const node of ordered) {
    if (!node.database) continue;
    const csv = tree.csvOf(node);
    database.set(
      node,
      buildDatabase(
        {
          id: node.id,
          title: node.title,
          titleName: csv?.titleName || null,
          tables: tree.tablesOf(node),
          names: csv?.columns ?? [],
          rows: node.children,
        },
        {
          pageOf,
          pageOfNotionId,
          databaseOf,
          rowsTitled,
          databaseNamed,
          fileOf,
          isFile,
          dayFirst,
          warn,
        },
      ),
    );
  }

  pairRelations(
    [...database].map(([node, built]) => ({ id: node.id, title: node.title, ...built })),
    warn,
  );

  // ---- Second pass: bodies.
  const pages: ImportPage[] = [];
  const entryOfPath = new Map(pageEntries.map((e) => [e.path, e]));
  const withBody = ordered.filter((n) => n.info);
  let converted = 0;
  for (const node of ordered) {
    stop(signal);
    const info = node.info;
    let markdown = "";
    const properties: Record<string, PropertyValue> = {};
    if (info) {
      context.onProgress({ done: converted++, total: withBody.length, label: "Converting pages" });
      if (info.icon) properties.icon = info.icon;
      if (info.cover && "url" in info.cover) properties.cover = info.cover.url;
      else if (info.cover) {
        const file = fileOf(info.cover.path, node.id);
        if (file) properties.cover = importFileRef(file);
      }
      try {
        const entry = entryOfPath.get(info.path)!;
        const doc = parsePage(await entry.text());
        const body = doc.querySelector(".page-body");
        // A database's own page: its table is the collection.
        const own = ownTable(doc.querySelector("article") ?? doc.body);
        if (own) {
          (own.closest(".collection-content-wrapper") ?? own).remove();
          for (const br of body?.querySelectorAll(":scope > br") ?? []) br.remove();
        }
        const description = doc.querySelector(".page-description");
        const html =
          (description?.textContent?.trim() ? `<p>${description.innerHTML}</p>` : "") +
          (body
            ? prepareBody(body, {
                dir: dirname(info.path),
                pageOf,
                pageOfNotionId,
                databaseAt: (index) => tree.tableNode(info.path, index)?.id ?? null,
                fileOf: (path) => fileOf(path, node.id),
              })
            : "");
        markdown = html.trim() ? context.app.editor.fromHtml(html) : "";
      } catch (error) {
        warn(
          `Its content could not be converted: ${error instanceof Error ? error.message : String(error)}`,
          node.title,
        );
      }
    }
    const built = database.get(node);
    const templates = tree.templatesOf(node).map((n) => n.id);
    const values = node.parent ? database.get(node.parent)?.values.get(node.id) : undefined;
    pages.push({
      id: node.id,
      parentId: node.parent?.id ?? null,
      title: node.title,
      markdown,
      ...(Object.keys(properties).length ? { properties } : {}),
      ...(built
        ? { database: { ...built.database, ...(templates.length ? { templates } : {}) } }
        : {}),
      ...(values && Object.keys(values).length ? { values } : {}),
    });
  }

  // Files nothing links to still come along, with the page whose folder they are in.
  for (const path of fileEntries.keys()) {
    if (files.has(path)) continue;
    let owner: Node | null = null;
    for (let dir = dirname(path); dir && !owner; dir = dirname(dir)) {
      owner = tree.nodeOfFolder(dir);
    }
    fileOf(path, owner?.id ?? null);
  }

  return { rootTitle: "Notion", pages, files: [...files.values()], warnings };
}
