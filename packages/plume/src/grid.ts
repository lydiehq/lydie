// Tables drawn as grids: the table, its rows and its cells are containers, so a cell's
// paragraphs are ordinary blocks. The keys are prosemirror-tables' and TipTap's table keymap's,
// without what needs a DOM. Table nodes go by `tableRole` (prosemirror-tables' schemas) or by
// TipTap's names.
import { Fragment, Slice } from "prosemirror-model";
import type { Node as PMNode, NodeType, ResolvedPos, Schema } from "prosemirror-model";
import { Selection, SelectionRange, TextSelection } from "prosemirror-state";
import type { Command, EditorState, Transaction } from "prosemirror-state";
import type { Mappable } from "prosemirror-transform";
import { canSplit, Transform } from "prosemirror-transform";

import { BlockSelection } from "./block-selection";
import { copiesOf } from "./copy-of";
import { asOneLine } from "./lines";
import { namesOf } from "./names";
import type { Names, NodeRole } from "./names";
import type { Container, ContainerStyle } from "./types";

const role = (node: PMNode) => node.type.spec.tableRole as string | undefined;
const named = (node: PMNode, role: NodeRole) => namesOf(node.type.schema).is(node, role);
export const isTable = (node: PMNode) => role(node) === "table" || named(node, "table");
export const isRow = (node: PMNode) => role(node) === "row" || named(node, "tableRow");
export const isHeaderCell = (node: PMNode) =>
  role(node) === "header_cell" || named(node, "tableHeader");
export const isCell = (node: PMNode) =>
  isHeaderCell(node) || role(node) === "cell" || named(node, "tableCell");

// Where each cell is: `map[row * width + column]` is the offset of the cell covering that slot
// from the table's start, -1 where a row is short.
type Grid = { width: number; height: number; map: number[] };
type Rect = { left: number; top: number; right: number; bottom: number };

const grids = new WeakMap<PMNode, Grid>();

const span = (cell: PMNode, name: "colspan" | "rowspan") => {
  const value = Number(cell.attrs[name] ?? 1);
  return Number.isInteger(value) && value > 0 ? value : 1;
};

export function gridOf(table: PMNode): Grid {
  const cached = grids.get(table);
  if (cached) return cached;
  const height = table.childCount;
  const slots: number[][] = Array.from({ length: height }, () => []);
  let pos = 0;
  for (let row = 0; row < height; row++) {
    const line = table.child(row);
    let at = pos + 1;
    let column = 0;
    for (let index = 0; index < line.childCount; index++) {
      const cell = line.child(index);
      while (slots[row]![column] !== undefined) column++;
      const bottom = Math.min(height, row + span(cell, "rowspan"));
      for (let r = row; r < bottom; r++)
        for (let c = column; c < column + span(cell, "colspan"); c++) slots[r]![c] ??= at;
      column += span(cell, "colspan");
      at += cell.nodeSize;
    }
    pos += line.nodeSize;
  }
  const width = Math.max(0, ...slots.map((row) => row.length));
  const map: number[] = [];
  for (const row of slots) for (let c = 0; c < width; c++) map.push(row[c] ?? -1);
  const grid = { width, height, map };
  grids.set(table, grid);
  return grid;
}

function rectOf(grid: Grid, cell: number): Rect {
  const index = grid.map.indexOf(cell);
  const left = index % grid.width;
  const top = Math.floor(index / grid.width);
  let right = left;
  while (right < grid.width && grid.map[top * grid.width + right] === cell) right++;
  let bottom = top;
  while (bottom < grid.height && grid.map[bottom * grid.width + left] === cell) bottom++;
  return { left, top, right, bottom };
}

function cellsIn(grid: Grid, rect: Rect): number[] {
  const cells: number[] = [];
  for (let row = rect.top; row < rect.bottom; row++)
    for (let column = rect.left; column < rect.right; column++) {
      const cell = grid.map[row * grid.width + column]!;
      if (cell >= 0 && !cells.includes(cell)) cells.push(cell);
    }
  return cells;
}

// The cell to select to from `anchor`, for the most cells with none but `own` among them. All are the positions of
// cells in one table.
export function headOfOwn(doc: PMNode, anchor: number, own: ReadonlySet<number>): number {
  const start = doc.resolve(anchor).start(-1);
  const { width, height, map } = gridOf(doc.resolve(anchor).node(-1));
  const { left, top, right, bottom } = rectOf({ width, height, map }, anchor - start);
  let best = { count: 0, cell: anchor };
  for (const down of [1, -1])
    for (const across of [1, -1]) {
      let columns = width;
      for (let row = down > 0 ? top : bottom - 1; row >= 0 && row < height; row += down) {
        const first = across > 0 ? left : right - 1;
        const cellAt = (index: number) => {
          const column = first + index * across;
          return column < 0 || column >= width ? -1 : start + map[row * width + column]!;
        };
        let reach = 0;
        while (reach < columns && own.has(cellAt(reach))) reach++;
        columns = reach;
        if (!columns) break;
        const count = columns * (Math.abs(row - (down > 0 ? top : bottom - 1)) + 1);
        if (count > best.count) best = { count, cell: cellAt(columns - 1) };
      }
    }
  return best.cell;
}

