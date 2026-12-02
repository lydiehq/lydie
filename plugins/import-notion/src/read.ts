// Notion's HTML export as an import plan. Pages are folders and files named "<title> <id>": a
// page's sub-pages are in the folder of the same name next to it, a database's rows in its folder
// (an inline database has a folder but no page of its own). Two passes over the pages: the first
// (tree.ts) reads titles, properties and tables (to know every page, database and file), the second
// converts the bodies, whose links need all of that.

import type { PropertyValue } from "@lydie/plugin-api/databases";
import { importFileRef } from "@lydie/plugin-api/import";
import type {
  ImportEntry,
  ImportPage,
  ImportPlan,
  ImportReadContext,
  ImportWarning,
} from "@lydie/plugin-api/import";

import { prepareBody } from "./body.ts";
import { basename, dirname, extensionOf, notionIdOf } from "./names.ts";
import { parsePage } from "./page.ts";
import { exportEntries, isPage, readTree, stop } from "./tree.ts";
import type { Node } from "./tree.ts";

export const MARKDOWN_EXPORT =
  "This is a Markdown & CSV export. Export again from Notion with the format set to HTML: it " +
  "keeps the types and colours of database properties and the links between databases.";

const NOT_NOTION =
  "No Notion pages were found. Pick the .zip file Notion sent you, exported as HTML.";

export async function readNotionExport(
  files: readonly File[],
  context: ImportReadContext,
): Promise<ImportPlan> {
  context.onProgress({ done: 0, total: 0, label: "Opening the export" });
  return planFromEntries(await exportEntries(files), context);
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

  const tree = await readTree(entries, { signal, warn, onProgress: context.onProgress });
  const { ordered, nodes, nodeOfPath, emptyInline, databases, fileEntries, files } = tree;
  const { fileOf, pageOf, pageOfNotionId } = tree;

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
        const description = doc.querySelector(".page-description");
        const html =
          (description?.textContent?.trim() ? `<p>${description.innerHTML}</p>` : "") +
          (body
            ? prepareBody(body, {
                dir: dirname(info.path),
                pageOf,
                pageOfNotionId,
                databaseOfRow: (path) => {
                  const row = nodeOfPath.get(path);
                  return row?.parent?.database ? row.parent.id : null;
                },
                emptyDatabaseAt: (index) =>
                  emptyInline.get(`${info.path}#${String(index)}`)?.id ?? null,
                fileOf: (path) => fileOf(path, node.id),
                warn: (message) => warn(message, node.title),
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
    const built = databases.get(node);
    const values = node.parent ? databases.get(node.parent)?.values.get(node.id) : undefined;
    pages.push({
      id: node.id,
      parentId: node.parent?.id ?? null,
      title: node.title,
      markdown,
      ...(Object.keys(properties).length ? { properties } : {}),
      ...(built ? { database: built.database } : {}),
      ...(values && Object.keys(values).length ? { values } : {}),
    });
  }

  // Files nothing links to still come along, with the page whose folder they are in.
  for (const path of fileEntries.keys()) {
    if (files.has(path)) continue;
    let owner: Node | null = null;
    for (let dir = dirname(path); dir && !owner; dir = dirname(dir)) {
      const id = notionIdOf(basename(dir));
      owner = (id && nodes.get(id)) || null;
    }
    fileOf(path, owner?.id ?? null);
  }

  return { rootTitle: "Notion", pages, files: [...files.values()], warnings };
}
