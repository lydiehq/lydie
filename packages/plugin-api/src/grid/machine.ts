import { fillTarget } from "./fill.ts";
// The grid's interaction state and its transitions: one explicit mode at a time (idle, selecting
// with the pointer, editing, filling, resizing a column, dragging a row or a column), the cell
// selection, and the row selection (rows picked for bulk actions, by id). Pure: `reduce` returns
// the next state, or the same object when nothing changed.
import { rectOf, sameSelection, single } from "./selection.ts";
import type { Cell, GridSelection, GridSize, Rect } from "./selection.ts";

export type Edge = "before" | "after";

// A row of the grid: a page, and the group it stands in (a page can be in several).
export type RowRef = { id: string; group: string | null };

// The row at each index; undefined where the data is not loaded.
export type RowOrder = readonly (RowRef | undefined)[];

// The property each column shows, by id.
export type ColumnOrder = readonly string[];

// A row the state holds on to: which one (`ref`, unknown until it has loaded) and where it is now.
export type HeldRow = { row: number; ref: RowRef | undefined };

export type GridMode =
  | { kind: "idle" }
  | { kind: "selecting" }
  | { kind: "editing"; cell: Cell; ref: RowRef; column: string; initialText?: string }
  | { kind: "filling"; source: Rect; target: Rect | null }
  | { kind: "resizing"; col: number; width: number }
  | { kind: "rowDragging"; row: number; ref: RowRef; over: { item: number; edge: Edge } | null }
  | { kind: "columnDragging"; col: number; over: number | null };

export type RowSelection = {
  ids: ReadonlySet<string>;
  // The row a Shift+click or Shift+X extends from.
  anchor: HeldRow | null;
};

export type GridState = {
  mode: GridMode;
  selection: GridSelection | null;
  // The rows at the selection's two ends.
  ends: { anchor: RowRef | undefined; focus: RowRef | undefined };
  rows: RowSelection;
  order: RowOrder;
  columns: ColumnOrder;
  size: GridSize;
};

export type GridEvent =
  | { type: "select"; selection: GridSelection | null }
  | { type: "pointerDown"; cell: Cell; shift: boolean }
  | { type: "pointerOver"; cell: Cell }
  | { type: "pointerUp" }
  | { type: "startEdit"; cell?: Cell; initialText?: string }
  | { type: "endEdit" }
  | { type: "startFill" }
  | { type: "fillOver"; cell: Cell }
  | { type: "endFill" }
  | { type: "startResize"; col: number; width: number }
  | { type: "resize"; width: number }
  | { type: "endResize" }
  | { type: "startRowDrag"; row: number }
  | { type: "rowDragOver"; item: number; edge: Edge }
  | { type: "startColumnDrag"; col: number }
  | { type: "columnDragOver"; col: number }
  | { type: "endDrag" }
  | { type: "cancel" }
  | { type: "escape" }
  | { type: "setRows"; ids: ReadonlySet<string>; anchor?: number | null }
  | { type: "layout"; order: RowOrder; columns: ColumnOrder };

export const IDLE: GridMode = Object.freeze({ kind: "idle" });

const NO_ROWS: RowSelection = Object.freeze({ ids: new Set<string>(), anchor: null });

const NO_ENDS: GridState["ends"] = Object.freeze({ anchor: undefined, focus: undefined });

export function initialGridState(order: RowOrder = [], columns: ColumnOrder = []): GridState {
  return {
    mode: IDLE,
    selection: null,
    ends: NO_ENDS,
    rows: NO_ROWS,
    order,
    columns,
    size: { rows: order.length, cols: columns.length },
  };
}

function withSelection(state: GridState, selection: GridSelection | null): GridState {
  if (sameSelection(state.selection, selection)) return state;
  const ends = selection
    ? { anchor: state.order[selection.anchor.row], focus: state.order[selection.focus.row] }
    : NO_ENDS;
  return { ...state, selection, ends };
}

function withMode(state: GridState, mode: GridMode): GridState {
  return state.mode === mode ? state : { ...state, mode };
}

const sameRow = (a: RowRef, b: RowRef) => a.id === b.id && a.group === b.group;

// Where a held row is in `order`, or null when it is gone. A page that left its group is found in
// another one. A row whose place is not loaded keeps it: nothing says it moved.
function follow(held: HeldRow, order: RowOrder): HeldRow | null {
  const { row, ref } = held;
  const here = order[row];
  const inside = row < order.length;
  if (!ref) return inside ? { row, ref: here } : null;
  if (here && sameRow(here, ref)) return held;
  let at = order.findIndex((r) => r !== undefined && sameRow(r, ref));
  if (at === -1 && inside && !here) return held;
  if (at === -1) at = order.findIndex((r) => r?.id === ref.id);
  return at === -1 ? null : { row: at, ref: order[at] };
}

// Whether rows [top, bottom] are the same ones `shift` further on (as far as both are loaded).
function sameRows(before: RowOrder, after: RowOrder, { top, bottom }: Rect, shift = 0): boolean {
  if (bottom + shift >= after.length) return false;
  for (let row = top; row <= bottom; row++) {
    const was = before[row];
    const is = after[row + shift];
    if (was && is && !sameRow(was, is)) return false;
  }
  return true;
}

