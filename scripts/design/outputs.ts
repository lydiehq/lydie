import { join } from "node:path";

import { buildPageCovers } from "./page-covers.ts";
import { buildPageIcons } from "./page-icons.ts";

const root = join(import.meta.dir, "../..");

// What the native apps draw page icons and covers from, by the file each keeps it in. No app reads
// another's: a bundler sees its own folder only.
export async function designFiles(): Promise<Record<string, Uint8Array<ArrayBuffer>>> {
  const json = (value: unknown) => new TextEncoder().encode(`${JSON.stringify(value, null, 2)}\n`);
  const [{ font, glyphs }, covers] = await Promise.all([buildPageIcons(), buildPageCovers()]);
  return {
    "apps/mobile/assets/page-icons.otf": font,
    "apps/mobile/src/core/page-icon-glyphs.json": json(glyphs),
    "apps/mobile/src/core/page-cover-fills.json": json(covers),
    "apps/ios/Resources/page-icons.otf": font,
    "apps/ios/design/page-icon-glyphs.json": json(glyphs),
    "apps/ios/design/page-cover-fills.json": json(covers),
  };
}

export const pathOf = (file: string) => join(root, file);