// The cell `$pos` is in, resolved before it.
export function cellAround($pos: ResolvedPos): ResolvedPos | null {
  for (let depth = $pos.depth; depth > 0; depth--) {
    if (isCell($pos.node(depth))) return $pos.doc.resolve($pos.before(depth));
  }
  return null;
}

// Whether a block of the type may go in at `$pos`: in a cell, only where the cell or something in it
// takes one. ProseMirror would split the table around it to make room.
export function takesBlock($pos: ResolvedPos, type: NodeType): boolean {
  const $cell = type.isInline ? null : cellAround($pos);
  if (!$cell) return true;
  for (let depth = $pos.depth; depth > $cell.depth; depth--) {
    if ($pos.node(depth).contentMatchAt($pos.index(depth)).matchType(type)) return true;
  }
  return false;
}

// Whether children of `parent` may be replaced so; anything but a cell makes room.
export const cellAllows = (parent: PMNode, from: number, to: number, content: Fragment) =>
  !isCell(parent) || parent.canReplace(from, to, content);

// The cell beside `$cell` (resolved before a cell) along an axis, or null at the table's edge.
function nextCell($cell: ResolvedPos, axis: "horiz" | "vert", dir: -1 | 1): ResolvedPos | null {
  const table = $cell.node(-1);
  const start = $cell.start(-1);
  const grid = gridOf(table);
  const rect = rectOf(grid, $cell.pos - start);
  let index: number;
  if (axis === "horiz") {
    if (dir < 0 ? rect.left === 0 : rect.right === grid.width) return null;
    index = rect.top * grid.width + (dir < 0 ? rect.left - 1 : rect.right);
  } else {
    if (dir < 0 ? rect.top === 0 : rect.bottom === grid.height) return null;
    index = (dir < 0 ? rect.top - 1 : rect.bottom) * grid.width + rect.left;
  }
  const cell = grid.map[index]!;
  return cell < 0 ? null : $cell.doc.resolve(start + cell);
}

function rangesOf($anchorCell: ResolvedPos, $headCell: ResolvedPos): SelectionRange[] {
  const table = $anchorCell.node(-1);
  const start = $anchorCell.start(-1);
  const grid = gridOf(table);
  const a = rectOf(grid, $anchorCell.pos - start);
  const h = rectOf(grid, $headCell.pos - start);
  const rect = {
    left: Math.min(a.left, h.left),
    top: Math.min(a.top, h.top),
    right: Math.max(a.right, h.right),
    bottom: Math.max(a.bottom, h.bottom),
  };
  const head = $headCell.pos - start;
  const cells = [head, ...cellsIn(grid, rect).filter((cell) => cell !== head)];
  const doc = $anchorCell.doc;
  return cells.map((cell) => {
    const from = start + cell + 1;
    return new SelectionRange(
      doc.resolve(from),
      doc.resolve(from + table.nodeAt(cell)!.content.size),
    );
  });
}

const pointsAtCell = ($pos: ResolvedPos) => $pos.nodeAfter !== null && isCell($pos.nodeAfter);

// prosemirror-tables' CellSelection: the cells in the rectangle from the anchor's cell to the
// head's, the head's first. A view gets it as a `SelectionRange` with `cells: true`.
export class CellSelection extends Selection {
  constructor(
    readonly $anchorCell: ResolvedPos,
    readonly $headCell: ResolvedPos = $anchorCell,
  ) {
    const ranges = rangesOf($anchorCell, $headCell);
    super(ranges[0]!.$from, ranges[0]!.$to, ranges);
  }

  // Both cells resolved, when `a` and `b` are inside different cells of one table.
  static across(doc: PMNode, a: number, b: number): CellSelection | null {
    const $a = cellAround(doc.resolve(a));
    const $b = cellAround(doc.resolve(b));
    if (!$a || !$b || $a.pos === $b.pos || $a.depth !== $b.depth) return null;
    if ($a.before(-1) !== $b.before(-1)) return null;
    return new CellSelection($a, $b);
  }

