import { describe, expect, it } from "bun:test";

import type { JSONContent } from "@tiptap/core";
import type { Node as ProseMirrorNode } from "@tiptap/pm/model";
import { EditorState, NodeSelection, TextSelection } from "@tiptap/pm/state";

import { getLydieSchema } from "../schema";
import { addBlockAt } from "./add-block";
import { selectedBlocksAt } from "./drag-preview";

const schema = getLydieSchema();

const p = (value?: string): JSONContent =>
  value ? { type: "paragraph", content: [{ type: "text", text: value }] } : { type: "paragraph" };
const li = (...content: JSONContent[]): JSONContent => ({ type: "listItem", content });
const ul = (...items: JSONContent[]): JSONContent => ({ type: "bulletList", content: items });
const task = (value: string): JSONContent => ({
  type: "taskItem",
  attrs: { checked: true },
  content: [p(value)],
});
const toggle = (...content: JSONContent[]): JSONContent => ({
  type: "callout",
  attrs: { kind: "toggle", title: null, fold: "open" },
  content,
});

function stateOf(...content: JSONContent[]) {
  return EditorState.create({ schema, doc: schema.nodeFromJSON({ type: "doc", content }) });
}

// The position of the block whose text is `text` (its own textblock, or the item or toggle that
// holds it when `type` says so).
function posOf(doc: ProseMirrorNode, text: string, type = "paragraph") {
  let found = -1;
  doc.descendants((node, pos) => {
    if (found >= 0) return false;
    if (node.type.name === type && node.textContent.startsWith(text)) found = pos;
    return true;
  });
  if (found < 0) throw new Error(`no ${type} "${text}"`);
  return found;
}

// The document as nested block names and text, with the caret as `|`.
function outline(state: EditorState) {
  const lines: string[] = [];
  const { from } = state.selection;
  state.doc.descendants((node, pos, _parent) => {
    if (!node.isBlock) return false;
    const depth = state.doc.resolve(pos).depth;
    let text = node.isTextblock ? node.textContent : "";
    if (node.isTextblock && from >= pos + 1 && from <= pos + 1 + node.content.size) {
      const at = from - pos - 1;
      text = `${text.slice(0, at)}|${text.slice(at)}`;
    }
    lines.push(`${"  ".repeat(depth)}${node.type.name}${text ? ` ${text}` : ""}`);
    return !node.isTextblock;
  });
  return lines.join("\n");
}

describe("addBlockAt", () => {
  it("adds a paragraph below with `/` typed in it", () => {
    const state = stateOf(p("One"), p("Two"));
    const next = state.apply(addBlockAt(state, posOf(state.doc, "One"), "after")!);
    expect(outline(next)).toBe("paragraph One\nparagraph /|\nparagraph Two");
  });

  it("adds above with `before`", () => {
    const state = stateOf(
      p("One"),
      { type: "heading", attrs: { level: 2 }, content: [] },
      p("Two"),
    );
    const next = state.apply(addBlockAt(state, posOf(state.doc, "Two"), "before")!);
    expect(outline(next)).toBe("paragraph One\nheading\nparagraph /|\nparagraph Two");
  });

  it("opens the menu in an empty line instead of adding one", () => {
    const state = stateOf(p("One"), p(), p("Two"));
    const empty = state.doc.child(0).nodeSize;
    const next = state.apply(addBlockAt(state, empty, "after")!);
    expect(outline(next)).toBe("paragraph One\nparagraph /|\nparagraph Two");
  });

  it("adds an item of the same list, and an unchecked to-do", () => {
    const list = stateOf(ul(li(p("Apple")), li(p("Pear"))));
    const afterApple = list.apply(addBlockAt(list, posOf(list.doc, "Apple", "listItem"), "after")!);
    expect(outline(afterApple)).toBe(
      [
        "bulletList",
        "  listItem",
        "    paragraph Apple",
        "  listItem",
        "    paragraph /|",
        "  listItem",
        "    paragraph Pear",
      ].join("\n"),
    );

    const tasks = stateOf({ type: "taskList", content: [task("Done")] });
    const next = tasks.apply(addBlockAt(tasks, posOf(tasks.doc, "Done", "taskItem"), "after")!);
    expect(next.doc.firstChild!.childCount).toBe(2);
    expect(next.doc.firstChild!.child(1).attrs.checked).toBe(false);
    expect(next.doc.firstChild!.child(1).textContent).toBe("/");
  });

  it("adds a block after a toggle, not inside it", () => {
    const state = stateOf(toggle(p("Line"), p("Inside")), p("After"));
    const next = state.apply(addBlockAt(state, posOf(state.doc, "Line", "callout"), "after")!);
    expect(outline(next)).toBe(
      ["callout", "  paragraph Line", "  paragraph Inside", "paragraph /|", "paragraph After"].join(
        "\n",
      ),
    );
  });
});

describe("selectedBlocksAt", () => {
  const doc = stateOf(p("One"), p("Two"), ul(li(p("Apple")), li(p("Pear"))), p("Three")).doc;
  const text = (from: number, to: number) => TextSelection.create(doc, from, to);
  const one = posOf(doc, "One");
  const two = posOf(doc, "Two");
  const list = posOf(doc, "Apple", "bulletList");
  const three = posOf(doc, "Three");

  it("covers the sibling blocks of a selection across them, from the handle of any", () => {
    const selection = text(one + 2, two + 2);
    expect(selectedBlocksAt(doc, selection, one)).toEqual({ from: one, to: list, depth: 0 });
    expect(selectedBlocksAt(doc, selection, two)).toEqual({ from: one, to: list, depth: 0 });
  });

  it("includes a block the handle is inside of", () => {
    const selection = text(two + 2, three + 2);
    const apple = posOf(doc, "Apple", "listItem");
    expect(selectedBlocksAt(doc, selection, apple)).toEqual({
      from: two,
      to: doc.content.size,
      depth: 0,
    });
  });

  it("is nothing for a block outside the selection, one block, or a caret", () => {
    expect(selectedBlocksAt(doc, text(one + 2, two + 2), three)).toBeNull();
    expect(selectedBlocksAt(doc, text(one + 1, one + 3), one)).toBeNull();
    expect(selectedBlocksAt(doc, text(one + 2, one + 2), one)).toBeNull();
    expect(selectedBlocksAt(doc, NodeSelection.create(doc, two), two)).toBeNull();
  });

  it("leaves out the block a selection ends at the start of", () => {
    // A triple click on "One" selects up to the start of "Two".
    expect(selectedBlocksAt(doc, text(one + 1, two + 1), one)).toBeNull();
    expect(selectedBlocksAt(doc, text(one + 1, list + 3), one)).toEqual({
      from: one,
      to: list,
      depth: 0,
    });
  });
});
