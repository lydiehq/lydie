// An image's width and alignment in the file, as Obsidian writes them: the `|…` parts of an
// embed's alias (`![[pic.png|right|300]]`) and the end of a Markdown image's alt text
// (`![A cat|right|300](cat.png)`). Obsidian reads the width; the alignment word is the one
// Obsidian's widely shared CSS snippets read, and Obsidian alone ignores it. `300x200` is read
// for its width; the height follows the picture.
const SIZE = /^(\d{1,5})(?:x\d{1,5})?$/;

export const IMAGE_ALIGNS = ["left", "center", "right"] as const;
export type ImageAlign = (typeof IMAGE_ALIGNS)[number];

// `align` null: as the file leaves it, which is on the left (as Obsidian shows it).
export type ImageOptions = { alt: string; align: ImageAlign | null; width: number | null };

// The width an image embed's alias holds, or null when it holds none.
export function imageWidthOf(alias: string | null | undefined): number | null {
  return readImageAlias(alias).width;
}

function sizeOf(part: string): number | null {
  const match = part.trim().match(SIZE);
  const width = match ? Number(match[1]) : 0;
  return width > 0 ? width : null;
}

function alignOf(part: string): ImageAlign | null {
  const word = part.trim().toLowerCase();
  return (IMAGE_ALIGNS as readonly string[]).includes(word) ? (word as ImageAlign) : null;
}

// `keep`: how many leading parts are text whatever they say. An alias may be only a size or an
// alignment; an alt text's first part is always its text.
function read(text: string, keep: number): ImageOptions {
  const parts = text.split("|");
  let width: number | null = null;
  let align: ImageAlign | null = null;
  if (parts.length > keep) {
    width = sizeOf(parts.at(-1)!);
    if (width !== null) parts.pop();
  }
  if (parts.length > keep) {
    align = alignOf(parts.at(-1)!);
    if (align !== null) parts.pop();
  }
  return { alt: parts.join("|"), align, width };
}

export function readImageAlias(alias: string | null | undefined): ImageOptions {
  return read(alias ?? "", 0);
}

// The alias that says `options`, or null for none (`![[pic.png]]`).
export function writeImageAlias(options: ImageOptions): string | null {
  const parts = [
    options.alt,
    options.align ?? "",
    options.width === null ? "" : String(Math.round(options.width)),
  ].filter(Boolean);
  return parts.length ? parts.join("|") : null;
}

export function splitImageAlt(alt: string | null | undefined): ImageOptions {
  return read(alt ?? "", 1);
}

export function joinImageAlt(options: ImageOptions): string {
  return (
    options.alt +
    (options.align ? `|${options.align}` : "") +
    (options.width === null ? "" : `|${Math.round(options.width)}`)
  );
}

// The alt text with `width` at its end, or without one for null.
export function withImageWidth(alt: string | null | undefined, width: number | null): string {
  return joinImageAlt({ ...splitImageAlt(alt), width });
}
