// An image's width in the file, as Obsidian writes it: `![[pic.png|300]]` (the embed's alias) and
// `![A cat|300](cat.png)` (the end of the alt text). `300x200` is read for its width; the height
// follows the picture.
const SIZE = /^(\d{1,5})(?:x\d{1,5})?$/;

// The width an image embed's alias holds, or null when the alias is something else.
export function imageWidthOf(alias: string | null | undefined): number | null {
  const match = alias?.trim().match(SIZE);
  const width = match ? Number(match[1]) : 0;
  return width > 0 ? width : null;
}

export function splitImageAlt(alt: string | null | undefined): {
  alt: string;
  width: number | null;
} {
  const text = alt ?? "";
  const pipe = text.lastIndexOf("|");
  const width = pipe === -1 ? null : imageWidthOf(text.slice(pipe + 1));
  return width === null ? { alt: text, width: null } : { alt: text.slice(0, pipe), width };
}

// The alt text with `width` at its end, or without one for null.
export function withImageWidth(alt: string | null | undefined, width: number | null): string {
  const text = splitImageAlt(alt).alt;
  return width === null ? text : `${text}|${Math.round(width)}`;
}
