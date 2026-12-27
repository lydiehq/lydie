import { MAX_TABLE_COLUMN_WIDTH, tableColumnWidths } from "@lydie/markdown/table-widths";
import { Extension } from "@tiptap/core";
import { TableView, updateColumns } from "@tiptap/extension-table";
import type { Node as ProseMirrorNode } from "@tiptap/pm/model";
import { Plugin, PluginKey } from "@tiptap/pm/state";
import { TableMap } from "@tiptap/pm/tables";
import type { EditorView } from "@tiptap/pm/view";

import { setTableColumnWidths } from "./table-tools";

// Dragging a table's column border to set the column's width, as in Notion: the column under
// the bar grows or shrinks and the others keep theirs, so the table grows or shrinks with it (a
// table wider than the text column scrolls). The first drag fixes every column at the width it
// has on screen. While the pointer moves only the drawing changes; the widths are written once,
// on release, so a resize is one undo step and one sync. A double click on a border gives the
// whole table back its automatic widths: with only some columns sized, the browser spreads the
// rest over all of them, so clearing one column would move the others. Widths live in the
// cells' `colwidth` and in the file as `:::table{widths}`.

export const MIN_TABLE_COLUMN_WIDTH = 48;

const clampWidth = (width: number, min: number) =>
  Math.min(MAX_TABLE_COLUMN_WIDTH, Math.max(min, Math.round(width)));

// The widths after moving the border right of column `index` by `dx` pixels.
export function resizeTableColumn(
  widths: readonly number[],
  index: number,
  dx: number,
  min = MIN_TABLE_COLUMN_WIDTH,
): number[] {
  return widths.map((width, i) => clampWidth(i === index ? width + dx : width, min));
}

// TipTap's view (a scrolling wrapper and a <colgroup> drawn from the widths), plus
// `data-column-widths` on a table whose every column has one, which editor-content.css lays out
// fixed. With some columns automatic it keeps the browser's layout, which gives those the rest.
const tableViews = new WeakMap<HTMLTableElement, LydieTableView>();

export class LydieTableView extends TableView {
  constructor(...args: ConstructorParameters<typeof TableView>) {
    super(...args);
    tableViews.set(this.table, this);
    this.markWidths();
  }

  override update(node: ProseMirrorNode) {
    if (!super.update(node)) return false;
    this.markWidths();
    return true;
  }

  // Draws the document's widths again, after a drag drew others.
  redraw() {
    updateColumns(this.node, this.colgroup, this.table, this.cellMinWidth);
    this.markWidths();
  }

  private markWidths() {
    const widths = tableColumnWidths(this.node);
    // TipTap's updateColumns leaves the width of a column that no longer has one.
    [...this.colgroup.children].forEach((col, i) => {
      if (col instanceof HTMLElement && !widths[i]) col.style.removeProperty("width");
    });
    this.table.toggleAttribute(
      "data-column-widths",
      widths.every((width) => width !== null),
    );
  }
}

// How far from a border the pointer may be for the bar to show.
const REACH = 5;

type Border = { table: HTMLTableElement; index: number };
type Located = {
  pos: number;
  node: ProseMirrorNode;
  map: TableMap;
  column: { left: number; right: number };
};

// The table around a cell element, and the columns the cell spans.
function locateCell(view: EditorView, cell: Element): Located | null {
  if (!view.dom.contains(cell)) return null;
  let inside: number;
  try {
    inside = view.posAtDOM(cell, 0);
  } catch {
    return null;
  }
  const $pos = view.state.doc.resolve(inside);
  for (let depth = $pos.depth - 2; depth > 0; depth--) {
    const node = $pos.node(depth);
    if (node.type.name !== "table") continue;
    const pos = $pos.before(depth);
    const map = TableMap.get(node);
    const { left, right } = map.findCell($pos.before(depth + 2) - pos - 1);
    return { pos, node, map, column: { left, right } };
  }
  return null;
}

