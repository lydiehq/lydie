// Tables drawn as grids: the table, its rows and its cells are containers, so a cell's
// paragraphs are ordinary blocks. The keys are prosemirror-tables' and TipTap's table keymap's,
// without what needs a DOM. Table nodes go by `tableRole` (prosemirror-tables' schemas) or by
// TipTap's names.
import { Fragment, Slice } from "prosemirror-model";
import type { Node as PMNode, NodeType, ResolvedPos } from "prosemirror-model";
import { Selection, SelectionRange, TextSelection } from "prosemirror-state";
import type { Command, EditorState, Transaction } from "prosemirror-state";
import type { Mappable } from "prosemirror-transform";
import { canSplit } from "prosemirror-transform";

import type { BlockDefinition } from "./define";
import type { Preset } from "./session";
import type { ContainerStyle } from "./types";

const role = (node: PMNode) => node.type.spec.tableRole as string | undefined;
export const isTable = (node: PMNode) => role(node) === "table" || node.type.name === "table";
export const isRow = (node: PMNode) => role(node) === "row" || node.type.name === "tableRow";
export const isHeaderCell = (node: PMNode) =>
  role(node) === "header_cell" || node.type.name === "tableHeader";
export const isCell = (node: PMNode) =>
  isHeaderCell(node) || role(node) === "cell" || node.type.name === "tableCell";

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
        for (let c = column; c < column + span(cell, "colspan"); c++) slots[r]![c] = at;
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

// The cell `$pos` is in, resolved before it.
export function cellAround($pos: ResolvedPos): ResolvedPos | null {
  for (let depth = $pos.depth; depth > 0; depth--) {
    if (isCell($pos.node(depth))) return $pos.doc.resolve($pos.before(depth));
  }
  return null;
}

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
    const above = table.nodeAt(grid.map[(grid.height - 1) * grid.width + column]!);
    const type = header || !above ? plain : above.type;
    const cell = type?.createAndFill();
    if (cell) cells.push(cell);
  }
  const end = $cell.end(-1);
  return state.tr.insert(end, last.type.create(null, cells));
}

function everyChild(node: PMNode, test: (child: PMNode) => boolean) {
  let all = true;
  node.forEach((child) => (all &&= test(child)));
  return all;
}

function cellType(state: EditorState, row: PMNode | null): NodeType | undefined {
  const cell = row?.firstChild;
  if (cell && !isHeaderCell(cell)) return cell.type;
  return Object.values(state.schema.nodes).find(
    (type) => type.spec.tableRole === "cell" || type.name === "tableCell",
  );
}

// TipTap's Tab in a table: the next cell, or a new row from the last one.
export const tabInTable: Command = (state, dispatch) => {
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
  (lineBreak: string): Command =>
  (state, dispatch) => {
    const { $from, $to } = state.selection;
    if (!cellAround($from) || !$from.sameParent($to) || $from.parent.type.spec.code) return false;
    if (canSplit(state.doc, $from.pos)) return false;
    const type = state.schema.nodes[lineBreak];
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

// Shift with an arrow at a cell's edge selects cells, and grows the selection by a cell.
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
    if (!$head) return false;
    dispatch?.(state.tr.setSelection(new CellSelection(cells.$anchorCell, $head)));
    return true;
  };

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

const cellStyle: BlockDefinition = {
  tier: "container",
  style: (node, { parent, index, outer }) => {
    let column = 0;
    for (let at = 0; at < index; at++) column += span(parent.child(at), "colspan");
    const row = outer[outer.length - 1]?.style.row ?? 0;
    const style: ContainerStyle = {
      cell: {
        row,
        column,
        rowspan: span(node, "rowspan"),
        colspan: span(node, "colspan"),
        header: isHeaderCell(node),
        align: alignOf(node),
        width: widthOf(node),
      },
    };
    return style;
  },
};

// A table as a grid instead of one object: its definitions, and its keys ahead of the preset's.
export function gridTables(preset: Preset): Preset {
  const names = { table: "table", row: "tableRow", cells: ["tableCell", "tableHeader"] };
  const blocks: Record<string, BlockDefinition> = { ...preset.definitions.blocks };
  blocks[names.table] = {
    tier: "container",
    style: (node) => ({ grid: { columns: gridOf(node).width, widths: columnWidths(node) } }),
  };
  blocks[names.row] = { tier: "container", style: (_node, { index }) => ({ row: index }) };
  for (const name of names.cells) blocks[name] = cellStyle;

  const keymap = { ...preset.keymap };
  const before = (key: string, command: Command) => {
    const own = keymap[key];
    keymap[key] = own
      ? (state, dispatch, view) => command(state, dispatch, view) || own(state, dispatch, view)
      : command;
  };
  before("Tab", tabInTable);
  before("Shift-Tab", goToCell(-1));
  before("Enter", lineBreakInCell(preset.definitions.lineBreak));
  for (const key of ["Backspace", "Delete", "Mod-Backspace", "Mod-Delete"])
    before(key, deleteCells);
  before("ArrowUp", arrowInTable("vert", -1));
  before("ArrowDown", arrowInTable("vert", 1));
  before("ArrowLeft", arrowInTable("horiz", -1));
  before("ArrowRight", arrowInTable("horiz", 1));
  before("Shift-ArrowUp", shiftArrowInTable("vert", -1));
  before("Shift-ArrowDown", shiftArrowInTable("vert", 1));
  before("Shift-ArrowLeft", shiftArrowInTable("horiz", -1));
  before("Shift-ArrowRight", shiftArrowInTable("horiz", 1));
  return { ...preset, definitions: { ...preset.definitions, blocks }, keymap };
}
