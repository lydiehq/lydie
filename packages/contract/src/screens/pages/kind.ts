import type { Database } from "../../database/index.ts";
import { isSheet } from "../../database/index.ts";
import type { PageKind } from "../schema.ts";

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

const text = (value: unknown) => (typeof value === "string" && value.trim() ? value : null);

// A page as a list shows it.
export const faceOf = ({
  id,
  title,
  properties,
}: {
  id: string;
  title: string;
  properties: Record<string, unknown>;
}) => ({ id, title: title || "Untitled", icon: text(properties.icon) });
