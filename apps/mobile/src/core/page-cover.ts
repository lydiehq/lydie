// What a page's `cover` says and how the phone draws it. The forms are the web's (`pageCoverOf` and
// `coverFillOf` in @lydie/plugin-api).
import fills from "./page-cover-fills.json";

export const COVER_HEIGHT = 160;

export type PageCover =
  | { kind: "fill"; color: string; gradient?: string }
  // `position`: which part of a tall image shows, from 0 (its top) to 100.
  | { kind: "image"; src: string; position: number };

const colors: Record<string, string> = fills.colors;
const gradients: Record<string, { color: string; image: string }> = fills.gradients;

// Null without a cover, and for an image in a hosted workspace, which is not shown yet.
export function pageCover(properties: Record<string, unknown>, hosted: boolean): PageCover | null {
  const src = typeof properties.cover === "string" ? properties.cover.trim() : "";
  if (!src) return null;
  const name = src.toLowerCase();
  if (Object.hasOwn(colors, name)) return { kind: "fill", color: colors[name]! };
  if (/^#(?:[0-9a-f]{3}|[0-9a-f]{6})$/.test(name)) return { kind: "fill", color: name };
  const gradient = name.startsWith("gradient:") ? name.slice("gradient:".length) : "";
  if (Object.hasOwn(gradients, gradient)) {
    const { color, image } = gradients[gradient]!;
    return { kind: "fill", color, gradient: image };
  }
  if (hosted) return null;
  const raw = Number(properties["cover-position"] ?? 50);
  const position = Number.isFinite(raw) ? Math.max(0, Math.min(100, raw)) : 50;
  return { kind: "image", src, position };
}

// How far a page is scrolled when its title has gone under the bar, which then shows it.
export const titleGoneAt = (properties: Record<string, unknown>, hosted: boolean): number =>
  48 + (pageCover(properties, hosted) ? COVER_HEIGHT : 0);

type Size = { width: number; height: number };

// Where an image goes to fill `box`, cut off at the edges, as CSS's `object-fit: cover`.
export function placeCover(image: Size, box: Size, position: number) {
  const scale = Math.max(box.width / image.width, box.height / image.height);
  const [width, height] = [image.width * scale, image.height * scale];
  return {
    width,
    height,
    left: (box.width - width) / 2,
    top: ((box.height - height) * position) / 100,
  };
}