  override map(doc: PMNode, mapping: Mappable): Selection {
    const $anchorCell = doc.resolve(mapping.map(this.$anchorCell.pos));
    const $headCell = doc.resolve(mapping.map(this.$headCell.pos));
    if (
      pointsAtCell($anchorCell) &&
      pointsAtCell($headCell) &&
      $anchorCell.depth === $headCell.depth &&
      $anchorCell.before(-1) === $headCell.before(-1)
    ) {
      return new CellSelection($anchorCell, $headCell);
    }
    return TextSelection.between($anchorCell, $headCell);
  }

  // The selected cells, row by row, or the whole table when every cell is selected.
  override content(): Slice {
    if (this.isWholeTable()) return new Slice(Fragment.from(this.$anchorCell.node(-1)), 1, 1);
    const rows = new Map<PMNode, PMNode[]>();
    this.forEachCell((cell, pos) => {
      const row = this.$anchorCell.doc.resolve(pos).parent;
      rows.set(row, [...(rows.get(row) ?? []), cell]);
    });
    const content = [...rows].map(([row, cells]) => row.copy(Fragment.from(cells)));
    return new Slice(Fragment.from(content), 1, 1);
  }

  // Clears every cell and puts `content` in the head's.
  override replace(tr: Transaction, content = Slice.empty) {
    const mapFrom = tr.steps.length;
    this.ranges.forEach(({ $from, $to }, index) => {
      const mapping = tr.mapping.slice(mapFrom);
      tr.replace(mapping.map($from.pos), mapping.map($to.pos), index ? Slice.empty : content);
    });
    const selection = Selection.findFrom(
      tr.doc.resolve(tr.mapping.slice(mapFrom).map(this.to)),
      -1,
    );
    if (selection) tr.setSelection(selection);
  }

  override replaceWith(tr: Transaction, node: PMNode) {
    this.replace(tr, new Slice(Fragment.from(node), 0, 0));
  }

  forEachCell(each: (cell: PMNode, pos: number) => void) {
    for (const range of this.ranges) {
      const pos = range.$from.pos - 1;
      each(this.$anchorCell.doc.nodeAt(pos)!, pos);
    }
  }

  isWholeTable() {
    const table = this.$anchorCell.node(-1);
    return this.ranges.length === new Set(gridOf(table).map.filter((cell) => cell >= 0)).size;
  }

  override eq(other: Selection): boolean {
    return (
      other instanceof CellSelection &&
      other.$anchorCell.pos === this.$anchorCell.pos &&
      other.$headCell.pos === this.$headCell.pos
    );
  }

  override toJSON() {
    return { type: "plumeCells", anchor: this.$anchorCell.pos, head: this.$headCell.pos };
  }

  static override fromJSON(doc: PMNode, json: { anchor: number; head: number }): CellSelection {
    return new CellSelection(doc.resolve(json.anchor), doc.resolve(json.head));
  }

  override getBookmark() {
    return new CellBookmark(this.$anchorCell.pos, this.$headCell.pos);
  }
}

// Undo brings the cells back selected, as prosemirror-tables' bookmark does.
class CellBookmark {
  constructor(
    readonly anchor: number,
    readonly head: number,
  ) {}

  map(mapping: Mappable) {
    return new CellBookmark(mapping.map(this.anchor), mapping.map(this.head));
  }

  resolve(doc: PMNode): Selection {
    const $anchorCell = doc.resolve(this.anchor);
    const $headCell = doc.resolve(this.head);
    if (
      pointsAtCell($anchorCell) &&
      pointsAtCell($headCell) &&
      $anchorCell.before(-1) === $headCell.before(-1)
    ) {
      return new CellSelection($anchorCell, $headCell);
    }
    return Selection.near($headCell, 1);
  }
}

Selection.jsonID("plumeCells", CellSelection);

function selectionCell(state: EditorState): ResolvedPos | null {
  const { selection } = state;
  if (selection instanceof CellSelection) {
    return selection.$anchorCell.pos > selection.$headCell.pos
      ? selection.$anchorCell
      : selection.$headCell;
  }
  return cellAround(selection.$head) ?? cellAround(selection.$anchor);
}

// prosemirror-tables' findNextCell: in document order, past empty rows.
function cellAfter($cell: ResolvedPos, dir: -1 | 1): number | null {
  if (dir < 0) {
    const before = $cell.nodeBefore;
    if (before) return $cell.pos - before.nodeSize;
    for (let row = $cell.index(-1) - 1, rowEnd = $cell.before(); row >= 0; row--) {
      const line = $cell.node(-1).child(row);
      if (line.lastChild) return rowEnd - 1 - line.lastChild.nodeSize;
      rowEnd -= line.nodeSize;
    }
    return null;
  }
  if ($cell.index() < $cell.parent.childCount - 1) return $cell.pos + $cell.nodeAfter!.nodeSize;
  const table = $cell.node(-1);
  for (let row = $cell.indexAfter(-1), rowStart = $cell.after(); row < table.childCount; row++) {
    const line = table.child(row);
    if (line.childCount) return rowStart + 1;
    rowStart += line.nodeSize;
  }
  return null;
}

