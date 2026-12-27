import { isSheet } from "@lydie/contract";
import type { Database } from "@lydie/contract";

// "row" and "record": in a collection of pages, and in a sheet, whose rows have no text or subpages.
export type PageKind = "page" | "collection" | "row" | "record";

type Collection = Pick<Database, "id" | "config">;

export const indexCollections = <T extends Collection>(collections: readonly T[]) =>
  new Map(collections.map((c) => [c.id, c]));

export function kindIn(
  collections: ReadonlyMap<string, Collection>,
  page: { id: string; parentId: string | null },
): PageKind {
  if (collections.has(page.id)) return "collection";
  const parent = page.parentId ? collections.get(page.parentId) : undefined;
  if (!parent) return "page";
  return isSheet(parent.config) ? "record" : "row";
}

export const pageKind = (
  collections: readonly Collection[],
  page: { id: string; parentId: string | null },
): PageKind => kindIn(indexCollections(collections), page);
