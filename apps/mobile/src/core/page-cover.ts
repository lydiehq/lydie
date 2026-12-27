// How the phone draws a page's cover.
import type { PageHeadState } from "@lydie/contract/screens";

import fills from "./page-cover-fills.json";

export const COVER_HEIGHT = 160;

export type PageCover =
  | { kind: "fill"; color: string; gradient?: string }
  // `position`: which part of a tall image shows, from 0 (its top) to 100.
  | { kind: "image"; src: string; position: number };

const colors: Record<string, string> = fills.colors;
const gradients: Record<string, { color: string; image: string }> = fills.gradients;

type Said = NonNullable<PageHeadState["cover"]>;

// A cover as the page's screen says it (@lydie/contract/screens), to draw.
export function drawnCover(cover: Said): PageCover {
  if (cover.kind === "image") return { kind: "image", src: cover.image, position: cover.position };
  const { fill } = cover;
  if (fill.startsWith("gradient:")) {
    const { color, image } = gradients[fill.slice("gradient:".length)]!;
    return { kind: "fill", color, gradient: image };
  }
  return { kind: "fill", color: colors[fill] ?? fill };
}

// How far a page is scrolled when its title has gone under the bar, which then shows it.
export const titleGoneAt = (cover: Said | null): number => 48 + (cover ? COVER_HEIGHT : 0);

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