// The selection stays on its rows. A range that other rows came into, or that lost some, is only
// its active cell again.
function followSelection(
  { selection, ends, order: before }: GridState,
  order: RowOrder,
): Pick<GridState, "selection" | "ends"> {
  const focus = selection && follow({ row: selection.focus.row, ref: ends.focus }, order);
  if (!focus) return { selection: null, ends: NO_ENDS };
  const anchor = follow({ row: selection.anchor.row, ref: ends.anchor }, order);
  const at = (held: HeldRow, cell: Cell): Cell => ({ row: held.row, col: cell.col });
  const shift = focus.row - selection.focus.row;
  const whole =
    anchor !== null &&
    anchor.row - selection.anchor.row === shift &&
    sameRows(before, order, rectOf(selection), shift);
  const active = at(focus, selection.focus);
  const next = whole ? { anchor: at(anchor, selection.anchor), focus: active } : single(active);
  return {
    selection: sameSelection(next, selection) ? selection : next,
    ends: { anchor: whole ? anchor.ref : focus.ref, focus: focus.ref },
  };
}

function followMode({ mode, order: before }: GridState, order: RowOrder): GridMode {
  switch (mode.kind) {
    case "editing": {
      const held = follow({ row: mode.cell.row, ref: mode.ref }, order);
      const ref = held && order[held.row];
      if (!ref) return IDLE;
      if (held.row === mode.cell.row && sameRow(ref, mode.ref)) return mode;
      return { ...mode, ref, cell: { ...mode.cell, row: held.row } };
    }
    case "rowDragging": {
      const held = follow(mode, order);
      if (!held?.ref) return IDLE;
      return held.row === mode.row && sameRow(held.ref, mode.ref)
        ? mode
        : { ...mode, row: held.row, ref: held.ref };
    }
    case "filling": {
      const { source, target } = mode;
      const isKept =
        sameRows(before, order, source) && (!target || sameRows(before, order, target));
      return isKept ? mode : IDLE;
    }
    default:
      return mode;
  }
}

const sameColumns = (a: ColumnOrder, b: ColumnOrder) =>
  a === b || (a.length === b.length && a.every((id, i) => id === b[i]));

// The state with its cells on the columns they were on. A range that other columns came into, or that
// lost some, is only its active cell again; so is one whose column is gone, on the column there now.
function withColumns(state: GridState, columns: ColumnOrder): GridState {
  if (sameColumns(state.columns, columns)) return state;
  const at = (col: number) => columns.indexOf(state.columns[col] ?? "");
  const isKept = ({ left, right }: Rect, shift = 0) => {
    for (let col = left; col <= right; col++) if (at(col) !== col + shift) return false;
    return true;
  };
  const modeOf = (mode: GridMode): GridMode => {
    switch (mode.kind) {
      case "editing": {
        const col = at(mode.cell.col);
        return col === -1 ? IDLE : { ...mode, cell: { ...mode.cell, col } };
      }
      case "filling":
        return isKept(mode.source) && (!mode.target || isKept(mode.target)) ? mode : IDLE;
      case "resizing":
      case "columnDragging":
        return at(mode.col) === mode.col ? mode : IDLE;
      default:
        return mode;
    }
  };
  const next = {
    ...state,
    mode: modeOf(state.mode),
    columns,
    size: { ...state.size, cols: columns.length },
  };
  const { selection, ends } = state;
  if (!selection) return next;
  if (columns.length === 0) return { ...next, selection: null, ends: NO_ENDS };
  const { anchor, focus } = selection;
  const col = at(focus.col);
  if (col !== -1 && isKept(rectOf(selection), col - focus.col)) {
    const moved = { ...anchor, col: anchor.col + col - focus.col };
    return { ...next, selection: { anchor: moved, focus: { ...focus, col } } };
  }
  const active = { ...focus, col: col === -1 ? Math.min(focus.col, columns.length - 1) : col };
  return { ...next, selection: single(active), ends: { anchor: ends.focus, focus: ends.focus } };
}

