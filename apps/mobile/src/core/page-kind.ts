import { isSheet } from "@lydie/contract";
import type { Database } from "@lydie/contract";

// "row" and "record": in a collection of pages, and in a sheet, whose rows have no text or subpages.
export type PageKind = "page" | "collection" | "row" | "record";

type Collection = Pick<Database, "id" | "config">;

export function pageKind(
  collections: readonly Collection[],
  page: { id: string; parentId: string | null },
): PageKind {
  if (collections.some((c) => c.id === page.id)) return "collection";
  const parent = collections.find((c) => c.id === page.parentId);
  if (!parent) return "page";
  return isSheet(parent.config) ? "record" : "row";
}
