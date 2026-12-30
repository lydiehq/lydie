import { describe, expect, test } from "bun:test";

import { createGeometry } from "./geometry.ts";
import { isTypingKey, keyCommand } from "./keys.ts";
import type { KeyInput } from "./keys.ts";
import { initialGridState, reduce, toggledRows } from "./machine.ts";
import type { GridState, RowOrder } from "./machine.ts";
import { single } from "./selection.ts";
import { createGridStore } from "./store.ts";

const rows = (...ids: string[]): RowOrder => ids.map((id) => ({ id, group: null }));
const TEN = rows("r0", "r1", "r2", "r3", "r4", "r5", "r6", "r7", "r8", "r9");
const ABCD = ["a", "b", "c", "d"];
const base = (): GridState => initialGridState(TEN, ABCD);
const layout = (state: GridState, order: RowOrder) =>
  reduce(state, { type: "layout", order, columns: ABCD });
const withColumns = (state: GridState, ...columns: string[]) =>
  reduce(state, { type: "layout", order: state.order, columns });

describe("state machine", () => {
  test("pointer selection: down, drag over, up", () => {
    let s = reduce(base(), { type: "pointerDown", cell: { row: 1, col: 1 }, shift: false });
    expect(s.mode.kind).toBe("selecting");
    s = reduce(s, { type: "pointerOver", cell: { row: 3, col: 2 } });
    expect(s.selection).toEqual({ anchor: { row: 1, col: 1 }, focus: { row: 3, col: 2 } });
    s = reduce(s, { type: "pointerUp" });
    expect(s.mode.kind).toBe("idle");
    // Shift+click extends from the anchor.
    s = reduce(s, { type: "pointerDown", cell: { row: 5, col: 0 }, shift: true });
    expect(s.selection!.anchor).toEqual({ row: 1, col: 1 });
  });

  test("editing blocks other gestures until it ends", () => {
    let s = reduce(base(), { type: "select", selection: single({ row: 2, col: 1 }) });
    s = reduce(s, { type: "startEdit", initialText: "a" });
    expect(s.mode).toMatchObject({
      kind: "editing",
      cell: { row: 2, col: 1 },
      initialText: "a",
    });
    expect(reduce(s, { type: "startFill" })).toBe(s);
    expect(reduce(s, { type: "select", selection: single({ row: 0, col: 0 }) })).toBe(s);
    s = reduce(s, { type: "endEdit" });
    expect(s.mode.kind).toBe("idle");
  });

  test("what is held stays on its columns when they move", () => {
    const at = (row: number, col: number) => single({ row, col });
    const editing = reduce(base(), { type: "startEdit", cell: { row: 2, col: 1 } });
    const moved = withColumns(editing, "a", "c", "d", "b");
    expect(moved.mode).toMatchObject({ kind: "editing", cell: { row: 2, col: 3 }, column: "b" });
    expect(moved.selection).toEqual(at(2, 3));
    // Hidden, there is nothing to edit; the cell now there is the active one.
    const hidden = withColumns(editing, "a", "c", "d");
    expect(hidden.mode.kind).toBe("idle");
    expect(hidden.selection).toEqual(at(2, 1));

    const range = reduce(base(), {
      type: "select",
      selection: { anchor: { row: 1, col: 1 }, focus: { row: 3, col: 2 } },
    });
    expect(withColumns(range, "a", "new", "b", "c", "d").selection).toEqual({
      anchor: { row: 1, col: 2 },
      focus: { row: 3, col: 3 },
    });
    expect(withColumns(range, "a", "b", "new", "c", "d").selection).toEqual(at(3, 3));
    expect(withColumns(range, "a", "b", "c", "d")).toBe(range);
  });

  test("fill: the target follows the pointer; the selection grows to it", () => {
    let s = reduce(base(), {
      type: "select",
      selection: { anchor: { row: 1, col: 1 }, focus: { row: 2, col: 1 } },
    });
    s = reduce(s, { type: "startFill" });
    s = reduce(s, { type: "fillOver", cell: { row: 5, col: 1 } });
    expect(s.mode).toMatchObject({ kind: "filling", target: { top: 3, bottom: 5 } });
    const same = reduce(s, { type: "fillOver", cell: { row: 5, col: 0 } });
    expect(same).toBe(s);
    s = reduce(s, { type: "endFill" });
    expect(s.selection).toEqual({ anchor: { row: 1, col: 1 }, focus: { row: 5, col: 1 } });
  });

  test("resize and drags are modes of their own", () => {
    let s = reduce(base(), { type: "startResize", col: 2, width: 180 });
    s = reduce(s, { type: "resize", width: 220 });
    expect(s.mode).toEqual({ kind: "resizing", col: 2, width: 220 });
    s = reduce(s, { type: "endResize" });
    s = reduce(s, { type: "startRowDrag", row: 3 });
    s = reduce(s, { type: "rowDragOver", item: 6, edge: "after" });
    expect(s.mode).toMatchObject({
      kind: "rowDragging",
      row: 3,
      over: { item: 6, edge: "after" },
    });
    s = reduce(s, { type: "endDrag" });
    expect(s.mode.kind).toBe("idle");
  });

  test("Escape unwinds one thing at a time", () => {
    let s = reduce(base(), {
      type: "select",
      selection: { anchor: { row: 0, col: 0 }, focus: { row: 2, col: 2 } },
    });
    s = reduce(s, { type: "setRows", ids: new Set(["a"]), anchor: 0 });
    s = reduce(s, { type: "escape" });
    expect(s.selection).toEqual(single({ row: 2, col: 2 }));
    s = reduce(s, { type: "escape" });
    expect(s.rows.ids.size).toBe(0);
    s = reduce(s, { type: "escape" });
    expect(s.selection).toBeNull();
  });

  test("row picking toggles, Shift extends", () => {
    const picked = new Set(["a"]);
    expect([...toggledRows(picked, ["a"], false)]).toEqual([]);
    expect([...toggledRows(picked, ["b", "c"], true)]).toEqual(["a", "b", "c"]);
  });
});

