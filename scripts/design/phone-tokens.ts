// The names native apps draw with (native-tokens.json) as colours: from the web's theme where it has them.
import { DOODLE_COLORS } from "../../packages/ui/src/identity/doodles.ts";
import native from "./native-tokens.json";
import { colorOf } from "./theme.ts";
import type { Theme } from "./theme.ts";

type Said = string | string[];

export function phoneTokens(theme: Theme) {
  const pair = (said: Said) => {
    const [light, dark = light] = typeof said === "string" ? [said] : said;
    return [colorOf(theme, light!, "light"), colorOf(theme, dark!, "dark")];
  };
  const pairs = (all: Record<string, Said>) =>
    Object.fromEntries(Object.entries(all).map(([name, said]) => [name, pair(said)]));
  return {
    ink: pairs(native.ink),
    options: Object.fromEntries(
      Object.entries(native.options).map(([name, { fill, text, mark }]) => [
        name,
        // A chart's marks are the same on both grounds.
        { fill: pair(fill), text: pair(text), mark: colorOf(theme, mark, "light") },
      ]),
    ),
    // The web's own classes.
    icons: pairs(
      Object.fromEntries(
        Object.entries(DOODLE_COLORS).map(([name, value]) => [name, value.replace(/^text-/, "")]),
      ),
    ),
    row: native.row,
  };
}
