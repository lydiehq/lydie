// Two people's texts side by side in one line, in everything a line can be in.
import { afterEach, beforeAll, expect, it } from "bun:test";

import { Editor } from "@tiptap/core";
import { TextSelection } from "@tiptap/pm/state";
import * as Y from "yjs";

import { createLydieExtensions, loadCollaboration } from "./index";

const cleanups: (() => void)[] = [];
beforeAll(() => loadCollaboration());
afterEach(() => {
  for (const undo of cleanups.splice(0)) undo();
});

const ROUNDS = Number(process.env.ROUNDS ?? 70);

type Json = { type: string; attrs?: Record<string, unknown>; content?: Json[]; text?: string };
const line = (text = ""): Json => ({
  type: "paragraph",
  content: text ? [{ type: "text", text }] : [],
});
const cell = (...content: Json[]): Json => ({ type: "tableCell", content });

// Each with the shared line and one more.
const HOLDERS: Record<string, (shared: Json, other: Json) => Json[]> = {
  "the page": (shared, other) => [shared, other],
  "a list": (shared, other) => [
    {
      type: "bulletList",
      content: [shared, other].map((item) => ({ type: "listItem", content: [item] })),
    },
  ],
  "a task": (shared, other) => [
    {
      type: "taskList",
      content: [shared, other].map((item) => ({ type: "taskItem", content: [item] })),
    },
  ],
  "a callout": (shared, other) => [
    { type: "callout", attrs: { kind: "note" }, content: [shared, other] },
  ],
  "a quote": (shared, other) => [{ type: "blockquote", content: [shared, other] }],
  "a table": (shared, other) => [
    {
      type: "table",
      content: [
        { type: "tableRow", content: [cell(shared), cell(other)] },
        { type: "tableRow", content: [cell(line("c")), cell(line("d"))] },
      ],
    },
  ],
  "a list in a quote in a callout": (shared, other) => [
    {
      type: "callout",
      attrs: { kind: "note" },
      content: [
        {
          type: "blockquote",
          content: [
            { type: "bulletList", content: [{ type: "listItem", content: [shared, other] }] },
          ],
        },
      ],
    },
  ],
};

function editorOn(document: Y.Doc) {
  const editor = new Editor({
    element: globalThis.document.createElement("div"),
    extensions: createLydieExtensions({ collaboration: { document } }),
  });
  cleanups.push(() => editor.destroy());
  return editor;
}

// Everyone's editor on one page.
function people(count: number, content: Json[]) {
  const start = new Y.Doc();
  const author = editorOn(start);
  author.commands.setContent({ type: "doc", content });
  const docs = Array.from({ length: count }, () => {
    const doc = new Y.Doc();
    Y.applyUpdate(doc, Y.encodeStateAsUpdate(start));
    return doc;
  });
  const editors = docs.map(editorOn);
  const send = (from: number, to: number) =>
    Y.applyUpdate(
      docs[to]!,
      Y.encodeStateAsUpdate(docs[from]!, Y.encodeStateVector(docs[to]!)),
      "other",
    );
  return { docs, editors, send };
}

// As a mouse does: only in lines.
function select(editor: Editor, anchor: number, head = anchor) {
  const { doc, tr } = editor.state;
  editor.view.dispatch(
    tr.setSelection(TextSelection.between(doc.resolve(anchor), doc.resolve(head))),
  );
  return editor;
}
const type = (editor: Editor, text: string) =>
  editor.view.dispatch(editor.state.tr.insertText(text));
// What someone who opens the page now sees.
const opened = (doc: Y.Doc) => {
  const copy = new Y.Doc();
  Y.applyUpdate(copy, Y.encodeStateAsUpdate(doc));
  return editorOn(copy).state.doc;
};
function emptyLine(editor: Editor): number {
  let found = -1;
  editor.state.doc.descendants((node, pos) => {
    if (found < 0 && node.isTextblock && node.childCount === 0) found = pos + 1;
  });
  return found;
}