function locateTable(view: EditorView, table: HTMLTableElement): Located | null {
  const cell = table.querySelector("td, th");
  return cell ? locateCell(view, cell) : null;
}

// The cell elements of the table's first row, one per column (a spanning cell repeats).
function firstRowCells(view: EditorView, { pos, map }: Located): (HTMLElement | null)[] {
  return Array.from({ length: map.width }, (_, column) => {
    const dom = view.nodeDOM(pos + 1 + map.map[column]!);
    return dom instanceof HTMLElement ? dom : null;
  });
}

// Draws `widths` without touching the document.
function drawWidths(table: HTMLTableElement, widths: readonly number[]) {
  const cols = table.querySelector(":scope > colgroup")?.children ?? [];
  widths.forEach((width, i) => {
    const col = cols[i];
    if (!(col instanceof HTMLElement)) return;
    col.style.removeProperty("min-width");
    col.style.width = `${String(width)}px`;
  });
  table.style.width = `${String(widths.reduce((sum, width) => sum + width, 0))}px`;
  table.style.minWidth = "";
  table.toggleAttribute("data-column-widths", true);
}

class TableResizeView {
  private readonly handle: HTMLElement;
  private readonly root: HTMLElement;
  private hover: Border | null = null;
  // While a pointer drags the bar: drops the drag without writing it.
  private drag: { cancel: () => void } | null = null;

  constructor(private readonly view: EditorView) {
    this.root = view.dom.parentElement ?? view.dom;
    this.handle = document.createElement("div");
    this.handle.className = "lydie-table-resize";
    // The table controls keep their hover while the pointer is on it.
    this.handle.dataset.tableControl = "resize";
    // Pointer only, as in Notion; the widths are in the file for anyone who needs them exact.
    this.handle.setAttribute("aria-hidden", "true");
    this.handle.hidden = true;
    this.handle.addEventListener("pointerdown", this.onPointerDown);
    this.handle.addEventListener("dblclick", this.onDoubleClick);
    this.root.addEventListener("pointermove", this.onPointerMove);
    this.root.addEventListener("pointerleave", this.onPointerLeave);
  }

  destroy() {
    this.root.removeEventListener("pointermove", this.onPointerMove);
    this.root.removeEventListener("pointerleave", this.onPointerLeave);
    this.drag?.cancel();
    this.handle.remove();
  }

  update() {
    if (this.drag) {
      if (!this.view.editable) this.drag.cancel();
      return;
    }
    if (!this.view.editable || !this.hover?.table.isConnected) return this.hide();
    this.place(this.hover);
  }

  private hide() {
    if (this.drag) return;
    this.hover = null;
    this.handle.hidden = true;
  }

  private readonly onPointerLeave = () => this.hide();

  private readonly onPointerMove = (event: PointerEvent) => {
    if (this.drag || event.buttons !== 0) return;
    if (!this.view.editable || this.view.dragging) return this.hide();
    if (event.target === this.handle) return;
    const border = this.find(event);
    if (!border) return this.hide();
    this.hover = border;
    this.place(border);
  };

  // The border under the pointer: the right edge of the column it is near.
  private find(event: PointerEvent): Border | null {
    const target = event.target instanceof Element ? event.target : null;
    const cell = target?.closest("td, th");
    const table = cell?.closest("table");
    if (!cell || !table) return null;
    const located = locateCell(this.view, cell);
    if (!located) return null;
    const rect = located.column;
    const box = cell.getBoundingClientRect();
    if (Math.abs(event.clientX - box.right) <= REACH) return { table, index: rect.right - 1 };
    if (rect.left > 0 && Math.abs(event.clientX - box.left) <= REACH) {
      return { table, index: rect.left - 1 };
    }
    return null;
  }

