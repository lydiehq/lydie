// What a page's `cover` says, in the forms the web writes (`pageCoverOf` and `coverFillOf` in
// @lydie/plugin-api). How a named one looks is each app's.
import type { PageHeadState } from "./contract.ts";

// Held to the web's own by `page-cover.test.ts` in apps/mobile.
export const COVER_COLORS: readonly string[] =
  "gray brown red orange yellow green teal blue indigo purple pink black sand blush mint sky lavender".split(
    " ",
  );
export const COVER_GRADIENTS: readonly string[] =
  "dawn peach sunset berry dusk iris ocean lagoon meadow haze aurora night".split(" ");

const isFill = (name: string) =>
  COVER_COLORS.includes(name) ||
  /^#(?:[0-9a-f]{3}|[0-9a-f]{6})$/.test(name) ||
  (name.startsWith("gradient:") && COVER_GRADIENTS.includes(name.slice("gradient:".length)));

// Null without a cover, and for an image in a hosted workspace, which a phone does not show yet.
export function coverOf(
  properties: Record<string, unknown>,
  hosted: boolean,
): PageHeadState["cover"] {
  const image = typeof properties.cover === "string" ? properties.cover.trim() : "";
  if (!image) return null;
  const fill = image.toLowerCase();
  if (isFill(fill)) return { kind: "fill", fill };
  if (hosted) return null;
  const raw = Number(properties["cover-position"] ?? 50);
  return {
    kind: "image",
    image,
    position: Number.isFinite(raw) ? Math.max(0, Math.min(100, raw)) : 50,
  };
}
