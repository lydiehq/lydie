// What a page's `icon` says and how the phone draws it. The forms are the web's
// (`parseDoodleIcon` and `parseSetIcon` in @lydie/ui): any short text, usually an emoji;
// `doodle:star`, `doodle:star:blue`; `mingcute:pizza`, `mingcute:pizza:blue`.
import drawn from "./page-icon-glyphs.json";

export type PageIcon =
  | { kind: "text"; text: string }
  // A glyph of assets/page-icons.otf.
  | { kind: "drawing"; glyph: string; color: string };

// The web's colours (`DOODLE_COLORS`). Only gray follows the theme.
export const ICON_COLORS: Record<string, { light: string; dark: string }> = {
  gray: { light: "#525252", dark: "#a5a5a5" },
  brown: { light: "#9a6b43", dark: "#9a6b43" },
  orange: { light: "#ff6900", dark: "#ff6900" },
  yellow: { light: "#fe9a00", dark: "#fe9a00" },
  green: { light: "#00a63e", dark: "#00a63e" },
  blue: { light: "#155dfc", dark: "#155dfc" },
  purple: { light: "#9810fa", dark: "#9810fa" },
  pink: { light: "#f6339a", dark: "#f6339a" },
  red: { light: "#fb2c36", dark: "#fb2c36" },
};

let glyphs: Map<string, number> | null = null;

function glyphOf(icon: string): number | undefined {
  if (!glyphs) {
    glyphs = new Map();
    let code = drawn.firstCode;
    for (const name of drawn.doodles.split(" ")) {
      glyphs.set(`doodle:${name}`, code);
      code += drawn.doodleSizes.length;
    }
    for (const name of drawn.mingcute.split(" ")) glyphs.set(`mingcute:${name}`, code++);
  }
  return glyphs.get(icon);
}

// Null without an icon, and for a drawing this version does not have.
export function pageIcon(
  properties: Record<string, unknown>,
  options: { size: number; dark: boolean },
): PageIcon | null {
  const text = typeof properties.icon === "string" ? properties.icon.trim() : "";
  if (!text) return null;
  const [set = "", name = "", color = "gray", ...rest] = text.toLowerCase().split(":");
  const doodle = text.startsWith("doodle:");
  if (!doodle && (set !== "mingcute" || !/^[a-z0-9-]+$/.test(name) || rest.length > 0))
    return { kind: "text", text };
  const glyph = glyphOf(`${set}:${name}`);
  if (glyph === undefined) return null;
  const [list = 0, head = 0] = drawn.doodleSizes;
  const large = doodle && options.size > (list + head) / 2;
  const ink = (Object.hasOwn(ICON_COLORS, color) && ICON_COLORS[color]) || ICON_COLORS.gray!;
  return {
    kind: "drawing",
    glyph: String.fromCharCode(glyph + (large ? 1 : 0)),
    color: options.dark ? ink.dark : ink.light,
  };
}