// A text selection with one end in a grid's cell and the other outside that table takes the
// whole table, as Apple Notes selects: part of a table with the text around it is no range a
// person means. The end in the table goes to the nearest text outside every table, away from the
// other end, past tables that follow (or precede) one another. With no such text before the
// document's edge, the blocks from the other end's to the last table are selected as blocks.
// Null when neither end needs it.
export function overTables(doc: PMNode, anchor: number, head: number): Selection | null {
  const forward = anchor <= head;
  // The nearest text beyond the table around `$cell`, in `dir`; null at the document's edge.
  const beyond = ($cell: ResolvedPos, dir: 1 | -1): ResolvedPos | null => {
    for (let edge = dir > 0 ? $cell.after(-1) : $cell.before(-1); ;) {
      const found = Selection.findFrom(doc.resolve(edge), dir, true);
      if (!found) return null;
      const $next = cellAround(found.$head);
      if (!$next) return found.$head;
      edge = dir > 0 ? $next.after(-1) : $next.before(-1);
    }
  };
  // Where an end goes in a block selection when it met the document's edge: just inside the
  // first or last top-level block.
  const edges: { anchor?: number; head?: number } = {};
  const outside = (
    pos: number,
    other: number,
    last: boolean,
    end: "anchor" | "head",
  ): ResolvedPos | null => {
    const $cell = cellAround(doc.resolve(pos));
    if (!$cell) return null;
    if (other >= $cell.before(-1) && other <= $cell.after(-1)) return null;
    const $found = beyond($cell, last ? 1 : -1);
    if (!$found) edges[end] = last ? doc.content.size - 1 : 1;
    return $found;
  };
  const $anchor = outside(anchor, head, !forward, "anchor");
  const $head = outside(head, anchor, forward, "head");
  if (edges.anchor !== undefined || edges.head !== undefined) {
    return BlockSelection.around(doc, edges.anchor ?? anchor, edges.head ?? head);
  }
  if (!$anchor && !$head) return null;
  return new TextSelection($anchor ?? doc.resolve(anchor), $head ?? doc.resolve(head));
}

// Tab and Shift-Tab: the next or previous cell's content, selected.
export const goToCell =
  (dir: -1 | 1): Command =>
  (state, dispatch) => {
    const $cell = selectionCell(state);
    if (!$cell) return false;
    const next = cellAfter($cell, dir);
    if (next === null) return false;
    if (dispatch) {
      const $next = state.doc.resolve(next);
      const $end = state.doc.resolve(next + $next.nodeAfter!.nodeSize);
      dispatch(state.tr.setSelection(TextSelection.between($next, $end)));
    }
    return true;
  };

// Return with cells selected: the caret at the end of the last one's text, which is never cleared. Also for
// prosemirror-tables' selection, which the web has.
export const enterCells: Command = (state, dispatch) => {
  const { selection } = state;
  if (!("$anchorCell" in selection)) return false;
  const last = selection.ranges.reduce((a, b) => (b.$to.pos > a.$to.pos ? b : a));
  const caret = Selection.findFrom(last.$to, -1, true);
  if (caret && caret.from >= last.$from.pos)
    dispatch?.(state.tr.setSelection(caret).scrollIntoView());
  return true;
};

// prosemirror-tables' addRow at the end: each column takes the type of the cell above, except
// below a header row.
function rowAtEnd(state: EditorState, $cell: ResolvedPos): Transaction | null {
  const table = $cell.node(-1);
  const grid = gridOf(table);
  const last = table.lastChild;
  if (!last || !grid.width) return null;
  const header = last.childCount > 0 && everyChild(last, isHeaderCell);
  const plain = cellType(state, header ? null : last);
  const cells: PMNode[] = [];
  for (let column = 0; column < grid.width; column++) {
    const at = grid.map[(grid.height - 1) * grid.width + column]!;
    const above = at < 0 ? null : table.nodeAt(at);
    const type = header || !above ? plain : above.type;
    const cell = type?.createAndFill();
    if (cell) cells.push(cell);
  }
  const end = $cell.end(-1);
  return state.tr.insert(end, last.type.create(null, cells));
}

export function everyChild(node: PMNode, test: (child: PMNode) => boolean) {
  let all = true;
  node.forEach((child) => (all &&= test(child)));
  return all;
}

function cellType(state: EditorState, row: PMNode | null): NodeType | undefined {
  const cell = row?.firstChild;
  if (cell && !isHeaderCell(cell)) return cell.type;
  return Object.values(state.schema.nodes).find(
    (type) =>
      type.spec.tableRole === "cell" ||
      type === namesOf(state.schema).type(state.schema, "tableCell"),
  );
}

