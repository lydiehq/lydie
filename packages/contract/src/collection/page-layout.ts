import { pageLayoutOf } from "../database/index.ts";
import type { DatabaseDefinition, DatabaseProperty, PageLayout } from "../database/index.ts";
import type { Document } from "../entities.ts";
// Which of a collection's properties one of its pages pins, shows and hides (LYD-488).
import { ownValue } from "../own-value.ts";

export type Placement = "pinned" | "shown" | "hidden";

// The property picking a page's layout, if it is still a select or status of the collection.
export function layoutProperty(definition: DatabaseDefinition): DatabaseProperty | null {
  const by = definition.database.config.pageLayouts?.by;
  const p = by ? definition.properties.find((x) => x.id === by) : null;
  return p && (p.type === "select" || p.type === "status" || p.type === "multiSelect") ? p : null;
}

export function layoutOfPage(definition: DatabaseDefinition, doc: Pick<Document, "properties">) {
  const by = layoutProperty(definition);
  const layouts = definition.database.config.pageLayouts;
  return pageLayoutOf(
    layouts && { ...layouts, by: by?.id ?? null },
    by ? ownValue(doc.properties, by.key) : null,
  );
}

// The collection's properties (title left out) split by the layout, each part in schema order.
export function placeProperties(
  properties: readonly DatabaseProperty[],
  layout: PageLayout | null,
): Record<Placement, DatabaseProperty[]> {
  const out: Record<Placement, DatabaseProperty[]> = { pinned: [], shown: [], hidden: [] };
  const pinned = layout?.pinned ?? [];
  for (const p of properties) {
    if (p.type === "title") continue;
    out[placementOf(layout, p.id)].push(p);
  }
  // Pinned ones in the order they were pinned.
  out.pinned.sort((a, b) => pinned.indexOf(a.id) - pinned.indexOf(b.id));
  return out;
}

export function placementOf(layout: PageLayout | null, id: string): Placement {
  if (layout?.pinned.includes(id)) return "pinned";
  if (layout?.hidden.includes(id)) return "hidden";
  return "shown";
}
