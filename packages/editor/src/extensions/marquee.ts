import type { Node as ProseMirrorNode } from "@tiptap/pm/model";
import { Plugin, PluginKey, Selection } from "@tiptap/pm/state";
import type { EditorView } from "@tiptap/pm/view";

import { BlockSelection } from "./block-selection";
import type { Box, Point } from "./column-layout";

// Notion's area selection: a drag that starts beside the text (the page's margins, or below the
// last block) draws a rectangle, `.lydie-marquee`, and selects the blocks it touches. A drag that
// starts in text still selects text.

const THRESHOLD = 4;
// How near the scroller's top or bottom edge the pointer scrolls it, and how fast at the edge.
const SCROLL_ZONE = 48;
const SCROLL_SPEED = 18;

const LISTS = new Set(["bulletList", "orderedList", "taskList"]);
const ITEMS = new Set(["listItem", "taskItem"]);

type Range = { from: number; to: number };
type Child = { node: ProseMirrorNode; pos: number; box: Box };

const touches = (a: Box, b: Box) =>
  a.left < b.right && a.right > b.left && a.top < b.bottom && a.bottom > b.top;

// The page's gutter: padding on both sides of a top-level block, which is not the block.
const gutterOf = (dom: Element) => Number.parseFloat(getComputedStyle(dom).paddingRight) || 0;

// A block's box without the gutter.
function boxOf(dom: unknown): Box | null {
  if (!(dom instanceof HTMLElement)) return null;
  const box = dom.getBoundingClientRect();
  if (box.height <= 0) return null;
  const gutter = gutterOf(dom);
  return { left: box.left + gutter, right: box.right - gutter, top: box.top, bottom: box.bottom };
}

function childrenOf(view: EditorView, parent: ProseMirrorNode, start: number) {
  const list: Child[] = [];
  parent.forEach((node, offset) => {
    const box = boxOf(view.nodeDOM(start + offset));
    if (box) list.push({ node, pos: start + offset, box });
  });
  return list;
}

// The sibling blocks that `hit`, the blocks of one parent `area` touches, stand for. Blocks of
// one parent only: an area over a single list is its touched items (a touched item's own line
// means the item, otherwise the items nested in it), and over a single row of columns the blocks
// of the one column it touches. A quote, a callout, a toggle or a table is one block.
function rangeOf(view: EditorView, hit: readonly Child[], area: Box): Range | null {
  const first = hit[0];
  const last = hit.at(-1);
  if (!first || !last) return null;
  const whole = { from: first.pos, to: last.pos + last.node.nodeSize };
  if (hit.length > 1) return whole;
  const { node, pos } = first;
  const name = node.type.name;
  if (!LISTS.has(name) && !ITEMS.has(name) && name !== "columnList" && name !== "column") {
    return whole;
  }
  const inner = childrenOf(view, node, pos + 1).filter((child) => touches(child.box, area));
  if (ITEMS.has(name) && inner[0]?.pos === pos + 1) return whole;
  if (name === "columnList" && inner.length !== 1) return whole;
  return rangeOf(view, inner, area) ?? (name === "column" ? null : whole);
}

// The sibling blocks `area` (in the viewport) touches.
export function blocksInArea(view: EditorView, area: Box): Range | null {
  const top = childrenOf(view, view.state.doc, 0).filter((child) => touches(child.box, area));
  return rangeOf(view, top, area);
}

// Whether a press at `point` is beside the text: left or right of the block on its row, or below
// the last block. `target` is the page itself or a top-level block, pressed in its gutter.
function besideText(view: EditorView, target: Node, point: Point) {
  if (target !== view.dom) {
    const box = boxOf(target);
    return box !== null && (point.x < box.left || point.x > box.right);
  }
  const { doc } = view.state;
  if (doc.childCount === 0) return false;
  const bottom = boxOf(view.dom.lastElementChild)?.bottom;
  if (bottom !== undefined && point.y > bottom) return true;
  const hit = view.posAtCoords({ left: point.x, top: point.y });
  if (!hit) return false;
  // The blocks around the position: the press may be in the gap between two.
  const index = Math.min(doc.resolve(hit.pos).index(0), doc.childCount - 1);
  let nearest: Box | null = null;
  let distance = Number.POSITIVE_INFINITY;
  for (let i = Math.max(index - 1, 0); i <= Math.min(index + 1, doc.childCount - 1); i++) {
    const box = boxOf(view.nodeDOM(doc.resolve(0).posAtIndex(i)));
    if (!box) continue;
    const d = Math.max(box.top - point.y, point.y - box.bottom, 0);
    if (d < distance) [nearest, distance] = [box, d];
  }
  const box = nearest as Box | null;
  return box !== null && (point.x < box.left || point.x > box.right);
}