describe("rows that move under the state", () => {
  test("an edit stays on its page when the rows reorder", () => {
    const s = layout(
      reduce(base(), { type: "startEdit", cell: { row: 0, col: 1 } }),
      rows("r2", "r1", "r0"),
    );
    expect(s.mode).toMatchObject({
      kind: "editing",
      ref: { id: "r0" },
      cell: { row: 2, col: 1 },
    });
    expect(s.selection).toEqual(single({ row: 2, col: 1 }));
  });

  test("an edit ends when its page is gone, and no other page is selected", () => {
    const s = layout(
      reduce(base(), { type: "startEdit", cell: { row: 1, col: 1 } }),
      rows("r0", "r2", "r3"),
    );
    expect(s.mode.kind).toBe("idle");
    expect(s.selection).toBeNull();
  });

  test("a page in several groups is followed in its own, and to another one it moved to", () => {
    const at = (id: string, group: string) => ({ id, group });
    const start = layout(base(), [at("a", "x"), at("b", "x"), at("a", "y")]);
    let s = reduce(start, { type: "startRowDrag", row: 2 });
    s = layout(s, [at("a", "x"), at("a", "y"), at("b", "y")]);
    expect(s.mode).toMatchObject({ row: 1, ref: at("a", "y") });
    s = layout(s, [at("b", "y"), at("a", "z")]);
    expect(s.mode).toMatchObject({ row: 1, ref: at("a", "z") });
    expect(layout(s, [at("b", "y")]).mode.kind).toBe("idle");
  });

  test("a range moves whole, and is only its active cell once other rows are in it", () => {
    const range = { anchor: { row: 1, col: 0 }, focus: { row: 3, col: 2 } };
    const s = reduce(base(), { type: "select", selection: range });
    expect(layout(s, rows("new", "r0", "r1", "r2", "r3")).selection).toEqual({
      anchor: { row: 2, col: 0 },
      focus: { row: 4, col: 2 },
    });
    expect(layout(s, rows("r0", "r1", "new", "r3")).selection).toEqual(single({ row: 3, col: 2 }));
  });

  test("a row scrolled out of the loaded rows is recognised when it loads again", () => {
    let s = reduce(base(), { type: "select", selection: single({ row: 1, col: 1 }) });
    s = layout(s, [undefined, undefined, undefined, ...TEN.slice(3)]);
    expect(s.selection).toEqual(single({ row: 1, col: 1 }));
    expect(layout(s, rows("r1", "r0", "r2")).selection).toEqual(single({ row: 0, col: 1 }));
  });

  test("Shift extends the picked rows from the same page", () => {
    const s = reduce(base(), { type: "setRows", ids: new Set(["r1"]), anchor: 1 });
    expect(layout(s, rows("r2", "r3", "r1")).rows.anchor?.row).toBe(2);
    expect(layout(s, rows("r2", "r3")).rows.anchor).toBeNull();
  });

  test("a fill ends when other rows come under it", () => {
    let s = reduce(base(), { type: "select", selection: single({ row: 1, col: 1 }) });
    s = reduce(s, { type: "startFill" });
    s = reduce(s, { type: "fillOver", cell: { row: 3, col: 1 } });
    expect(layout(s, rows("r5", "r1", "r2", "r3")).mode.kind).toBe("filling");
    expect(layout(s, rows("r0", "r1", "r3", "r2")).mode.kind).toBe("idle");
  });
});

