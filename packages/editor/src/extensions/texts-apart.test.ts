// Two people who begin to type in the same empty line leave a text each in it, side by side.
import { afterEach, beforeAll, expect, it, spyOn } from "bun:test";

import { Editor } from "@tiptap/core";
import * as Y from "yjs";

import { createLydieExtensions, loadCollaboration } from "./index";

const cleanups: (() => void)[] = [];
beforeAll(() => loadCollaboration());
afterEach(() => {
  for (const undo of cleanups.splice(0)) undo();
});

type Json = { type: string; attrs?: object; content?: Json[]; text?: string };
const line = (text = ""): Json => ({
  type: "paragraph",
  content: text ? [{ type: "text", text }] : [],
});

function editorOn(document: Y.Doc) {
  const editor = new Editor({
    element: globalThis.document.createElement("div"),
    extensions: createLydieExtensions({ collaboration: { document } }),
  });
  cleanups.push(() => editor.destroy());
  return editor;
}

// An editor each on one page. Whose text comes first in a line goes by the ids.
function people(ids: readonly number[], content: Json[]) {
  const start = new Y.Doc();
  editorOn(start).commands.setContent({ type: "doc", content });
  const docs = ids.map((id) => {
    const doc = new Y.Doc();
    doc.clientID = id;
    Y.applyUpdate(doc, Y.encodeStateAsUpdate(start));
    return doc;
  });
  const send = (from: number, to: number) =>
    Y.applyUpdate(
      docs[to]!,
      Y.encodeStateAsUpdate(docs[from]!, Y.encodeStateVector(docs[to]!)),
      "other",
    );
  const sendAll = () => {
    for (let pass = 0; pass < 2; pass++)
      for (let from = 0; from < docs.length; from++) send(from, (from + 1) % docs.length);
  };
  return { docs, editors: docs.map(editorOn), send, sendAll };
}

const type = ({ view }: Editor, text: string) => view.dispatch(view.state.tr.insertText(text));
// At the end of the first block that says it.
function caretAfter(editor: Editor, text: string) {
  let at = -1;
  editor.state.doc.descendants((node, pos) => {
    const found = node.isTextblock ? node.textContent.indexOf(text) : -1;
    if (at < 0 && found >= 0) at = pos + 1 + found + text.length;
  });
  editor.commands.setTextSelection(at);
}
const opened = (doc: Y.Doc) => {
  const copy = new Y.Doc();
  Y.applyUpdate(copy, Y.encodeStateAsUpdate(doc));
  return editorOn(copy).state.doc;
};
const times = (text: string, part: string) => text.split(part).length - 1;

const ORDERS = [
  [1, 2, 3],
  [1, 3, 2],
  [2, 1, 3],
  [2, 3, 1],
  [3, 1, 2],
  [3, 2, 1],
];

it.each(ORDERS)(
  "what someone offline adds to their words stays when the others meet in the line (%d, %d, %d)",
  (...ids) => {
    for (const writes of [0, 1, 2]) {
      const { docs, editors, send, sendAll } = people(ids, [line(), line("end")]);
      const [one, two, offline] = editors as [Editor, Editor, Editor];
      type(one, "AAA");
      type(two, "BBB");
      send(1, 2);
      caretAfter(offline, "BBB");
      type(offline, "CCC");
      send(0, 1);
      send(1, 0);
      if (writes !== 1) type(one, "x");
      if (writes !== 0) type(two, "y");
      sendAll();
      const said = opened(docs[0]!).textContent;
      for (const words of ["AAA", "BBB", "CCC", "end"].concat(writes === 2 ? ["x", "y"] : []))
        expect(times(said, words), said).toBe(1);
      for (const editor of editors) expect(editor.state.doc.textContent).toBe(said);
    }
  },
);

