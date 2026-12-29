import { join } from "node:path";

import { themeKotlin } from "./kotlin.ts";
import { buildPageCovers } from "./page-covers.ts";
import { buildPageIcons } from "./page-icons.ts";
import { themeSwift, tokensSwift } from "./swift.ts";
import { readTheme, themeFiles } from "./theme.ts";
import { themeTokens } from "./tokens-json.ts";

const root = join(import.meta.dir, "../..");

// What the native apps draw with, by the file each keeps it in. No app reads
// another's: a bundler sees its own folder only.
export async function designFiles(): Promise<Record<string, Uint8Array<ArrayBuffer>>> {
  const text = (value: string) => new TextEncoder().encode(value);
  const json = (value: unknown) => text(`${JSON.stringify(value, null, 2)}\n`);
  const theme = readTheme(await themeFiles());
  const [{ font, glyphs }, covers] = await Promise.all([buildPageIcons(), buildPageCovers()]);
  return {
    "apps/ios/Resources/page-icons.otf": font,
    "apps/ios/design/page-icon-glyphs.json": json(glyphs),
    "apps/ios/design/page-cover-fills.json": json(covers),
    "apps/ios/Sources/LydieApp/Design/Tokens.swift": text(tokensSwift(theme, glyphs, covers)),
    "apps/ios/Sources/LydieApp/Design/WebTheme.swift": text(themeSwift(theme)),
    "packages/ui/generated/tokens.json": json(themeTokens(theme)),
    "apps/android/ui/src/main/res/font/page_icons.otf": font,
    "apps/android/ui/src/main/kotlin/co/lydie/design/Tokens.kt": text(
      themeKotlin(theme, glyphs, covers),
    ),
  };
}

export const pathOf = (file: string) => join(root, file);

// Files that say something else than they should. The formatter lays JSON out its own way.
export async function outOfDate(): Promise<string[]> {
  const said = (file: string, bytes: Uint8Array) =>
    file.endsWith(".json")
      ? JSON.stringify(JSON.parse(new TextDecoder().decode(bytes)))
      : Buffer.from(bytes).toString("base64");
  const stale: string[] = [];
  for (const [file, bytes] of Object.entries(await designFiles())) {
    const kept = Bun.file(pathOf(file));
    if (!(await kept.exists()) || said(file, await kept.bytes()) !== said(file, bytes))
      stale.push(file);
  }
  return stale;
}
