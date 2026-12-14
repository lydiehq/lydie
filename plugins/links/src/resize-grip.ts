// A grip on an embed's edge that sets one of its sizes by dragging: an image's width, a PDF's
// height. Escape cancels a drag, a double click commits null (the size the embed has by itself).
// Native listeners, because ProseMirror's own (selecting and dragging the block) sit between the
// grip and React's.

// What a drag that has just started works on, or null when there is nothing to resize yet.
export type GripDrag = {
  // The size for a pointer moved `delta` pixels along the grip's axis since the press.
  size(delta: number): number;
  // Shows a size while the pointer moves; `restore` puts back what was there before.
  show(size: number): void;
  restore(): void;
};

export type GripOptions = {
  // "x": the grip is dragged sideways (a vertical separator), "y": up and down.
  axis: "x" | "y";
  label: string;
  // Data attributes that place and style the grip.
  data: Record<string, string>;
  start(): GripDrag | null;
  commit(size: number | null): void;
};

// Puts a grip into `frame` (which the drag marks `data-resizing`) and returns it.
export function resizeGrip(frame: HTMLElement, options: GripOptions): HTMLElement {
  const { axis, commit } = options;
  const grip = document.createElement("span");
  Object.assign(grip.dataset, options.data);
  grip.setAttribute("role", "separator");
  grip.setAttribute("aria-orientation", axis === "x" ? "vertical" : "horizontal");
  grip.setAttribute("aria-label", options.label);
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
    if (down.button !== 0) return;
    const drag = options.start();
    if (!drag) return;
    swallow(down);
    const from = axis === "x" ? down.clientX : down.clientY;
    let size: number | null = null;
    grip.setPointerCapture(down.pointerId);
    frame.dataset.resizing = "";

    const move = (event: PointerEvent) => {
      size = drag.size((axis === "x" ? event.clientX : event.clientY) - from);
      drag.show(size);
      grip.dataset.size = String(size);
    };
    let done = false;
    const end = (keep: boolean) => {
      if (done) return;
      done = true;
      grip.removeEventListener("pointermove", move);
      grip.removeEventListener("pointerup", up);
      grip.removeEventListener("pointercancel", cancel);
      document.removeEventListener("keydown", key, true);
      // Fired at the document when the grip is removed mid-drag (the editor redrew the embed).
      document.removeEventListener("lostpointercapture", lost, true);
      delete frame.dataset.resizing;
      delete grip.dataset.size;
      if (keep && size !== null) commit(size);
      else drag.restore();
    };
    const up = () => end(true);
    const cancel = () => end(false);
    const key = (event: KeyboardEvent) => {
      if (!grip.isConnected) return end(false);
      if (event.key !== "Escape") return;
      swallow(event);
      end(false);
    };
    const lost = (event: PointerEvent) => {
      if (event.pointerId === down.pointerId) end(false);
    };
    grip.addEventListener("pointermove", move);
    grip.addEventListener("pointerup", up);
    grip.addEventListener("pointercancel", cancel);
    document.addEventListener("keydown", key, true);
    document.addEventListener("lostpointercapture", lost, true);
  });

  frame.append(grip);
  return grip;
}