// TipTap's Tab in a table: the next cell, or a new row from the last one. With every cell selected, the
// first.
export const tabInTable: Command = (state, dispatch) => {
  const { selection } = state;
  if (selection instanceof CellSelection && selection.isWholeTable()) {
    const first = state.doc.resolve(selection.$anchorCell.start(-1));
    dispatch?.(state.tr.setSelection(Selection.near(first)).scrollIntoView());
    return true;
  }
  if (goToCell(1)(state, dispatch)) return true;
  const $cell = selectionCell(state);
  if (!$cell) return false;
  const tr = rowAtEnd(state, $cell);
  if (!tr) return false;
  if (dispatch) {
    const next = cellAfter(tr.doc.resolve(tr.mapping.map($cell.pos)), 1);
    if (next !== null) tr.setSelection(TextSelection.near(tr.doc.resolve(next + 1)));
    dispatch(tr);
  }
  return true;
};

// Backspace and Delete on selected cells: all of them takes the table (TipTap's
// deleteTableWhenAllCellsSelected), some of them are emptied (prosemirror-tables').
export const deleteCells: Command = (state, dispatch) => {
  const { selection } = state;
  if (!(selection instanceof CellSelection)) return false;
  if (!dispatch) return true;
  const $table = selection.$anchorCell;
  if (selection.isWholeTable()) {
    dispatch(state.tr.delete($table.before(-1), $table.after(-1)));
    return true;
  }
  const tr = state.tr;
  selection.forEachCell((cell, pos) => {
    const empty = cell.type.createAndFill()?.content;
    if (!empty || cell.content.eq(empty)) return;
    tr.replace(
      tr.mapping.map(pos + 1),
      tr.mapping.map(pos + cell.nodeSize - 1),
      new Slice(empty, 0, 0),
    );
  });
  if (tr.docChanged) dispatch(tr);
  return true;
};

// Return in a cell that holds one paragraph (Markdown's) breaks the line instead.
export const lineBreakInCell =
  (names: Names): Command =>
  (state, dispatch) => {
    const { $from, $to } = state.selection;
    if (!cellAround($from) || !$from.sameParent($to) || $from.parent.type.spec.code) return false;
    if (canSplit(state.doc, $from.pos)) return false;
    const type = names.type(state.schema, "lineBreak");
    if (!type) return false;
    dispatch?.(state.tr.replaceSelectionWith(type.create()));
    return true;
  };

// Whether the caret is at the cell's edge in this direction: its first or last block, and
// across, the block's start or end. An adapter sends vertical arrows only from a first or last
// line, so that part is the adapter's.
function atCellEdge(state: EditorState, axis: "horiz" | "vert", dir: -1 | 1): ResolvedPos | null {
  const { selection } = state;
  if (!(selection instanceof TextSelection)) return null;
  const { $head } = selection;
  for (let depth = $head.depth - 1; depth >= 0; depth--) {
    const parent = $head.node(depth);
    const index = dir < 0 ? $head.index(depth) : $head.indexAfter(depth);
    if (index !== (dir < 0 ? 0 : parent.childCount)) return null;
    if (isCell(parent)) {
      if (axis === "horiz" && $head.parentOffset !== (dir < 0 ? 0 : $head.parent.content.size))
        return null;
      return $head.doc.resolve($head.before(depth));
    }
  }
  return null;
}

// prosemirror-tables' arrows: with cells selected, the caret goes beside the head cell; up and
// down from a cell's first or last line, into the cell above or below, or out of the table.
export const arrowInTable =
  (axis: "horiz" | "vert", dir: -1 | 1): Command =>
  (state, dispatch) => {
    const { selection } = state;
    if (selection instanceof CellSelection) {
      dispatch?.(state.tr.setSelection(Selection.near(selection.$headCell, dir)));
      return true;
    }
    if (axis === "horiz" || !selection.empty) return false;
    const $cell = atCellEdge(state, axis, dir);
    if (!$cell) return false;
    const $next = nextCell($cell, axis, dir);
    const near = $next
      ? Selection.near($next, 1)
      : dir < 0
        ? Selection.near(state.doc.resolve($cell.before(-1)), -1)
        : Selection.near(state.doc.resolve($cell.after(-1)), 1);
    dispatch?.(state.tr.setSelection(near));
    return true;
  };

