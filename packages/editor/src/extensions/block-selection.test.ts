import { afterEach, describe, expect, it } from "bun:test";

import { runCommand } from "@lydie/plume-web";
import { Editor, isMacOS } from "@tiptap/core";
import type { JSONContent } from "@tiptap/core";
import { NodeSelection } from "@tiptap/pm/state";

import { BlockSelection } from "./block-selection";
import { createLydieExtensions } from "./index";
import { blocksInArea } from "./marquee";

let editor: Editor | undefined;

afterEach(() => {
  editor?.destroy();
  editor = undefined;
});

const p = (value: string): JSONContent => ({
  type: "paragraph",
  content: [{ type: "text", text: value }],
});
const item = (value: string, ...children: JSONContent[]): JSONContent => ({
  type: "listItem",
  content: [p(value), ...children],
});
const bullets = (...content: JSONContent[]): JSONContent => ({ type: "bulletList", content });

function createEditor(...content: JSONContent[]) {
  editor = new Editor({ extensions: createLydieExtensions(), content: { type: "doc", content } });
  return editor;
}

// The paragraph whose text is `value`, or the list item it is the line of.
function find(target: Editor, value: string, type: "paragraph" | "listItem" = "paragraph") {
  let found = -1;
  target.state.doc.descendants((node, pos) => {
    if (found < 0 && node.isTextblock && node.textContent === value) found = pos;
    return found < 0;
  });
  if (found < 0) throw new Error(`no block "${value}"`);
  return type === "listItem" ? found - 1 : found;
}

function selectBlock(target: Editor, pos: number) {
  const { view } = target;
  const size = view.state.doc.nodeAt(pos)!.nodeSize;
  view.dispatch(view.state.tr.setSelection(BlockSelection.create(view.state.doc, pos, pos + size)));
}

function press(target: Editor, key: string, shiftKey = false) {
  const event = new KeyboardEvent("keydown", { key, shiftKey, bubbles: true, cancelable: true });
  const { view } = target;
  return view.someProp("handleKeyDown", (f) => f(view, event)) ?? false;
}

// The text of each selected block.
function selected(target: Editor) {
  const { selection } = target.state;
  if (!(selection instanceof BlockSelection)) return null;
  const texts: string[] = [];
  const parent = selection.$from.parent;
  for (let i = selection.$from.index(), pos = selection.from; pos < selection.to; i++) {
    texts.push(parent.child(i).textContent);
    pos += parent.child(i).nodeSize;
  }
  return texts;
}

const content = (target: Editor) => target.getJSON().content as unknown;

describe("selected blocks and the keyboard", () => {
  it("Shift with the arrows grows the selection from its anchor, then shrinks it back", () => {
    const e = createEditor(p("A"), p("B"), p("C"), p("D"));
    selectBlock(e, find(e, "B"));
    press(e, "ArrowDown", true);
    press(e, "ArrowDown", true);
    expect(selected(e)).toEqual(["B", "C", "D"]);
    press(e, "ArrowUp", true);
    expect(selected(e)).toEqual(["B", "C"]);
    press(e, "ArrowUp", true);
    press(e, "ArrowUp", true);
    expect(selected(e)).toEqual(["A", "B"]);
  });

  it("a Shift-click reaches back and forth from the anchor block, over whole items", () => {
    const e = createEditor(p("A"), bullets(item("B"), item("C")), p("D"));
    const clicked = (value: string) => {
      runCommand(e.view, "extendBlocks", { pos: find(e, value) + 1 });
      return selected(e);
    };
    e.view.dispatch(
      e.state.tr.setSelection(NodeSelection.create(e.state.doc, find(e, "B", "listItem"))),
    );
    expect(clicked("C")).toEqual(["B", "C"]);
    expect(clicked("A")).toEqual(["A", "BC"]);
    expect(e.state.selection).toMatchObject({ backward: true });
  });

  it("grows past the end of a list by taking the list as a whole", () => {
    const e = createEditor(p("A"), bullets(item("One"), item("Two")), p("B"));
    selectBlock(e, find(e, "Two", "listItem"));
    press(e, "ArrowDown", true);
    expect(selected(e)).toEqual(["OneTwo", "B"]);
  });

  it("grows from a block selected with Escape", () => {
    const e = createEditor(p("A"), p("B"));
    e.view.dispatch(e.state.tr.setSelection(NodeSelection.create(e.state.doc, find(e, "A"))));
    press(e, "ArrowDown", true);
    expect(selected(e)).toEqual(["A", "B"]);
  });

  it("Backspace removes the blocks, and a list all of whose items went", () => {
    const e = createEditor(p("A"), bullets(item("One"), item("Two")), p("B"));
    const { doc } = e.state;
    const from = find(e, "One", "listItem");
    const to = find(e, "Two", "listItem") + doc.nodeAt(find(e, "Two", "listItem"))!.nodeSize;
    e.view.dispatch(e.state.tr.setSelection(BlockSelection.create(doc, from, to)));
    press(e, "Backspace");
    expect(content(e)).toEqual([p("A"), p("B")]);
  });

  // Each of these would put the typed text in place of the selected blocks.
  it.each(["x", "Enter", "Tab"])("%s never replaces the blocks", (key) => {
    const e = createEditor(p("A"), p("B"), p("C"));
    const { doc } = e.state;
    e.view.dispatch(e.state.tr.setSelection(BlockSelection.create(doc, 0, find(e, "C"))));
    const { view } = e;
    if (key === "x") {
      const { from, to } = view.state.selection;
      const handled = view.someProp("handleTextInput", (f) =>
        f(view, from, to, key, () => view.state.tr.insertText(key, from, to)),
      );
      expect(handled).toBe(true);
    } else {
      expect(press(e, key)).toBe(true);
    }
    expect(content(e)).toEqual([p("A"), p("B"), p("C")]);
  });

  it("Mod-d and Mod-Shift-ArrowDown act on the blocks and keep them selected as blocks", () => {
    const e = createEditor(p("A"), p("B"), p("C"));
    e.view.dispatch(e.state.tr.setSelection(BlockSelection.create(e.state.doc, 0, find(e, "C"))));
    const mod = { [isMacOS() ? "metaKey" : "ctrlKey"]: true };
    const key = (init: KeyboardEventInit) =>
      e.view.someProp("handleKeyDown", (f) => f(e.view, new KeyboardEvent("keydown", init)));
    key({ key: "d", ...mod });
    expect(content(e)).toEqual([p("A"), p("B"), p("A"), p("B"), p("C")]);
    expect(selected(e)).toEqual(["A", "B"]);
    key({ key: "ArrowDown", shiftKey: true, ...mod });
    expect(content(e)).toEqual([p("A"), p("B"), p("C"), p("A"), p("B")]);
    expect(selected(e)).toEqual(["A", "B"]);
  });

  it("Tab nests selected list items, which stay selected", () => {
    const e = createEditor(bullets(item("One"), item("Two"), item("Three")));
    const from = find(e, "Two", "listItem");
    const to =
      find(e, "Three", "listItem") + e.state.doc.nodeAt(find(e, "Three", "listItem"))!.nodeSize;
    e.view.dispatch(e.state.tr.setSelection(BlockSelection.create(e.state.doc, from, to)));
    expect(press(e, "Tab")).toBe(true);
    expect(content(e)).toEqual([
      bullets(item("One", bullets(item("Two"), item("Three")))),
      { type: "paragraph" },
    ]);
    expect(selected(e)).toEqual(["Two", "Three"]);
  });

  it("stays on its blocks through an edit above them, and survives undo", () => {
    const e = createEditor(p("A"), p("B"), p("C"));
    const { doc } = e.state;
    e.view.dispatch(
      e.state.tr.setSelection(BlockSelection.create(doc, find(e, "B"), doc.content.size)),
    );
    e.view.dispatch(e.state.tr.insertText("more ", 1));
    expect(selected(e)).toEqual(["B", "C"]);
    press(e, "Backspace");
    e.commands.undo();
    expect(content(e)).toEqual([p("more A"), p("B"), p("C")]);
  });
});

