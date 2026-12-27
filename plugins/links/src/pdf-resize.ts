// The grip on an embedded PDF's bottom edge: dragging it sets the viewer's height, kept in the
// embed as Obsidian writes it (`![[spec.pdf#height=400]]`); a double click gives the viewer its
// own height back.
import { heightFromFragment } from "@lydie/plugin-api/ui";

import { resizeGrip } from "./resize-grip.ts";

// The viewer's own smallest box, and about three letter pages at the text column's width.
export const MIN_PDF_HEIGHT = 160;
export const MAX_PDF_HEIGHT = 2400;

function clampHeight(height: number): number {
  return Math.round(Math.min(Math.max(height, MIN_PDF_HEIGHT), MAX_PDF_HEIGHT));
}

export function draggedHeight(start: number, dy: number): number {
  return clampHeight(start + dy);
}

// The height an embed's fragment asks for, within what the grip can set; null: the viewer's own.
export function pdfHeight(fragment: string | null): number | null {
  const height = heightFromFragment(fragment);
  return height === null ? null : clampHeight(height);
}

// `frame` wraps the viewer; the grip goes inside it. `commit(null)` removes the height. Returns
// what removes it.
export function pdfResizeGrip(
  frame: HTMLElement,
  commit: (height: number | null) => void,
): () => void {
  const grip = resizeGrip(frame, {
    axis: "y",
    label: "Resize PDF",
    data: { pdfResize: "" },
    commit,
    start: () => {
      const box = frame.querySelector<HTMLElement>("[data-pdf-scroller]");
      if (!box) return null;
      const start = box.getBoundingClientRect().height;
      const before = { height: box.style.height, maxHeight: box.style.maxHeight };
      return {
        size: (dy) => draggedHeight(start, dy),
        show: (height) => {
          box.style.height = `${height}px`;
          box.style.maxHeight = "none";
        },
        restore: () => {
          box.style.height = before.height;
          box.style.maxHeight = before.maxHeight;
        },
      };
    },
  });
  return () => grip.remove();
}
