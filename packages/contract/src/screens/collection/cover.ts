import { isUrlLike, rowValue } from "../../collection/index.ts";
import type {
  DatabaseDefinition,
  DatabaseProperty,
  DatabaseView,
  ViewRow,
} from "../../database/index.ts";
// The image on a board's cards, as the view says: from a property of files, or the first in the
// page's text.
import { isUuid } from "../../ids.ts";

export type CardCover = {
  // Null: from the page's text.
  property: DatabaseProperty | null;
  height: number;
  contain: boolean;
};

const FLAT = 120;
// A book or a cassette is drawn on the desktop; here its image is shown whole.
const OBJECT = 160;

// Null for cards without one. A hosted page's text is not in this phone's database, so there its
// images cannot be known and no room is left for them.
export function cardCover(
  { properties }: Pick<DatabaseDefinition, "properties">,
  { config: { layout } }: Pick<DatabaseView, "config">,
  hosted: boolean,
): CardCover | null {
  const { cover, coverStyle = "flat", coverFit } = layout;
  if (!cover) return null;
  const property =
    cover.type === "property" ? properties.find((p) => p.id === cover.propertyId) : null;
  if (property === undefined || (property === null && hosted)) return null;
  const flat = coverStyle === "flat";
  return { property, height: flat ? FLAT : OBJECT, contain: !flat || coverFit === "contain" };
}

// An attachment's id or an address; a file's name typed by hand shows nothing, as on the web.
export function coverSource(property: DatabaseProperty, row: ViewRow): string | null {
  const value = rowValue(property, row);
  const first: unknown = Array.isArray(value) ? value[0] : null;
  return typeof first === "string" && (isUrlLike(first) || isUuid(first)) ? first : null;
}

const IMAGE = /!\[[^\]]*\]\(([^)\s]+)|!\[\[([^\]|#]+\.(?:png|jpe?g|gif|webp|avif))/i;

// For a cover whose `property` is null: the first image in a page's Markdown.
export function firstImage(markdown: string): string | null {
  const found = IMAGE.exec(markdown);
  return found?.[1] ?? found?.[2] ?? null;
}
