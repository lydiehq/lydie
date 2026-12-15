import { afterEach, describe, expect, it } from "bun:test";

import { Editor } from "@tiptap/core";
import type { JSONContent } from "@tiptap/core";
import type { Node as ProseMirrorNode } from "@tiptap/pm/model";
import { EditorState, NodeSelection } from "@tiptap/pm/state";
import type { DecorationSet } from "@tiptap/pm/view";

import { getLydieSchema } from "../schema";
import {
  COLUMN_RESIZE_STEP,
  COLUMN_RESIZE_STEP_LARGE,
  columnsStacked,
  columnWidths,
  setColumnsStacked,
  widthDecorations,
} from "./column-resize";
import { createLydieExtensions } from "./index";

let editor: Editor | undefined;
let host: HTMLElement | undefined;

afterEach(() => {
  editor?.destroy();
  editor = undefined;
  host?.remove();
  host = undefined;
});

const p = (value: string): JSONContent => ({
  type: "paragraph",
  content: [{ type: "text", text: value }],
});
const column = (value: string, width: number | null = null): JSONContent => ({
  type: "column",
  attrs: { width },
  content: [p(value)],
});
const row = (...columns: JSONContent[]): JSONContent => ({ type: "columnList", content: columns });

// Mounted in the document, so focus moves as in a browser.
function createEditor(...columns: JSONContent[]) {
  host = document.createElement("div");
  document.body.append(host);
  editor = new Editor({
    element: host,
    extensions: createLydieExtensions(),
    content: { type: "doc", content: [p("before"), row(...columns)] },
  });
  return editor;
}

const rowPos = (target: Editor) => target.state.doc.child(0).nodeSize;
const widths = (target: Editor) => {
  const node = target.state.doc.nodeAt(rowPos(target))!;
  return Array.from({ length: node.childCount }, (_, i) => node.child(i).attrs.width);
};
const bar = () => host!.querySelector<HTMLElement>(".lydie-column-resize");

// Focus comes after the selection and through the DOM: `view.focus()` reads the selection back
// from happy-dom, which has no range around a node and so makes it a text selection.
function selectRow(target: Editor) {
  target.view.dispatch(
    target.state.tr.setSelection(NodeSelection.create(target.state.doc, rowPos(target))),
  );
  target.view.dom.focus();
}

// A real keydown on `el`, through the DOM like a key press.
function press(el: Element, key: string, init: KeyboardEventInit = {}) {
  const event = new KeyboardEvent("keydown", { key, bubbles: true, cancelable: true, ...init });
  el.dispatchEvent(event);
  return event.defaultPrevented;
}

