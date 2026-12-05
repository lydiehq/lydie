// The colours of the `textColor` and `highlight` marks and how each is written (SPEC.md, "Colours").
// No parser here, so the editor and page renderers can import it (`@lydie/markdown/colors`).

// Notion's named colours, in its menu order.
export const COLORS = [
  "gray",
  "brown",
  "orange",
  "yellow",
  "green",
  "blue",
  "purple",
  "pink",
  "red",
] as const;

export type Color = (typeof COLORS)[number];

export function isColor(value: unknown): value is Color {
  return typeof value === "string" && (COLORS as readonly string[]).includes(value);
}

// Obsidian's highlight colours: the emoji right after the opening `==`.
export const HIGHLIGHT_EMOJI: Partial<Record<Color, string>> = {
  red: "🔴",
  orange: "🟠",
  yellow: "🟡",
  green: "🟢",
  blue: "🔵",
  purple: "🟣",
};

export function emojiColor(text: string): Color | null {
  for (const [color, emoji] of Object.entries(HIGHLIGHT_EMOJI)) {
    if (text.startsWith(emoji)) return color as Color;
  }
  return null;
}

// The exact tags; any other spelling stays raw HTML.
export function textColorOpen(color: Color): string {
  return `<span style="color: ${color}">`;
}
export const TEXT_COLOR_CLOSE = "</span>";
export function highlightTagOpen(color: Color): string {
  return `<mark style="background-color: ${color}">`;
}
export const HIGHLIGHT_TAG_CLOSE = "</mark>";

export const TEXT_COLOR_OPEN_RE = new RegExp(`^<span style="color: (${COLORS.join("|")})">$`);
export const HIGHLIGHT_TAG_OPEN_RE = new RegExp(
  `^<mark style="background-color: (${COLORS.filter((c) => !HIGHLIGHT_EMOJI[c]).join("|")})">$`,
);
