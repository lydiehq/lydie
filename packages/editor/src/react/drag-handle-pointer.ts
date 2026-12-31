import type { Node as ProseMirrorNode } from "@tiptap/pm/model";
import { Plugin, PluginKey } from "@tiptap/pm/state";
import type { EditorView } from "@tiptap/pm/view";

import type { Point } from "../extensions/column-layout";
import { boxAt } from "../extensions/drop-target";

// Given to TipTap's DragHandle, so the pointer plugin can find it.
export const dragHandleKey = new PluginKey("lydieDragHandle");
export const dragHandlePointerKey = new PluginKey("dragHandlePointer");

type Child = { node: ProseMirrorNode; pos: number; box: DOMRect };

const onRow = (box: DOMRect, y: number) => y >= box.top && y < box.bottom;

// The child of `parent` (content starting at `start`) on the pointer's row; in a row of columns,
// the column nearest the pointer.
function childOnRow(
  view: EditorView,
  parent: ProseMirrorNode,
  start: number,
  point: Point,
): Child | null {
  const columns = parent.type.name === "columnList";
  let best: Child | null = null;
  let distance = Number.POSITIVE_INFINITY;
  for (let i = 0, pos = start; i < parent.childCount; pos += parent.child(i).nodeSize, i++) {
    const box = boxAt(view, pos);
    if (!box) continue;
    if (columns) {
      const d = Math.max(box.left - point.x, point.x - box.right, 0);
      if (d < distance) [best, distance] = [{ node: parent.child(i), pos, box }, d];
    } else if (onRow(box, point.y)) {
      return { node: parent.child(i), pos, box };
    } else if (box.top > point.y) {
      break;
    }
  }
  return best;
}

// Where TipTap should look for the block on the pointer's row. Its hit test resolves the pointer
// to a document position and offers the blocks around it, so a pointer left of an indented block
// (in a toggle's, quote's or list's indent, or the margin) resolves between blocks and finds only
// the container, and one over the lower half of an embed, image or divider resolves after it and
// finds nothing. Null when the pointer already lands in a line of text.
export function aimAtRow(view: EditorView, x: number, y: number): Point | null {
  const first = view.dom.firstElementChild?.getBoundingClientRect();
  if (!first) return null;
  // TipTap's own clamp: the pointer counts as over the text column.
  const point = { x: Math.min(Math.max(x, first.left + 5), first.right - 5), y };
  const hit = view.posAtCoords({ left: point.x, top: y });
  if (!hit) return null;
  const $pos = view.state.doc.resolve(hit.pos);
  if ($pos.parent.isTextblock) return null;
  let parent = $pos.parent;
  let start = $pos.start();
  let found: Child | null = null;
  // Usually a block beside the position: spares reading every block's box down the page.
  let beside: Child | null = null;
  if (parent.type.name !== "columnList") {
    const { nodeAfter: after, nodeBefore: before } = $pos;
    for (const [node, pos] of [
      [after, hit.pos],
      [before, hit.pos - (before?.nodeSize ?? 0)],
    ] as const) {
      const box = node && boxAt(view, pos);
      if (node && box && onRow(box, y)) beside ??= { node, pos, box };
    }
  }
  for (;;) {
    const child = beside ?? childOnRow(view, parent, start, point);
    beside = null;
    if (!child) break;
    found = child;
    if (child.node.isTextblock || child.node.isLeaf) break;
    parent = child.node;
    start = child.pos + 1;
  }
  if (!found) return null;
  const { box, node } = found;
  return {
    x: Math.min(Math.max(point.x, box.left + 1), box.right - 1),
    // A leaf's position is before it only over its upper half.
    y: node.isLeaf ? box.top + box.height / 4 : y,
  };
}

type Options = {
  // TipTap's handle element and the block it is on.
  handle: () => HTMLElement | null;
  block: () => Element | null;
};

// Feeds TipTap's drag handle the pointer it should see. Registered ahead of it: returning true
// from a DOM event handler keeps later plugins (TipTap's) from seeing the raw event.
export function dragHandlePointer({ handle, block }: Options) {
  let last: Point | null = null;
  let frame = 0;
  const forward = (view: EditorView, point: Point) => {
    const tiptap = dragHandleKey.get(view.state);
    const move = tiptap?.props.handleDOMEvents?.mousemove;
    if (!tiptap || !move) return false;
    // TipTap's handler reads only the coordinates.
    move.call(tiptap, view, { clientX: point.x, clientY: point.y } as MouseEvent);
    return true;
  };
  const visible = () => {
    const element = handle();
    return element !== null && element.style.visibility !== "hidden";
  };
  return new Plugin({
    key: dragHandlePointerKey,
    view: () => ({
      // TipTap moves the handle to the top-level block around it on any change it did not type
      // (a collaborator's, a reload): put it back on the block under the pointer.
      update: (view, previous) => {
        if (!last || view.state.doc.eq(previous.doc) || !visible() || frame) return;
        frame = requestAnimationFrame(() => {
          frame = 0;
          if (last && !view.isDestroyed && visible()) {
            forward(view, aimAtRow(view, last.x, last.y) ?? last);
          }
        });
      },
      destroy: () => cancelAnimationFrame(frame),
    }),
    props: {
      handleDOMEvents: {
        mousemove: (view, event) => {
          if (event.buttons) return false;
          const { clientX: x, clientY: y } = event;
          last = { x, y };
          // On the way from a block to its handle the pointer crosses the indent or margin left
          // of it, or (a divider's handle is taller than the line) the row below: the handle stays.
          const element = handle();
          const dom = block();
          if (element && dom && visible()) {
            const grip = element.getBoundingClientRect();
            const box = dom.getBoundingClientRect();
            if (x >= grip.left && x < box.right && y >= grip.top && y < grip.bottom) return true;
          }
          const aimed = aimAtRow(view, x, y);
          return aimed ? forward(view, aimed) : false;
        },
        // TipTap hides the handle on any key, so Option or Alt held for the `+`'s "add above" would
        // take it away. True keeps the key from TipTap, and from ProseMirror, which has no use for a
        // bare modifier.
        keydown: (_view, event) => event.key === "Alt" && visible(),
        // A table row's grip lies outside the editor, between a cell and the table's own handle: on
        // it the handle stays, and it goes when the pointer leaves the grip for neither of them.
        mouseleave: (view, event) => {
          const to = event.relatedTarget;
          const control =
            to instanceof Element ? to.closest<HTMLElement>("[data-table-control]") : null;
          if (!control || !visible()) {
            last = null;
            return false;
          }
          const leave = ({ relatedTarget }: MouseEvent) => {
            const on = relatedTarget instanceof Node ? relatedTarget : null;
            if (view.isDestroyed || view.dom.contains(on) || handle()?.contains(on)) return;
            last = null;
            view.dispatch(view.state.tr.setMeta("hideDragHandle", true));
          };
          control.addEventListener("mouseleave", leave, { once: true });
          return true;
        },
      },
    },
  });
}