describe("column resize from the keyboard", () => {
  it("Tab on a selected row focuses its first gap as a separator", () => {
    const target = createEditor(column("a"), column("b"), column("c"));
    selectRow(target);
    expect(press(target.view.dom, "Tab")).toBe(true);
    const handle = bar()!;
    expect(document.activeElement).toBe(handle);
    expect(handle.hidden).toBe(false);
    expect(handle.getAttribute("role")).toBe("separator");
    expect(handle.getAttribute("aria-orientation")).toBe("vertical");
    expect(handle.getAttribute("aria-label")).toBe("Resize columns 1 and 2");
    expect(handle.getAttribute("aria-valuenow")).toBe("33");
    expect(handle.getAttribute("aria-valuemin")).toBe("10");
    expect(handle.getAttribute("aria-valuemax")).toBe("57");
    // Not in the page's tab order: it is reached from the row.
    expect(handle.tabIndex).toBe(-1);
    expect(widths(target)).toEqual([null, null, null]);
  });

  it("leaves Tab to the editor when the caret is in text", () => {
    const target = createEditor(column("a"), column("b"));
    target.commands.focus("end");
    press(target.view.dom, "Tab");
    expect(document.activeElement).not.toBe(bar());
  });

  it("steps with the arrow keys, further with Shift, and writes once when focus leaves", () => {
    const target = createEditor(column("a"), column("b"));
    selectRow(target);
    press(target.view.dom, "Tab");
    const handle = bar()!;
    expect(press(handle, "ArrowRight")).toBe(true);
    expect(handle.getAttribute("aria-valuenow")).toBe(String(50 + COLUMN_RESIZE_STEP));
    press(handle, "ArrowRight", { shiftKey: true });
    expect(handle.getAttribute("aria-valuenow")).toBe(
      String(50 + COLUMN_RESIZE_STEP + COLUMN_RESIZE_STEP_LARGE),
    );
    press(handle, "ArrowLeft");
    const left = 50 + COLUMN_RESIZE_STEP_LARGE;
    expect(handle.getAttribute("aria-valuenow")).toBe(String(left));
    // A preview: drawn, not yet in the document.
    expect(widths(target)).toEqual([null, null]);
    const first = target.view.dom.querySelector<HTMLElement>('[data-type="column"]')!;
    expect(first.style.flexGrow).toBe(String(left));

    expect(press(handle, "Escape")).toBe(true);
    expect(widths(target)).toEqual([left, 100 - left]);
    expect(target.view.hasFocus()).toBe(true);
    expect(handle.hidden).toBe(true);
    // The caret is back in the text, at the end of the column left of the gap.
    const { $from } = target.state.selection;
    expect($from.parent.textContent).toBe("a");
    expect($from.parentOffset).toBe(1);

    // The whole run is one undo step.
    target.commands.undo();
    expect(widths(target)).toEqual([null, null]);
  });

  it("stops at the minimum width; Home and End go to it", () => {
    const target = createEditor(column("a"), column("b"));
    selectRow(target);
    press(target.view.dom, "Tab");
    const handle = bar()!;
    press(handle, "End");
    expect(handle.getAttribute("aria-valuenow")).toBe("90");
    press(handle, "ArrowRight", { shiftKey: true });
    expect(handle.getAttribute("aria-valuenow")).toBe("90");
    press(handle, "Home");
    expect(handle.getAttribute("aria-valuenow")).toBe("10");
    press(handle, "Escape");
    expect(widths(target)).toEqual([10, 90]);
  });

  it("Tab moves through the gaps and then back into the text", () => {
    const target = createEditor(column("a", 20), column("b", 30), column("c", 50));
    selectRow(target);
    press(target.view.dom, "Tab");
    const handle = bar()!;
    press(handle, "ArrowLeft");
    press(handle, "Tab");
    expect(document.activeElement).toBe(handle);
    expect(handle.getAttribute("aria-label")).toBe("Resize columns 2 and 3");
    press(handle, "ArrowRight");
    // Still one run: nothing written yet.
    expect(widths(target)).toEqual([20, 30, 50]);
    press(handle, "Tab");
    expect(target.view.hasFocus()).toBe(true);
    expect(target.state.selection.$from.parent.textContent).toBe("c");
    expect(widths(target)).toEqual([18, 34, 48]);
    target.commands.undo();
    expect(widths(target)).toEqual([20, 30, 50]);
  });

  it("writes nothing for a run that ends where it started", () => {
    const target = createEditor(column("a"), column("b"));
    selectRow(target);
    press(target.view.dom, "Tab");
    const handle = bar()!;
    press(handle, "ArrowRight");
    press(handle, "ArrowLeft");
    const before = target.state.doc;
    press(handle, "Escape");
    expect(target.state.doc.eq(before)).toBe(true);
  });

  it("does nothing in a read-only editor", () => {
    const target = createEditor(column("a"), column("b"));
    selectRow(target);
    target.setEditable(false);
    press(target.view.dom, "Tab");
    expect(document.activeElement).not.toBe(bar());
  });
});

// A pointer on `el`; happy-dom has no layout, so the columns get boxes of their own.
function pointer(el: Element, type: string, clientX: number) {
  el.dispatchEvent(
    new PointerEvent(type, { bubbles: true, cancelable: true, button: 0, pointerId: 1, clientX }),
  );
}
function giveColumnsWidth(width: number) {
  for (const el of host!.querySelectorAll<HTMLElement>('[data-type="column"]'))
    el.getBoundingClientRect = () => new DOMRect(0, 0, width, 20);
}

describe("column resize with the pointer", () => {
  it("a press on a keyboard-focused bar ends the keyboard run", () => {
    const target = createEditor(column("a"), column("b"));
    selectRow(target);
    press(target.view.dom, "Tab");
    const handle = bar()!;
    press(handle, "ArrowRight");
    pointer(handle, "pointerdown", 100);
    expect(widths(target)).toEqual([50 + COLUMN_RESIZE_STEP, 50 - COLUMN_RESIZE_STEP]);
    pointer(handle, "pointerup", 100);
    // No longer a keyboard run: arrows do nothing, and leaving writes nothing more.
    expect(press(handle, "ArrowRight")).toBe(false);
    handle.blur();
    expect(widths(target)).toEqual([50 + COLUMN_RESIZE_STEP, 50 - COLUMN_RESIZE_STEP]);
  });

  it("a drag the editor turns read-only during writes nothing", async () => {
    const target = createEditor(column("a"), column("b"));
    giveColumnsWidth(200);
    selectRow(target);
    press(target.view.dom, "Tab");
    const handle = bar()!;
    pointer(handle, "pointerdown", 100);
    pointer(handle, "pointermove", 140);
    expect(target.view.dom.querySelector<HTMLElement>('[data-type="column"]')!.style.flexGrow).toBe(
      "60",
    );
    target.setEditable(false);
    await Promise.resolve();
    pointer(handle, "pointerup", 140);
    expect(widths(target)).toEqual([null, null]);
    expect(handle.hidden).toBe(true);
  });
});