export function reduce(state: GridState, event: GridEvent): GridState {
  const { mode } = state;
  switch (event.type) {
    case "select":
      if (mode.kind === "editing") return state;
      return withSelection(state, event.selection);
    case "pointerDown": {
      if (mode.kind !== "idle") return state;
      const selection =
        event.shift && state.selection
          ? { anchor: state.selection.anchor, focus: event.cell }
          : single(event.cell);
      return { ...withSelection(state, selection), mode: { kind: "selecting" } };
    }
    case "pointerOver":
      if (mode.kind === "selecting" && state.selection)
        return withSelection(state, { anchor: state.selection.anchor, focus: event.cell });
      if (mode.kind === "filling") {
        const target = fillTarget(mode.source, event.cell);
        const same =
          target === mode.target ||
          (target &&
            mode.target &&
            target.top === mode.target.top &&
            target.bottom === mode.target.bottom &&
            target.left === mode.target.left &&
            target.right === mode.target.right);
        return same ? state : withMode(state, { ...mode, target });
      }
      return state;
    case "pointerUp":
      return mode.kind === "selecting" ? withMode(state, IDLE) : state;
    case "startEdit": {
      if (mode.kind !== "idle" && mode.kind !== "selecting") return state;
      const cell = event.cell ?? state.selection?.focus;
      const ref = cell && state.order[cell.row];
      const column = cell && state.columns[cell.col];
      if (!ref || column === undefined) return state;
      return {
        ...(event.cell ? withSelection(state, single(cell)) : state),
        mode: {
          kind: "editing",
          cell,
          ref,
          column,
          ...(event.initialText !== undefined ? { initialText: event.initialText } : {}),
        },
      };
    }
    case "endEdit":
      return mode.kind === "editing" ? withMode(state, IDLE) : state;
    case "startFill":
      if (mode.kind !== "idle" || !state.selection) return state;
      return withMode(state, { kind: "filling", source: rectOf(state.selection), target: null });
    case "fillOver":
      return reduce(state, { type: "pointerOver", cell: event.cell });
    case "endFill": {
      if (mode.kind !== "filling") return state;
      const { source, target } = mode;
      // The selection grows to what was filled.
      const selection = target
        ? {
            anchor: {
              row: Math.min(source.top, target.top),
              col: Math.min(source.left, target.left),
            },
            focus: {
              row: Math.max(source.bottom, target.bottom),
              col: Math.max(source.right, target.right),
            },
          }
        : state.selection;
      return { ...withSelection(state, selection), mode: IDLE };
    }
    case "startResize":
      if (mode.kind !== "idle") return state;
      return withMode(state, { kind: "resizing", col: event.col, width: event.width });
    case "resize":
      if (mode.kind !== "resizing" || mode.width === event.width) return state;
      return withMode(state, { ...mode, width: event.width });
    case "endResize":
      return mode.kind === "resizing" ? withMode(state, IDLE) : state;
    case "startRowDrag": {
      const ref = state.order[event.row];
      if (mode.kind !== "idle" || !ref) return state;
      return withMode(state, { kind: "rowDragging", row: event.row, ref, over: null });
    }
    case "rowDragOver":
      if (mode.kind !== "rowDragging") return state;
      if (mode.over?.item === event.item && mode.over.edge === event.edge) return state;
      return withMode(state, { ...mode, over: { item: event.item, edge: event.edge } });
    case "startColumnDrag":
      if (mode.kind !== "idle") return state;
      return withMode(state, { kind: "columnDragging", col: event.col, over: null });
    case "columnDragOver":
      if (mode.kind !== "columnDragging" || mode.over === event.col) return state;
      return withMode(state, { ...mode, over: event.col });
    case "endDrag":
      return mode.kind === "rowDragging" || mode.kind === "columnDragging"
        ? withMode(state, IDLE)
        : state;
    case "cancel":
      return withMode(state, IDLE);
    case "escape": {
      // One thing at a time: a gesture, then a range, then the picked rows, then the active cell.
      if (mode.kind !== "idle") return withMode(state, IDLE);
      const { selection } = state;
      if (selection && !sameSelection(selection, single(selection.focus)))
        return withSelection(state, single(selection.focus));
      if (state.rows.ids.size > 0) return { ...state, rows: NO_ROWS };
      return withSelection(state, null);
    }
    case "setRows": {
      const anchor =
        event.anchor === undefined || event.anchor === state.rows.anchor?.row
          ? state.rows.anchor
          : event.anchor === null
            ? null
            : { row: event.anchor, ref: state.order[event.anchor] };
      if (event.ids === state.rows.ids && anchor === state.rows.anchor) return state;
      return {
        ...state,
        rows: event.ids.size === 0 && anchor === null ? NO_ROWS : { ids: event.ids, anchor },
      };
    }
    case "layout": {
      const { order } = event;
      const moved = withColumns(state, event.columns);
      if (order === state.order) return moved;
      const anchor = state.rows.anchor && follow(state.rows.anchor, order);
      return {
        ...moved,
        mode: followMode(moved, order),
        ...followSelection(moved, order),
        rows: anchor === state.rows.anchor ? state.rows : { ...state.rows, anchor },
        order,
        size: { ...moved.size, rows: order.length },
      };
    }
  }
}

// Row selection helpers (Linear-style: X toggles the highlighted row, Shift extends from the
// anchor, Cmd/Ctrl+A picks every row).
export function toggledRows(
  picked: ReadonlySet<string>,
  ids: readonly string[],
  extend: boolean,
): ReadonlySet<string> {
  const next = new Set(picked);
  const adding = extend || !ids.every((id) => next.has(id));
  for (const id of ids) {
    if (adding) next.add(id);
    else next.delete(id);
  }
  return next;
}

// Selectors for subscribers that show one part of the state.
export const selectRows = (state: GridState) => state.rows;
export const selectMode = (state: GridState) => state.mode;
export const selectSelection = (state: GridState) => state.selection;
export const isEditing = (state: GridState) => state.mode.kind === "editing";