// Shift with an arrow at a cell's edge selects cells, and grows the selection by a cell. With nowhere to
// grow it stays, and the key is taken: a view left to itself would move its caret out of the table.
export const shiftArrowInTable =
  (axis: "horiz" | "vert", dir: -1 | 1): Command =>
  (state, dispatch) => {
    const { selection } = state;
    let cells: CellSelection;
    if (selection instanceof CellSelection) cells = selection;
    else {
      const $cell = atCellEdge(state, axis, dir);
      if (!$cell) return false;
      cells = new CellSelection($cell);
    }
    const $head = nextCell(cells.$headCell, axis, dir);
    if (!$head) return selection instanceof CellSelection;
    dispatch?.(state.tr.setSelection(new CellSelection(cells.$anchorCell, $head)));
    return true;
  };

// Pasting cells, as prosemirror-tables' handlePaste: cells copied from a table go into the
// table cell by cell from the caret's cell, growing it where they reach past its edge; into
// selected cells they are repeated or cut to fill them, and anything else pasted there goes
// into each of them. Spans are left out: Markdown tables have none.
type Cells = { width: number; height: number; rows: Fragment[] };

function typesOf(schema: Schema) {
  const all = Object.values(schema.nodes);
  const find = (role: string, name: NodeRole) =>
    all.find((type) => type.spec.tableRole === role) ?? namesOf(schema).type(schema, name);
  return {
    row: find("row", "tableRow"),
    cell: find("cell", "tableCell"),
    header: find("header_cell", "tableHeader"),
  };
}

function fitSlice(type: NodeType, slice: Slice): PMNode {
  const node = type.createAndFill()!;
  return new Transform(node).replace(0, node.content.size, slice).doc;
}

export function pastedCells(slice: Slice): Cells | null {
  if (slice.size === 0) return null;
  let { content, openStart, openEnd } = slice;
  while (
    content.childCount === 1 &&
    ((openStart > 0 && openEnd > 0) || isTable(content.child(0)))
  ) {
    openStart--;
    openEnd--;
    content = content.child(0).content;
  }
  const first = content.firstChild;
  if (!first) return null;
  const { row } = typesOf(first.type.schema);
  if (!row) return null;
  const rows: Fragment[] = [];
  if (isRow(first)) {
    for (let index = 0; index < content.childCount; index++) {
      let cells = content.child(index).content;
      const left = index ? 0 : Math.max(0, openStart - 1);
      const right = index < content.childCount - 1 ? 0 : Math.max(0, openEnd - 1);
      if (left || right) cells = fitSlice(row, new Slice(cells, left, right)).content;
      rows.push(cells);
    }
  } else if (isCell(first)) {
    rows.push(
      openStart || openEnd
        ? fitSlice(row, new Slice(content, openStart, openEnd)).content
        : content,
    );
  } else return null;
  // Short rows take empty cells, so the cells make a rectangle.
  const widths = rows.map((cells) => {
    let width = 0;
    cells.forEach((cell) => (width += span(cell, "colspan")));
    return width;
  });
  const width = Math.max(...widths);
  if (!width) return null;
  const { cell } = typesOf(first.type.schema);
  rows.forEach((cells, index) => {
    const missing = width - widths[index]!;
    if (missing > 0 && cell) {
      const empty = Array.from({ length: missing }, () => cell.createAndFill()!);
      rows[index] = cells.append(Fragment.from(empty));
    }
  });
  return { width, height: rows.length, rows };
}

// The cells repeated or cut to fill `width` by `height`.
function clipCells({ width, height, rows }: Cells, newWidth: number, newHeight: number): Cells {
  if (width !== newWidth) {
    rows = rows.map((cells) => {
      const out: PMNode[] = [];
      for (let column = 0, index = 0; column < newWidth; index++) {
        const cell = cells.child(index % cells.childCount);
        out.push(cell);
        column += span(cell, "colspan");
      }
      return Fragment.from(out);
    });
    width = newWidth;
  }
  if (height !== newHeight) {
    rows = Array.from({ length: newHeight }, (_, row) => rows[row % height]!);
    height = newHeight;
  }
  return { width, height, rows: rows.map(copiesOf) };
}

// prosemirror-tables' TableMap.positionAt: where the cell at `row`, `column` starts, or the end
// of the row when it has none there.
function positionAt(table: PMNode, row: number, column: number): number {
  const grid = gridOf(table);
  let rowStart = 0;
  for (let index = 0; index < row; index++) rowStart += table.child(index).nodeSize;
  const rowEnd = rowStart + table.child(row).nodeSize;
  let at = column + row * grid.width;
  const rowEndIndex = (row + 1) * grid.width;
  while (at < rowEndIndex && grid.map[at]! < rowStart) at++;
  return at === rowEndIndex ? rowEnd - 1 : grid.map[at]!;
}