describe("keys", () => {
  const key = (k: string, mods: Partial<KeyInput> = {}): KeyInput => ({
    key: k,
    shiftKey: false,
    metaKey: false,
    ctrlKey: false,
    altKey: false,
    ...mods,
  });
  const ctx = { page: 5, editable: (c: number) => c !== 3, checkbox: (c: number) => c === 2 };
  const at = (row: number, col: number) =>
    reduce(base(), { type: "select", selection: single({ row, col }) });

  test("typing keys start editing; shortcuts do not", () => {
    expect(isTypingKey(key("a"))).toBe(true);
    expect(isTypingKey(key("a", { metaKey: true }))).toBe(false);
    expect(keyCommand(key("7"), at(1, 1), ctx)).toEqual({ type: "edit", initialText: "7" });
    expect(keyCommand(key("7"), at(1, 3), ctx)).toBeNull();
    expect(keyCommand(key("7", { isComposing: true }), at(1, 1), ctx)).toBeNull();
  });

  test("navigation, editing, clearing, opening", () => {
    expect(keyCommand(key("ArrowDown"), at(1, 1), ctx)).toEqual({
      type: "select",
      selection: single({ row: 2, col: 1 }),
    });
    expect(keyCommand(key("Enter"), at(1, 1), ctx)).toEqual({ type: "edit" });
    expect(keyCommand(key("Enter"), at(1, 2), ctx)).toEqual({ type: "toggle" });
    expect(keyCommand(key("Enter", { metaKey: true }), at(1, 1), ctx)).toEqual({ type: "open" });
    expect(keyCommand(key("Delete"), at(1, 1), ctx)).toEqual({ type: "clear" });
    expect(keyCommand(key("z", { metaKey: true }), at(1, 1), ctx)).toBeNull();
    // No active cell yet: an arrow picks the first cell.
    expect(keyCommand(key("ArrowRight"), base(), ctx)).toEqual({
      type: "select",
      selection: single({ row: 0, col: 0 }),
    });
  });

  test("the Linear layer: X, Shift+X, Mod+A, Space, Shift+F", () => {
    expect(keyCommand(key("x"), at(1, 1), ctx)).toEqual({ type: "toggleRow", extend: false });
    expect(keyCommand(key("X", { shiftKey: true }), at(1, 1), ctx)).toEqual({
      type: "toggleRow",
      extend: true,
    });
    expect(keyCommand(key("a", { metaKey: true }), at(1, 1), ctx)).toEqual({
      type: "selectAllRows",
    });
    expect(keyCommand(key(" "), at(1, 1), ctx)).toEqual({ type: "peek" });
    expect(keyCommand(key(" "), at(1, 2), ctx)).toEqual({ type: "toggle" });
    expect(keyCommand(key("F", { shiftKey: true }), at(1, 1), ctx)).toEqual({ type: "filter" });
  });

  test("Mod+D / Mod+R fill down / right", () => {
    const range = reduce(base(), {
      type: "select",
      selection: { anchor: { row: 5, col: 2 }, focus: { row: 2, col: 1 } },
    });
    expect(keyCommand(key("d", { metaKey: true }), range, ctx)).toEqual({
      type: "fill",
      source: { top: 2, bottom: 2, left: 1, right: 2 },
      target: { top: 3, bottom: 5, left: 1, right: 2 },
    });
    expect(keyCommand(key("r", { ctrlKey: true }), range, ctx)).toEqual({
      type: "fill",
      source: { top: 2, bottom: 5, left: 1, right: 1 },
      target: { top: 2, bottom: 5, left: 2, right: 2 },
    });
    // Nothing to copy from: still the grid's key, so the browser does not bookmark or reload.
    expect(keyCommand(key("d", { metaKey: true }), at(0, 1), ctx)).toEqual({ type: "ignore" });
    expect(keyCommand(key("r", { metaKey: true }), at(3, 0), ctx)).toEqual({ type: "ignore" });
    // Other modifiers, and no selection, leave the keys alone.
    expect(keyCommand(key("D", { metaKey: true, shiftKey: true }), at(4, 1), ctx)).toBeNull();
    expect(keyCommand(key("r", { metaKey: true, altKey: true }), at(4, 1), ctx)).toBeNull();
    expect(keyCommand(key("d", { metaKey: true }), base(), ctx)).toBeNull();
    // Without Mod they type.
    expect(keyCommand(key("d"), at(4, 1), ctx)).toEqual({ type: "edit", initialText: "d" });
  });

  test("whole rows and columns from the keyboard", () => {
    const row = keyCommand(key(" ", { shiftKey: true }), at(4, 1), ctx);
    expect(row).toEqual({
      type: "select",
      selection: { anchor: { row: 4, col: 3 }, focus: { row: 4, col: 0 } },
    });
    const col = keyCommand(key(" ", { ctrlKey: true }), at(4, 1), ctx);
    expect(col).toEqual({
      type: "select",
      selection: { anchor: { row: 9, col: 1 }, focus: { row: 0, col: 1 } },
    });
  });
});