const HOLDERS: Record<string, (...lines: Json[]) => Json> = {
  "a list": (...lines) => ({
    type: "bulletList",
    content: lines.map((item) => ({ type: "listItem", content: [item] })),
  }),
  "a quote": (...content) => ({ type: "blockquote", content }),
  "a callout": (...content) => ({ type: "callout", attrs: { kind: "note" }, content }),
  "a table": (...lines) => ({
    type: "table",
    content: [
      {
        type: "tableRow",
        content: lines.map((content) => ({ type: "tableCell", content: [content] })),
      },
    ],
  }),
};

it.each(["the page", ...Object.keys(HOLDERS)])("two people write on in a line of %s", (name) => {
  const lines = [line(), line("b")];
  const { docs, editors, sendAll } = people(
    [1, 2],
    [...(HOLDERS[name] ? [HOLDERS[name](...lines)] : lines), line("end")],
  );
  const [me, them] = editors as [Editor, Editor];
  for (const [editor, text] of [
    [me, "mine"],
    [them, "theirs"],
  ] as const) {
    caretAfter(editor, "");
    type(editor, text);
  }
  sendAll();
  // Where each left off, and while the page changes elsewhere.
  type(me, "1");
  caretAfter(them, "end");
  type(them, "!");
  sendAll();
  type(me, "2");
  caretAfter(them, "theirs");
  type(them, "3");
  sendAll();
  const said = me.state.doc.textContent;
  expect(said).toContain("mine12");
  expect(said).toContain("theirs3");
  expect(said).toContain("end!");
  for (const { state } of editors) expect(state.doc.toJSON()).toEqual(opened(docs[0]!).toJSON());

  // The line taken apart, with both texts in it.
  caretAfter(me, "mi");
  me.commands.keyboardShortcut("Enter");
  sendAll();
  for (const { state } of editors) {
    expect(state.doc.textContent).toBe(said);
    expect(state.doc.toJSON()).toEqual(opened(docs[0]!).toJSON());
  }
});

it("a line of two texts made bold keeps what its writers type meanwhile", () => {
  const { docs, editors, sendAll } = people([1, 2], [line(), line("end")]);
  const [me, them] = editors as [Editor, Editor];
  type(me, "mine");
  type(them, "theirs");
  sendAll();
  me.chain().selectAll().toggleBold().run();
  caretAfter(them, "the");
  type(them, "X");
  sendAll();
  expect(me.state.doc.textContent).toBe("minetheXirsend");
  expect(them.state.doc.toJSON()).toEqual(me.state.doc.toJSON());
  expect(opened(docs[0]!).textContent).toBe("minetheXirsend");
  expect(me.getHTML()).toContain("<strong>minethe");
  me.chain().selectAll().toggleBold().run();
  sendAll();
  expect(them.getHTML()).not.toContain("<strong>");
});

it.each([false, true])(
  "a line of two texts with a link, then marked, is there once (and a line comes in elsewhere: %p)",
  (isMore) => {
    const errors = spyOn(console, "error");
    const { docs, editors, sendAll } = people([1, 2], [line(), line("end")]);
    const [me, them] = editors as [Editor, Editor];
    type(me, "mine");
    type(them, "theirs");
    sendAll();
    const mark = (from: number, name: string, attrs?: object) =>
      me.state.tr.addMark(from, 11, me.schema.marks[name]!.create(attrs));
    me.view.dispatch(mark(4, "link", { href: "https://lydie.co" }));
    // Begins before the link: the two texts have the marks in another order.
    const tr = mark(3, "highlight");
    if (isMore) tr.insert(tr.doc.content.size, me.schema.nodes.paragraph!.create());
    me.view.dispatch(tr);
    sendAll();
    expect(opened(docs[0]!).firstChild!.textContent).toBe("minetheirs");
    expect(them.state.doc.firstChild!.toJSON()).toEqual(me.state.doc.firstChild!.toJSON());
    expect(errors).not.toHaveBeenCalled();
    errors.mockRestore();
  },
);
