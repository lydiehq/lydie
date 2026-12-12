// The grip on an image's right edge: dragging it sets the image's width, a double click gives the
// image its own size back. Native listeners, because ProseMirror's own (selecting and dragging the
// block) sit between the image and React's.
export const MIN_IMAGE_WIDTH = 48;

export function draggedWidth(start: number, dx: number, max: number): number {
  return Math.round(
    Math.min(Math.max(start + dx, MIN_IMAGE_WIDTH), Math.max(max, MIN_IMAGE_WIDTH)),
  );
}

// The width the frame's parent leaves for it.
function roomFor(frame: HTMLElement): number {
  const parent = frame.parentElement;
  if (!parent) return Number.POSITIVE_INFINITY;
  const style = getComputedStyle(parent);
  return (
    parent.clientWidth -
    (Number.parseFloat(style.paddingLeft) || 0) -
    (Number.parseFloat(style.paddingRight) || 0)
  );
}

// `frame` wraps the image; the grip goes inside it. `commit(null)` removes the width.
export function imageResizeGrip(
  frame: HTMLElement,
  image: () => HTMLElement | null,
  commit: (width: number | null) => void,
): HTMLElement {
  const grip = document.createElement("span");
  grip.dataset.imageResize = "";
  grip.setAttribute("role", "separator");
  grip.setAttribute("aria-orientation", "vertical");
  grip.setAttribute("aria-label", "Resize image");
  grip.contentEditable = "false";

  const swallow = (event: Event) => {
    event.preventDefault();
    event.stopPropagation();
  };
  grip.addEventListener("mousedown", swallow);
  grip.addEventListener("dragstart", swallow);
  grip.addEventListener("click", swallow);
  grip.addEventListener("dblclick", (event) => {
    swallow(event);
    commit(null);
  });

  grip.addEventListener("pointerdown", (down) => {
    const img = image();
    if (!img || down.button !== 0) return;
    swallow(down);
    const start = img.getBoundingClientRect().width;
    const before = img.style.width;
    const max = roomFor(frame);
    let width: number | null = null;
    grip.setPointerCapture(down.pointerId);
    frame.dataset.resizing = "";

    const move = (event: PointerEvent) => {
      width = draggedWidth(start, event.clientX - down.clientX, max);
      img.style.width = `${width}px`;
      grip.dataset.width = String(width);
    };
    const end = (keep: boolean) => {
      grip.removeEventListener("pointermove", move);
      grip.removeEventListener("pointerup", up);
      grip.removeEventListener("pointercancel", cancel);
      document.removeEventListener("keydown", key, true);
      delete frame.dataset.resizing;
      delete grip.dataset.width;
      if (keep && width !== null) commit(width);
      else img.style.width = before;
    };
    const up = () => end(true);
    const cancel = () => end(false);
    const key = (event: KeyboardEvent) => {
      if (event.key !== "Escape") return;
      swallow(event);
      end(false);
    };
    grip.addEventListener("pointermove", move);
    grip.addEventListener("pointerup", up);
    grip.addEventListener("pointercancel", cancel);
    document.addEventListener("keydown", key, true);
  });

  frame.append(grip);
  return grip;
}
