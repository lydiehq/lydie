// The grips on an image's left and right edges: dragging one sets the image's width, a double
// click gives the image its own size back.
import { resizeGrip } from "./resize-grip.ts";

export const MIN_IMAGE_WIDTH = 48;

export type ImageEdge = "left" | "right";

// The edge under the pointer moves `dx`. A centred image's other edge moves as far the other way;
// a left or right one stays where its alignment holds it.
export function draggedWidth(
  start: number,
  dx: number,
  max: number,
  edge: ImageEdge,
  centred: boolean,
): number {
  const grown = start + (centred ? 2 : 1) * (edge === "left" ? -dx : dx);
  return Math.round(Math.min(Math.max(grown, MIN_IMAGE_WIDTH), Math.max(max, MIN_IMAGE_WIDTH)));
}

// The width the frame's parent leaves for it.
export function roomFor(frame: HTMLElement): number {
  const parent = frame.parentElement;
  if (!parent) return Number.POSITIVE_INFINITY;
  const style = getComputedStyle(parent);
  return (
    parent.clientWidth -
    (Number.parseFloat(style.paddingLeft) || 0) -
    (Number.parseFloat(style.paddingRight) || 0)
  );
}

// `frame` wraps the image; the grips go inside it. `commit(null)` removes the width. Returns what
// removes them.
export function imageResizeGrips(
  frame: HTMLElement,
  image: () => HTMLElement | null,
  commit: (width: number | null) => void,
): { contains(target: Node | null): boolean; remove(): void } {
  const grips = (["left", "right"] as const).map((edge) =>
    resizeGrip(frame, {
      axis: "x",
      label: `Resize image from the ${edge}`,
      data: { imageResize: edge },
      commit,
      start: () => {
        const img = image();
        if (!img) return null;
        const start = img.getBoundingClientRect().width;
        const before = img.style.width;
        const centred = frame.dataset.align === "center";
        const max = roomFor(frame);
        return {
          size: (dx) => draggedWidth(start, dx, max, edge, centred),
          show: (width) => {
            img.style.width = `${width}px`;
          },
          restore: () => {
            img.style.width = before;
          },
        };
      },
    }),
  );
  return {
    contains: (target) => grips.some((grip) => grip.contains(target)),
    remove: () => grips.forEach((grip) => grip.remove()),
  };
}