function scrollerOf(element: HTMLElement): HTMLElement | null {
  for (let node = element.parentElement; node; node = node.parentElement) {
    const { overflowY } = getComputedStyle(node);
    if ((overflowY === "auto" || overflowY === "scroll") && node.scrollHeight > node.clientHeight) {
      return node;
    }
  }
  return null;
}

class Marquee {
  private element: HTMLElement | null = null;
  private frame = 0;
  private last: Point;
  private active = false;
  private dirty = false;
  private readonly before: Selection;
  private readonly scroller: HTMLElement | null;
  // Where the press was, in the scrolled content: the corner stays on the page while it scrolls.
  private readonly origin: Point;
  // The top-level blocks' boxes in the scrolled content, read once: selecting moves no block,
  // and a long page would otherwise be measured on every frame. With the gutter still in them
  // until a block is on the area's rows (`trimmed`): its style is read only then.
  private page: { doc: ProseMirrorNode; children: (Child & { trimmed?: true })[] } | null = null;

  constructor(
    private readonly view: EditorView,
    start: Point,
    private readonly done: () => void,
  ) {
    this.before = view.state.selection;
    this.scroller = scrollerOf(view.dom);
    this.last = start;
    const scroll = this.scroll();
    this.origin = { x: start.x + scroll.x, y: start.y + scroll.y };
    document.addEventListener("mousemove", this.move);
    document.addEventListener("mouseup", this.up);
    document.addEventListener("scroll", this.changed, true);
    window.addEventListener("blur", this.done);
  }

  destroy() {
    cancelAnimationFrame(this.frame);
    this.element?.remove();
    document.removeEventListener("mousemove", this.move);
    document.removeEventListener("mouseup", this.up);
    document.removeEventListener("scroll", this.changed, true);
    window.removeEventListener("blur", this.done);
  }

  private scroll() {
    return this.scroller
      ? { x: this.scroller.scrollLeft, y: this.scroller.scrollTop }
      : { x: window.scrollX, y: window.scrollY };
  }

  private readonly changed = () => {
    this.dirty = true;
  };

  private readonly move = (event: MouseEvent) => {
    this.last = { x: event.clientX, y: event.clientY };
    if (!this.active) {
      const scroll = this.scroll();
      const dx = this.last.x + scroll.x - this.origin.x;
      const dy = this.last.y + scroll.y - this.origin.y;
      if (Math.hypot(dx, dy) < THRESHOLD) return;
      this.active = true;
      this.view.focus();
      this.frame = requestAnimationFrame(this.step);
    }
    event.preventDefault();
    this.dirty = true;
  };

  private readonly up = (event: MouseEvent) => {
    const { view } = this;
    if (view.isDestroyed) return this.done();
    if (this.active) {
      this.update();
    } else {
      // A click: the caret goes where the browser would have put it.
      const hit = view.posAtCoords({ left: event.clientX, top: event.clientY });
      if (hit) {
        const caret = Selection.near(view.state.doc.resolve(hit.pos));
        view.dispatch(view.state.tr.setSelection(caret));
      }
      view.focus();
    }
    this.done();
  };

  // Once per frame: scrolls while the pointer is near the scroller's top or bottom edge, and
  // follows the pointer.
  private readonly step = () => {
    this.frame = requestAnimationFrame(this.step);
    if (this.view.isDestroyed) return;
    const edges = this.scroller?.getBoundingClientRect() ?? { top: 0, bottom: window.innerHeight };
    const over = Math.min(Math.max(this.last.y - (edges.bottom - SCROLL_ZONE), 0), SCROLL_ZONE);
    const under = Math.min(Math.max(edges.top + SCROLL_ZONE - this.last.y, 0), SCROLL_ZONE);
    if (over !== under) {
      (this.scroller ?? window).scrollBy(0, ((over - under) / SCROLL_ZONE) * SCROLL_SPEED);
    }
    if (this.dirty) this.update();
  };