// prosemirror-tables' fixTables, which the web runs on every table: short rows get empty cells, so
// that every place in the grid has one.
function squareTable(tr: Transaction, tablePos: number) {
  const table = tr.doc.nodeAt(tablePos)!;
  const { width, map } = gridOf(table);
  const { cell, header } = typesOf(table.type.schema);
  if (!cell) return;
  const inserts: [number, PMNode[]][] = [];
  let rowEnd = tablePos + 1;
  table.forEach((row, _offset, index) => {
    rowEnd += row.nodeSize;
    const missing = map.slice(index * width, (index + 1) * width).filter((at) => at < 0).length;
    if (!missing) return;
    const type = row.firstChild && isHeaderCell(row.firstChild) ? (header ?? cell) : cell;
    inserts.push([rowEnd - 1, Array.from({ length: missing }, () => type.createAndFill()!)]);
  });
  for (const [at, cells] of inserts.reverse()) tr.insert(at, cells);
}

// prosemirror-tables' growTable: empty columns and rows until the table is `width` by `height`.
function growTable(tr: Transaction, tablePos: number, width: number, height: number) {
  const table = tr.doc.nodeAt(tablePos)!;
  const grid = gridOf(table);
  const { cell, header, row } = typesOf(table.type.schema);
  if (!cell || !row) return;
  const emptyCell = () => cell.createAndFill()!;
  const emptyHeader = () => (header ?? cell).createAndFill()!;
  if (width > grid.width) {
    let rowEnd = tablePos + 1;
    const inserts: [number, PMNode[]][] = [];
    for (let index = 0; index < grid.height; index++) {
      const line = table.child(index);
      rowEnd += line.nodeSize;
      const last = line.lastChild;
      const add = last === null || !isHeaderCell(last) ? emptyCell : emptyHeader;
      inserts.push([rowEnd - 1, Array.from({ length: width - grid.width }, add)]);
    }
    for (const [at, cells] of inserts.reverse()) tr.insert(at, cells);
  }
  if (height > grid.height) {
    const grown = tr.doc.nodeAt(tablePos)!;
    const last = (grid.height - 1) * grid.width;
    const cells = () =>
      Array.from({ length: Math.max(grid.width, width) }, (_, index) => {
        const above = index < grid.width ? grown.nodeAt(grid.map[last + index]!) : null;
        return above && isHeaderCell(above) ? emptyHeader() : emptyCell();
      });
    const rows = Array.from({ length: height - grid.height }, () => row.create(null, cells()));
    tr.insert(tablePos + grown.nodeSize - 1, rows);
  }
}

function insertCells(
  state: EditorState,
  tablePos: number,
  at: { top: number; left: number },
  cells: Cells,
): Transaction {
  const { top, left } = at;
  const right = left + cells.width;
  const bottom = top + cells.height;
  const tr = state.tr;
  squareTable(tr, tablePos);
  growTable(tr, tablePos, right, bottom);
  const table = tr.doc.nodeAt(tablePos)!;
  const start = tablePos + 1;
  const replaced = tr.mapping.maps.length;
  for (let row = top; row < bottom; row++) {
    const mapping = tr.mapping.slice(replaced);
    const from = mapping.map(start + positionAt(table, row, left));
    const to = mapping.map(start + positionAt(table, row, right));
    tr.replace(from, to, new Slice(cells.rows[row - top]!, 0, 0));
  }
  const after = tr.doc.nodeAt(tablePos)!;
  const $first = tr.doc.resolve(start + positionAt(after, top, left));
  const $last = tr.doc.resolve(start + positionAt(after, bottom - 1, right - 1));
  // Beside a cell over several rows or columns the pasted ones may have ended up elsewhere.
  const areCells = pointsAtCell($first) && pointsAtCell($last);
  return tr.setSelection(areCells ? new CellSelection($first, $last) : Selection.near($first));
}

function rowsWithoutCells({ content }: Slice): boolean {
  const first = content.firstChild;
  if (!first || !(isTable(first) || isRow(first))) return false;
  let none = true;
  content.descendants((node) => {
    if (isCell(node)) none = false;
    return none;
  });
  return none;
}