  private place({ table, index }: Border) {
    const located = locateTable(this.view, table);
    const cell = located ? firstRowCells(this.view, located)[index] : null;
    if (!cell) return this.hide();
    const parent = this.handle.offsetParent ?? this.root;
    if (!this.handle.isConnected) this.root.append(this.handle);
    const x = cell.getBoundingClientRect().right;
    const box = table.getBoundingClientRect();
    // A table wider than the text column scrolls in its wrapper: no bar on a border out of view.
    const scroller = table.parentElement?.getBoundingClientRect() ?? box;
    if (x < scroller.left - 1 || x > scroller.right + 1) return this.hide();
    const origin = parent.getBoundingClientRect();
    const scrollTop = parent instanceof HTMLElement ? parent.scrollTop : 0;
    const scrollLeft = parent instanceof HTMLElement ? parent.scrollLeft : 0;
    Object.assign(this.handle.style, {
      left: `${String(x - origin.left + scrollLeft)}px`,
      top: `${String(box.top - origin.top + scrollTop)}px`,
      height: `${String(box.height)}px`,
    });
    this.handle.hidden = false;
  }

  private readonly onPointerDown = (event: PointerEvent) => {
    const hover = this.hover;
    if (!hover || event.button !== 0 || !this.view.editable) return;
    const located = locateTable(this.view, hover.table);
    if (!located) return;
    event.preventDefault();
    event.stopPropagation();
    const { view } = this;
    const { table, index } = hover;
    // A column without a width keeps the one it has on screen.
    const cells = firstRowCells(view, located);
    const start = tableColumnWidths(located.node).map(
      (width, i) => width ?? cells[i]?.getBoundingClientRect().width ?? MIN_TABLE_COLUMN_WIDTH,
    );
    const startX = event.clientX;
    let widths: number[] | null = null;
    this.handle.dataset.active = "";
    this.handle.setPointerCapture(event.pointerId);

    const move = (e: PointerEvent) => {
      if (!widths && e.clientX === startX) return;
      widths = resizeTableColumn(start, index, e.clientX - startX);
      drawWidths(table, widths);
      this.place(hover);
    };
    const stop = () => {
      this.handle.removeEventListener("pointermove", move);
      this.handle.removeEventListener("pointerup", end);
      this.handle.removeEventListener("pointercancel", end);
      if (this.handle.hasPointerCapture(event.pointerId))
        this.handle.releasePointerCapture(event.pointerId);
      this.drag = null;
      delete this.handle.dataset.active;
    };
    const end = () => {
      stop();
      if (widths) this.commit(table, widths);
    };
    this.drag = {
      cancel: () => {
        stop();
        this.hide();
        tableViews.get(table)?.redraw();
      },
    };
    this.handle.addEventListener("pointermove", move);
    this.handle.addEventListener("pointerup", end);
    this.handle.addEventListener("pointercancel", end);
  };

  // Found again by its element: someone else's edit may have moved the table meanwhile.
  private commit(table: HTMLTableElement, widths: number[]) {
    const { view } = this;
    if (view.isDestroyed) return;
    const located = view.editable ? locateTable(view, table) : null;
    if (located?.map.width === widths.length) {
      const tr = setTableColumnWidths(view.state.tr, located.pos, widths);
      if (tr.docChanged) return view.dispatch(tr);
    }
    // Nothing written (a column came or went under the pointer): draw the document's widths.
    tableViews.get(table)?.redraw();
  }

  private readonly onDoubleClick = (event: MouseEvent) => {
    const hover = this.hover;
    const located = hover && locateTable(this.view, hover.table);
    if (!hover || !located || !this.view.editable) return;
    event.preventDefault();
    const widths = tableColumnWidths(located.node).map(() => null);
    const tr = setTableColumnWidths(this.view.state.tr, located.pos, widths);
    if (tr.docChanged) this.view.dispatch(tr);
  };
}

export const TableResize = Extension.create({
  name: "tableResize",
  addProseMirrorPlugins() {
    return [
      new Plugin({
        key: new PluginKey("tableResize"),
        view: (view) => new TableResizeView(view),
      }),
    ];
  },
});