it.each(Object.keys(HOLDERS))(
  "a letter typed in a line of two texts in %s stays when someone else's change comes",
  (name) => {
    const { docs, editors, send } = people(2, [...HOLDERS[name]!(line(), line("b")), line("end")]);
    const [me, them] = editors as [Editor, Editor];
    for (const [editor, text] of [
      [me, "mine"],
      [them, "theirs"],
    ] as const) {
      editor.commands.setTextSelection(emptyLine(editor));
      type(editor, text);
    }
    send(0, 1);
    send(1, 0);
    type(me, "X");
    expect(me.state.doc.textContent).toContain("mineX");

    // Elsewhere on the page.
    them.commands.setTextSelection(them.state.doc.content.size - 3);
    type(them, "z");
    send(1, 0);
    expect(opened(docs[0]!).textContent).toContain("mineX");
    expect(me.state.doc.textContent).toContain("mineX");

    // And nothing that is done next takes it away for everyone.
    type(me, "Y");
    send(0, 1);
    expect(them.state.doc.textContent).toContain("mineXY");
    expect(me.state.doc.toJSON()).toEqual(opened(docs[0]!).toJSON());
    expect(them.state.doc.toJSON()).toEqual(me.state.doc.toJSON());
  },
);

// Letters, Return, Backspace, bold and new blocks by three people, with what they send late: each sees at every
// moment what someone who opens their page would.
it("three people on lines they share, in everything a line can be in", () => {
  let seed = Number(process.env.SEED ?? 11);
  const random = (below: number) => {
    seed = (seed + 0x6d2b79f5) | 0;
    let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) % below;
  };
  const names = Object.keys(HOLDERS);
  const hasSeam = (type: Y.XmlFragment): boolean =>
    type
      .toArray()
      .some((child) =>
        child instanceof Y.XmlText
          ? child.nextSibling instanceof Y.XmlText
          : child instanceof Y.XmlElement && hasSeam(child),
      );
  let shared = 0;
  for (let round = 0; round < ROUNDS; round++) {
    const holder = HOLDERS[names[round % names.length]!]!;
    const { docs, editors, send } = people(3, [...holder(line(), line()), line("end"), line()]);
    const log: string[] = [];
    for (let step = 0; step < 16; step++) {
      const who = random(3);
      const editor = editors[who]!;
      const { size } = editor.state.doc.content;
      const act = random(12);
      log.push(`${who}:${act}`);
      if (act < 3) send((who + 1 + random(2)) % 3, who);
      else if (act < 8) {
        const empty = step < 4 ? emptyLine(editor) : -1;
        if (empty > 0) editor.commands.setTextSelection(empty);
        else if (random(3) === 0) select(editor, 1 + random(size));
        type(editor, "xyz"[random(3)]!);
      } else if (act === 8) editor.commands.keyboardShortcut("Enter");
      else if (act === 9) editor.commands.keyboardShortcut("Backspace");
      else if (act === 10) select(editor, 1 + random(size), 1 + random(size)).commands.toggleBold();
      else editor.commands.keyboardShortcut(random(2) ? "Tab" : "Shift-Tab");
      if (!hasSeam(docs[who]!.getXmlFragment("default"))) continue;
      shared++;
      expect(editor.state.doc.toJSON(), `${round}: ${log.join(" ")}`).toEqual(
        opened(docs[who]!).toJSON(),
      );
    }
    for (let pass = 0; pass < 2; pass++)
      for (const [from, to] of [
        [0, 1],
        [1, 2],
        [2, 0],
      ] as const)
        send(from, to);
    for (const editor of editors)
      expect(editor.state.doc.toJSON(), `${round}: ${log.join(" ")}, all sent`).toEqual(
        opened(docs[0]!).toJSON(),
      );
  }
  expect(shared).toBeGreaterThan(ROUNDS);
}, 60_000);