  private update() {
    this.dirty = false;
    const { view } = this;
    const scroll = this.scroll();
    const start = { x: this.origin.x - scroll.x, y: this.origin.y - scroll.y };
    const area = {
      left: Math.min(start.x, this.last.x),
      right: Math.max(start.x, this.last.x),
      top: Math.min(start.y, this.last.y),
      bottom: Math.max(start.y, this.last.y),
    };
    this.draw(area);
    const range = rangeOf(view, this.touched(area, scroll), area);
    let next: Selection | null = null;
    if (range) {
      next = BlockSelection.create(view.state.doc, range.from, range.to, this.last.y < start.y);
    } else if (this.before.$from.doc === view.state.doc) {
      next = this.before;
    }
    if (next && !next.eq(view.state.selection)) {
      view.dispatch(view.state.tr.setSelection(next));
    }
  }

  // The top-level blocks `area` touches: they lie one under the other, so the first is found by
  // bisection.
  private touched(area: Box, scroll: Point) {
    const { view } = this;
    const { doc } = view.state;
    if (this.page?.doc !== doc) {
      const children: Child[] = [];
      doc.forEach((node, pos) => {
        const dom = view.nodeDOM(pos);
        if (!(dom instanceof HTMLElement)) return;
        const box = dom.getBoundingClientRect();
        if (box.height <= 0) return;
        children.push({
          node,
          pos,
          box: {
            left: box.left + scroll.x,
            right: box.right + scroll.x,
            top: box.top + scroll.y,
            bottom: box.bottom + scroll.y,
          },
        });
      });
      this.page = { doc, children };
    }
    const { children } = this.page;
    const inPage = {
      left: area.left + scroll.x,
      right: area.right + scroll.x,
      top: area.top + scroll.y,
      bottom: area.bottom + scroll.y,
    };
    let low = 0;
    let high = children.length;
    while (low < high) {
      const middle = (low + high) >> 1;
      if (children[middle]!.box.bottom <= inPage.top) low = middle + 1;
      else high = middle;
    }
    const hit: Child[] = [];
    for (let i = low; i < children.length && children[i]!.box.top < inPage.bottom; i++) {
      const child = children[i]!;
      if (!child.trimmed) {
        const dom = view.nodeDOM(child.pos);
        const gutter = dom instanceof Element ? gutterOf(dom) : 0;
        child.box.left += gutter;
        child.box.right -= gutter;
        child.trimmed = true;
      }
      if (touches(child.box, inPage)) hit.push(child);
    }
    return hit;
  }

  private draw(area: Box) {
    const parent = (this.view.dom.offsetParent as HTMLElement | null) ?? document.body;
    if (!this.element) {
      this.element = document.createElement("div");
      this.element.className = "lydie-marquee";
      parent.append(this.element);
    }
    const box = parent.getBoundingClientRect();
    Object.assign(this.element.style, {
      left: `${area.left - box.left + parent.scrollLeft}px`,
      top: `${area.top - box.top + parent.scrollTop}px`,
      width: `${area.right - area.left}px`,
      height: `${area.bottom - area.top}px`,
    });
  }
}

export function marquee() {
  let current: Marquee | null = null;
  const stop = () => {
    current?.destroy();
    current = null;
  };
  return new Plugin({
    key: new PluginKey("marquee"),
    view: () => ({ destroy: stop }),
    props: {
      handleDOMEvents: {
        mousedown: (view, event) => {
          if (event.button !== 0 || event.shiftKey || event.metaKey || event.ctrlKey) return false;
          // On the page itself or a top-level block's gutter, not in a block's content.
          const target = event.target as Node | null;
          if (!target || (target !== view.dom && target.parentNode !== view.dom)) return false;
          const point = { x: event.clientX, y: event.clientY };
          if (!besideText(view, target, point)) return false;
          // No text selection by the browser while the area is drawn.
          event.preventDefault();
          stop();
          current = new Marquee(view, point, stop);
          return true;
        },
      },
    },
  });
}
