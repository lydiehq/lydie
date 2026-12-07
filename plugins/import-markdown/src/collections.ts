// Collections in a folder of Markdown files: a .base file (Obsidian Bases, which is also how a
// Lydie export writes a collection) makes the folder of its notes a collection, with the file's
// properties, views and settings. Read with the reader the file bridge uses, so an export comes
// back as the folder would open.
import { fromFileValue, isUuid } from "@lydie/plugin-api/databases";
import type { PropertyValue } from "@lydie/plugin-api/databases";
import { newImportId, readBase } from "@lydie/plugin-api/import";
import type { ImportEntry, ImportPage, ImportWarning } from "@lydie/plugin-api/import";

const BASE = /\.base$/i;
const LINK = /^\[\[.*\]\]$/;

const basename = (path: string) => path.slice(path.lastIndexOf("/") + 1);
const dirname = (path: string) => (path.includes("/") ? path.slice(0, path.lastIndexOf("/")) : "");

// The folder a .base file sits in when it is named after it (`Tasks/Tasks.base`), which is where
// Lydie keeps a collection's file.
export function collectionFolder(path: string): string | null {
  const dir = dirname(path);
  const name = basename(path).replace(BASE, "");
  return dir && basename(dir).toLowerCase() === name.toLowerCase() ? dir : null;
}

export type CollectionSource = {
  bases: readonly ImportEntry[];
  // Pages by their path from the top, without the extension, lower-cased.
  pages: ReadonlyMap<string, ImportPage>;
  // The id a page's file gave it (a Lydie export's `id:`), by page id. .base files name documents
  // by these.
  writtenIds: ReadonlyMap<string, string>;
  // The import's file a row's value points at, as `importFileRef`.
  fileRef(target: string, row: ImportPage): string | null;
  warnings: ImportWarning[];
};

// A copy with every string (and key: summaries are keyed by property) that is one of `ids`
// replaced.
function remap<T>(value: T, ids: ReadonlyMap<string, string>): T {
  if (typeof value === "string") return (ids.get(value) ?? value) as T;
  if (Array.isArray(value)) return value.map((v: unknown) => remap(v, ids)) as T;
  if (value && typeof value === "object") {
    return Object.fromEntries(
      Object.entries(value).map(([k, v]) => [ids.get(k) ?? k, remap(v, ids)]),
    ) as T;
  }
  return value;
}

// Makes the pages that .base files describe collections, and moves their rows' relation and files
// values (links in a file) to `values`. Returns how many .base files describe no folder of the
// import.
export async function addCollections(source: CollectionSource): Promise<number> {
  const { pages, writtenIds, warnings } = source;
  const named = new Map<string, ImportPage[]>();
  for (const [key, page] of pages) {
    named.set(basename(key), [...(named.get(basename(key)) ?? []), page]);
  }
  // As links resolve: a path from the top, or a name only one page has.
  const pageFor = (target: string): ImportPage | null => {
    const key = target.trim().replace(/\.md$/i, "").toLowerCase();
    const byName = named.get(basename(key));
    return pages.get(key) ?? (byName?.length === 1 ? byName[0]! : null);
  };

  const read = [];
  let left = 0;
  for (const base of source.bases) {
    let text: string;
    try {
      text = await base.text();
    } catch (error) {
      const reason = error instanceof Error ? error.message : String(error);
      warnings.push({ source: base.path, message: `Could not be read: ${reason}` });
      continue;
    }
    const result = await readBase(text, {
      newId: newImportId,
      // By the id the file gave the page, so what the file says twice (a filter, as Obsidian
      // reads it and as Lydie does) still agrees.
      idFor: (link) => {
        const page = pageFor(link);
        return page ? (writtenIds.get(page.id) ?? page.id) : null;
      },
    });
    const folder = collectionFolder(base.path) ?? result.folder;
    const page = folder === null ? undefined : pages.get(folder.toLowerCase());
    if (!page || page.database) {
      left++;
      continue;
    }
    for (const message of result.warnings) warnings.push({ source: base.path, message });
    page.database = { properties: [] };
    read.push({ page, result });
  }

  // New ids for the properties and views, and the import's pages for the documents the files name
  // (a relation's collection, row templates, relation values in filters).
  const ids = new Map<string, string>();
  for (const [pageId, written] of writtenIds) ids.set(written, pageId);
  for (const { page, result } of read) {
    if (result.id) ids.set(result.id, page.id);
    for (const item of [...result.definition.properties, ...result.definition.views]) {
      ids.set(item.id, newImportId());
    }
  }

  const rows = new Map<string, ImportPage[]>();
  for (const page of pages.values()) {
    if (page.parentId) rows.set(page.parentId, [...(rows.get(page.parentId) ?? []), page]);
  }
  for (const { page, result } of read) {
    const definition = remap(result.definition, ids);
    page.database = { properties: definition.properties, definition };
    const linked = definition.properties.filter((p) => p.type === "relation" || p.type === "files");
    for (const row of rows.get(page.id) ?? []) {
      for (const property of linked) {
        const written = row.properties?.[property.key];
        if (written === undefined) continue;
        delete row.properties![property.key];
        const value = fromFileValue(property, written, {
          idFor: (target) =>
            property.type === "relation"
              ? (pageFor(target)?.id ?? null)
              : source.fileRef(target, row),
        });
        const list: PropertyValue[] = Array.isArray(value) ? value : [];
        const kept = list.flatMap((item) => {
          if (typeof item !== "string") return [];
          if (property.type === "files") return LINK.test(item.trim()) ? [] : [item];
          const id = ids.get(item) ?? item;
          return isUuid(id) ? [id] : [];
        });
        if (kept.length) row.values = { ...row.values, [property.id]: kept };
      }
      if (row.properties && Object.keys(row.properties).length === 0) delete row.properties;
    }
  }
  return left;
}
