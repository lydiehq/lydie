import { afterEach, describe, expect, it } from "bun:test";

import { Editor } from "@tiptap/core";
import type { JSONContent } from "@tiptap/core";
import { NodeSelection } from "@tiptap/pm/state";

import { createLydieExtensions } from "./index";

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
const numbers = (start: number, ...content: JSONContent[]): JSONContent => ({
  type: "orderedList",
  attrs: { start },
  content,
});

const INDENT = 24;
const LEFT = 100;
const ROW = 40;

// No layout in happy-dom: every line of text gets a row (40 tall, none apart) and a container
// spans its children. A list item's text starts one indent right of its list, whose left edge
// (its markers') is the text edge of the block around it.
function createEditor(...content: JSONContent[]) {
  editor = new Editor({ extensions: createLydieExtensions(), content: { type: "doc", content } });
  const { view } = editor;
  let row = 0;
  const layOut = (pos: number, left: number): { top: number; bottom: number } => {
    const node = view.state.doc.nodeAt(pos)!;
    const dom = view.nodeDOM(pos) as HTMLElement;
    const own = node.type.name === "listItem" ? left + INDENT : left;
    let box: { top: number; bottom: number };
    if (node.isTextblock) {
      box = { top: row * ROW, bottom: (row + 1) * ROW };
      row += 1;
    } else {
      const boxes: { top: number; bottom: number }[] = [];
      node.forEach((_child, offset) => boxes.push(layOut(pos + 1 + offset, own)));
      box = { top: boxes[0]!.top, bottom: boxes.at(-1)!.bottom };
    }
    dom.getBoundingClientRect = () => new DOMRect(own, box.top, 400, box.bottom - box.top);
    return box;
  };
  view.state.doc.forEach((_node, pos) => layOut(pos, LEFT));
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

// Drags the block at `pos` and lets go at `x`, on `row` a `part` of the way down it.
function drop(target: Editor, pos: number, x: number, row: number, part: number) {
  const { view } = target;
  view.dispatch(view.state.tr.setSelection(NodeSelection.create(view.state.doc, pos)));
  const slice = view.state.selection.content();
  view.dragging = { slice, move: true };
  // happy-dom's DragEvent drops the coordinates; handleDrop reads only these.
  const event = new MouseEvent("drop", { clientX: x, clientY: (row + part) * ROW }) as DragEvent;
  view.someProp("handleDrop", (f) => f(view, event, slice, true));
}

const content = (target: Editor) => target.getJSON().content as unknown;

describe("dropping blocks between blocks", () => {
  // ProseMirror's own choice took a one-line block's left half for "above", its right for "below".
  it("lands above or below a block by the half of it the pointer is over", () => {
    const above = createEditor(p("A"), p("B"), p("C"));
    drop(above, find(above, "C"), LEFT + 390, 0, 0.25);
    expect(content(above)).toEqual([p("C"), p("A"), p("B")]);
    above.destroy();

    const below = createEditor(p("A"), p("B"), p("C"));
    drop(below, find(below, "C"), LEFT - 60, 0, 0.75);
    expect(content(below)).toEqual([p("A"), p("C"), p("B")]);
  });

  it("splits a list around a block held at the list's own level", () => {
    const e = createEditor(numbers(1, item("One"), item("Two"), item("Three")), p("A"));
    drop(e, find(e, "A"), LEFT, 1, 0.75);
    expect(content(e)).toEqual([
      numbers(1, item("One"), item("Two")),
      p("A"),
      numbers(3, item("Three")),
      { type: "paragraph" },
    ]);
  });

  it("puts a block held further right under the item above", () => {
    const e = createEditor(bullets(item("One"), item("Two")), p("A"), p("Z"));
    drop(e, find(e, "A"), LEFT + INDENT, 0, 0.75);
    expect(content(e)).toEqual([bullets(item("One", p("A")), item("Two")), p("Z")]);
  });

  it("picks the level at the end of a nested list by how far right the item is held", () => {
    const start = () =>
      createEditor(
        bullets(item("One", bullets(item("Inner"))), item("Two"), item("Three")),
        p("Z"),
      );

    const outer = start();
    drop(outer, find(outer, "Three", "listItem"), LEFT, 1, 0.75);
    expect(content(outer)).toEqual([
      bullets(item("One", bullets(item("Inner"))), item("Three"), item("Two")),
      p("Z"),
    ]);
    outer.destroy();

    const inner = start();
    drop(inner, find(inner, "Three", "listItem"), LEFT + INDENT, 1, 0.75);
    expect(content(inner)).toEqual([
      bullets(item("One", bullets(item("Inner"), item("Three"))), item("Two")),
      p("Z"),
    ]);
    inner.destroy();

    const under = start();
    drop(under, find(under, "Three", "listItem"), LEFT + 2 * INDENT, 1, 0.75);
    expect(content(under)).toEqual([
      bullets(item("One", bullets(item("Inner", bullets(item("Three"))))), item("Two")),
      p("Z"),
    ]);
  });

  it("keeps a list item's kind outside its list, and removes the list it was all of", () => {
    const e = createEditor(p("A"), p("B"), numbers(1, item("One")), p("Z"));
    drop(e, find(e, "One", "listItem"), LEFT, 0, 0.75);
    expect(content(e)).toEqual([p("A"), numbers(1, item("One")), p("B"), p("Z")]);
  });

  it("moves nothing when the blocks are let go over themselves", () => {
    const e = createEditor(p("A"), bullets(item("One", p("Child"))), p("Z"));
    drop(e, find(e, "One", "listItem"), LEFT + INDENT, 2, 0.75);
    expect(content(e)).toEqual([p("A"), bullets(item("One", p("Child"))), p("Z")]);
  });
});