// The grid's paste: null where it leaves the paste to the preset.
export function pasteIntoTable(
  state: EditorState,
  clip: { text: string | null; fragment: Slice | null; own?: boolean },
): Transaction | null {
  const { selection, schema } = state;
  const $cell = selectionCell(state);
  if (!$cell) return null;
  let slice = clip.fragment;
  const paragraph = namesOf(schema).type(schema, "paragraph");
  if (!slice && clip.text && paragraph) {
    const lines = clip.text.split(/(?:\r\n?|\n)+/);
    const made = lines.map((line) => paragraph.create(null, line ? schema.text(line) : null));
    slice = new Slice(Fragment.from(made), 1, 1);
  }
  if (!slice) return null;
  let cells = pastedCells(slice);
  // Rows without a cell hold nothing to paste, and would close this table around them.
  if (!cells && rowsWithoutCells(slice)) return state.tr;
  const tablePos = $cell.before(-1);
  const table = $cell.node(-1);
  const grid = gridOf(table);
  if (selection instanceof CellSelection) {
    const { cell } = typesOf(schema);
    if (!cells && cell && paragraph) {
      // Markdown's cells hold one paragraph.
      if (
        !cell.contentMatch.matchType(paragraph)?.matchType(paragraph) &&
        slice.content.childCount > 1
      ) {
        const line = asOneLine(slice.content, schema);
        slice = new Slice(Fragment.from(paragraph.create(null, line)), 1, 1);
      }
      try {
        cells = { width: 1, height: 1, rows: [Fragment.from(fitSlice(cell, slice))] };
      } catch {
        return null;
      }
    }
    if (!cells) return null;
    const start = selection.$anchorCell.start(-1);
    const a = rectOf(grid, selection.$anchorCell.pos - start);
    const h = rectOf(grid, selection.$headCell.pos - start);
    const left = Math.min(a.left, h.left);
    const top = Math.min(a.top, h.top);
    const clipped = clipCells(
      cells,
      Math.max(a.right, h.right) - left,
      Math.max(a.bottom, h.bottom) - top,
    );
    return insertCells(state, tablePos, { top, left }, clipped);
  }
  if (!cells) return pasteOnOneLine(state, clip);
  return insertCells(state, tablePos, rectOf(grid, $cell.pos - $cell.start(-1)), cells);
}

// Several lines pasted into a cell that holds one paragraph (Markdown's) stay in it, with line
// breaks: ProseMirror would close the table around them. Null where the cell takes more.
function pasteOnOneLine(
  state: EditorState,
  clip: { text: string | null; fragment: Slice | null },
): Transaction | null {
  const { schema } = state;
  const { $from, $to } = state.selection;
  if (!$from.sameParent($to) || !$from.parent.isTextblock || canSplit(state.doc, $from.pos))
    return null;
  const paragraph = namesOf(schema).type(schema, "paragraph");
  if (!paragraph) return null;
  let blocks = clip.fragment?.content;
  if (!blocks) {
    const lines = (clip.text ?? "").split(/(?:\r\n?|\n)+/).filter(Boolean);
    const marks = $from.marks();
    blocks = Fragment.from(lines.map((line) => paragraph.create(null, schema.text(line, marks))));
  }
  const only = blocks.childCount === 1 ? blocks.firstChild! : null;
  if (!blocks.childCount || only?.isInline || only?.type === paragraph) return null;
  const line = asOneLine(blocks, schema);
  if (!line.size || !$from.parent.type.validContent(line)) return null;
  const tr = state.tr.replaceWith($from.pos, $to.pos, line);
  return tr.setSelection(TextSelection.create(tr.doc, $from.pos + line.size));
}

const alignOf = (cell: PMNode): "left" | "center" | "right" | null => {
  const align = cell.attrs.align;
  return align === "left" || align === "center" || align === "right" ? align : null;
};

const widthOf = (cell: PMNode): number | null => {
  const widths = cell.attrs.colwidth as unknown;
  if (!Array.isArray(widths) || !widths.length) return null;
  const numbers = widths.filter((width): width is number => typeof width === "number");
  return numbers.length === widths.length ? numbers.reduce((sum, width) => sum + width, 0) : null;
};

function columnWidths(table: PMNode): (number | null)[] {
  const grid = gridOf(table);
  const widths: (number | null)[] = [];
  for (let column = 0; column < grid.width; column++) {
    const pos = grid.map[column]!;
    const cell = pos < 0 ? null : table.nodeAt(pos);
    const own = cell?.attrs.colwidth as unknown;
    const left = pos < 0 ? 0 : column - grid.map.indexOf(pos);
    const width = Array.isArray(own) ? own[left] : null;
    widths.push(typeof width === "number" ? width : null);
  }
  return widths;
}

type StyleAt = { parent: PMNode; index: number; outer: readonly Container[] };

export const gridStyle = (table: PMNode): ContainerStyle => ({
  grid: { columns: gridOf(table).width, widths: columnWidths(table) },
});

export function cellStyle(node: PMNode, { parent, index, outer }: StyleAt): ContainerStyle {
  let column = 0;
  for (let at = 0; at < index; at++) column += span(parent.child(at), "colspan");
  return {
    cell: {
      row: outer[outer.length - 1]?.style.row ?? 0,
      column,
      rowspan: span(node, "rowspan"),
      colspan: span(node, "colspan"),
      header: isHeaderCell(node),
      align: alignOf(node),
      width: widthOf(node),
    },
  };
}