describe("stacked columns (a narrow editor)", () => {
  let observed: (() => void)[] = [];
  let restore: (() => void) | undefined;
  afterEach(() => {
    restore?.();
    restore = undefined;
    observed = [];
  });

  // Stands in for ResizeObserver, which happy-dom never calls back: the test calls it.
  function fakeResizeObserver() {
    const original = globalThis.ResizeObserver;
    globalThis.ResizeObserver = class {
      constructor(callback: () => void) {
        observed.push(callback);
      }
      observe() {}
      unobserve() {}
      disconnect() {}
    } as unknown as typeof ResizeObserver;
    restore = () => (globalThis.ResizeObserver = original);
  }

  it("stacks below 40rem of its own width, and says so on the root", () => {
    fakeResizeObserver();
    const target = createEditor(column("a"), column("b"));
    let width = 500;
    Object.defineProperty(target.view.dom, "clientWidth", { get: () => width });
    for (const callback of observed) callback();
    expect(columnsStacked(target.state)).toBe(true);
    expect(target.view.dom.getAttribute("data-columns")).toBe("stacked");
    width = 800;
    for (const callback of observed) callback();
    expect(columnsStacked(target.state)).toBe(false);
    expect(target.view.dom.hasAttribute("data-columns")).toBe(false);
  });

  it("offers no resize bar, and Tab leaves the selected row alone", () => {
    const target = createEditor(column("a"), column("b"));
    setColumnsStacked(target.view, true);
    selectRow(target);
    const before = target.state.doc;
    expect(press(target.view.dom, "Tab")).toBe(true);
    expect(document.activeElement).not.toBe(bar());
    expect(target.state.doc.eq(before)).toBe(true);
  });

  it("drops a keyboard run when the row stacks under the bar", async () => {
    const target = createEditor(column("a"), column("b"));
    selectRow(target);
    press(target.view.dom, "Tab");
    press(bar()!, "ArrowRight");
    setColumnsStacked(target.view, true);
    await Promise.resolve();
    expect(bar()!.hidden).toBe(true);
    expect(target.view.hasFocus()).toBe(true);
    expect(widths(target)).toEqual([null, null]);
  });
});

describe("column width decorations", () => {
  it("an edit draws what a full pass would, after random edits and previews", () => {
    const schema = getLydieSchema();
    const plugin = columnWidths();
    const paragraph = (text: string) => schema.nodes.paragraph!.create(null, schema.text(text));
    const row = (widths: (number | null)[]) =>
      schema.nodes.columnList!.create(
        null,
        widths.map((width, i) => schema.nodes.column!.create({ width }, paragraph(`Column ${i}`))),
      );
    let state = EditorState.create({
      doc: schema.nodes.doc!.create(null, [
        paragraph("Before"),
        row([40, null]),
        paragraph("Between"),
        row([null, null, 20]),
      ]),
      plugins: [plugin],
    });
    let seed = 7;
    const next = () => {
      seed = (seed * 1103515245 + 12345) & 0x7fffffff;
      return seed / 0x7fffffff;
    };
    const drawn = (set: DecorationSet) =>
      set
        .find()
        .map(
          (d) =>
            `${d.from}-${d.to}:${JSON.stringify((d as unknown as { type: { attrs: object } }).type.attrs)}`,
        );
    for (let step = 0; step < 120; step++) {
      const rows: { node: ProseMirrorNode; pos: number }[] = [];
      const columns: number[] = [];
      const text: number[] = [];
      state.doc.descendants((node, pos) => {
        if (node.type.name === "columnList") rows.push({ node, pos });
        if (node.type.name === "column") columns.push(pos);
        if (node.isTextblock) text.push(pos + 1);
        return true;
      });
      const pick = <T>(items: T[]) => items[Math.floor(next() * items.length)]!;
      const tr = state.tr;
      const kind = Math.floor(next() * 6);
      if (kind === 0 && columns.length)
        tr.setNodeAttribute(pick(columns), "width", pick([null, 25, 50]));
      else if (kind === 1) tr.insert(pick([0, state.doc.content.size]), row([null, 30]));
      else if (kind === 2 && rows.length) {
        // A drag's preview of one row, then its end.
        const r = pick(rows);
        tr.setMeta(plugin, {
          pos: r.pos,
          shares: Array.from({ length: r.node.childCount }, (_, i) => 10 + i),
        });
      } else if (kind === 3) tr.setMeta(plugin, null);
      else if (kind === 4 && columns.length > 2) {
        const pos = pick(columns);
        const node = state.doc.nodeAt(pos)!;
        const $pos = state.doc.resolve(pos);
        if ($pos.parent.childCount > 1) tr.delete(pos, pos + node.nodeSize);
        else tr.insertText("x", pick(text));
      } else tr.insertText("x", pick(text));
      state = state.apply(tr);
      const value = plugin.getState(state) as { decorations: DecorationSet; preview: never };
      expect(drawn(value.decorations)).toEqual(drawn(widthDecorations(state.doc, value.preview)));
    }
  });
});