describe("store", () => {
  test("listeners run only on change; the window moves only when it must", () => {
    const store = createGridStore();
    let calls = 0;
    store.subscribe(() => calls++);
    const g = createGeometry({
      columnWidths: [200, 100],
      frozen: 1,
      rowHeight: 30,
      header: 30,
      footer: 30,
      leading: 40,
      trailing: 48,
      items: 100,
      rowToItem: Array.from({ length: 100 }, (_, i) => i),
    });
    const scroll = { top: 0, left: 0, width: 400, height: 360 };
    store.setLayout(
      g,
      Array.from({ length: 100 }, () => undefined),
      ["a", "b"],
      scroll,
    );
    expect(store.getState().size).toEqual({ rows: 100, cols: 2 });
    store.scrolled({ ...scroll, top: 31 });
    calls = 0;
    store.scrolled({ ...scroll, top: 59 });
    expect(calls).toBe(0);
    store.dispatch({ type: "pointerUp" });
    expect(calls).toBe(0);
    store.dispatch({ type: "select", selection: single({ row: 30, col: 1 }) });
    expect(calls).toBe(1);
    expect(store.revealTarget({ row: 30, col: 1 }, scroll)).toEqual({ top: 630, left: 0 });
    expect(store.revealTarget({ row: 0, col: 1 }, scroll)).toBeNull();
  });
});