describe("the blocks an area touches", () => {
  const INDENT = 24;
  const ROW = 40;

  // No layout in happy-dom: every line of text gets a row (40 tall), a container spans its
  // children, and a list item's text starts one indent right of its list.
  function layOut(target: Editor) {
    const { view } = target;
    let row = 0;
    const place = (pos: number, left: number): { top: number; bottom: number } => {
      const node = view.state.doc.nodeAt(pos)!;
      const dom = view.nodeDOM(pos) as HTMLElement;
      const own = node.type.name === "listItem" ? left + INDENT : left;
      let box: { top: number; bottom: number };
      if (node.isTextblock) {
        box = { top: row * ROW, bottom: (row + 1) * ROW };
        row += 1;
      } else {
        const boxes: { top: number; bottom: number }[] = [];
        node.forEach((_child, offset) => boxes.push(place(pos + 1 + offset, own)));
        box = { top: boxes[0]!.top, bottom: boxes.at(-1)!.bottom };
      }
      dom.getBoundingClientRect = () => new DOMRect(own, box.top, 400, box.bottom - box.top);
      return box;
    };
    view.state.doc.forEach((_node, pos) => place(pos, 100));
  }

  // Rows `from` to `to`, across the page.
  const rows = (from: number, to: number) => ({
    left: 0,
    right: 600,
    top: from * ROW + 10,
    bottom: to * ROW + 30,
  });

  function texts(target: Editor, range: { from: number; to: number } | null) {
    if (!range) return null;
    const out: string[] = [];
    target.state.doc.nodesBetween(range.from, range.to, (node, pos) => {
      if (pos < range.from) return true;
      out.push(node.textContent);
      return false;
    });
    return out;
  }

  const page = () => {
    const e = createEditor(
      p("A"),
      bullets(item("One", bullets(item("Inner"), item("Deep"))), item("Two")),
      p("B"),
    );
    layOut(e);
    return e;
  };

  it.each([
    ["blocks of the page", rows(0, 0), ["A"]],
    ["a list that is one of several blocks, whole", rows(0, 1), ["A", "OneInnerDeepTwo"]],
    ["items of a single list", rows(3, 4), ["OneInnerDeep", "Two"]],
    ["an item by its own line", rows(1, 2), ["OneInnerDeep"]],
    ["nested items when only they are touched", rows(2, 3), ["Inner", "Deep"]],
  ])("takes %s", (_name, area, expected) => {
    const e = page();
    expect(texts(e, blocksInArea(e.view, area))).toEqual(expected);
  });

  it("takes nothing beside the blocks", () => {
    const e = page();
    expect(blocksInArea(e.view, { left: 0, right: 90, top: 0, bottom: 400 })).toBeNull();
  });
});
