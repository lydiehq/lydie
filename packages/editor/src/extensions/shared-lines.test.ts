// Two people's texts side by side in one line, in everything a line can be in.
import { afterEach, beforeAll, expect, it, spyOn } from "bun:test";

import { Editor } from "@tiptap/core";
import { NodeSelection, TextSelection } from "@tiptap/pm/state";
import { ySyncPluginKey } from "@tiptap/y-tiptap";
import * as Y from "yjs";

import { createLydieExtensions, loadCollaboration } from "./index";
import type { Fit } from "./shared-content";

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

function editorOn(document: Y.Doc, onFit?: (fit: Fit) => void) {
  const editor = new Editor({
    element: globalThis.document.createElement("div"),
    extensions: createLydieExtensions({ collaboration: { document, onFit } }),
  });
  cleanups.push(() => editor.destroy());
  return editor;
}

// Everyone's editor on one page.
function people(count: number, content: Json[], onFit?: (fit: Fit) => void) {
  const start = new Y.Doc();
  const author = editorOn(start);
  author.commands.setContent({ type: "doc", content });
  const docs = Array.from({ length: count }, (_, index) => {
    const doc = new Y.Doc();
    // Which of two texts is first goes by it, and a seed is to find again what it found.
    doc.clientID = index + 1;
    Y.applyUpdate(doc, Y.encodeStateAsUpdate(start));
    return doc;
  });
  // Only the first says so.
  const editors = docs.map((doc, index) => editorOn(doc, index ? undefined : onFit));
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

// Without the marks on a line break, which y-tiptap does not write.
const shown = (doc: Editor["state"]["doc"]) =>
  JSON.parse(JSON.stringify(doc), (_, value: Json & { marks?: unknown }) => {
    if (value?.type === "hardBreak") delete value.marks;
    return value;
  }) as Json;

// The innermost of the first block's containers, as an app that deletes what it does not know leaves it.
function empty(doc: Y.Doc, random: (below: number) => number) {
  if (random(3)) return;
  let holder = doc.getXmlFragment("default").get(0);
  while (holder instanceof Y.XmlElement && holder.nodeName !== "paragraph") {
    const inner = holder.length ? holder.get(random(holder.length)) : null;
    if (!(inner instanceof Y.XmlElement) || inner.nodeName === "paragraph") {
      if (/^(blockquote|callout)$/.test(holder.nodeName)) holder.delete(0, holder.length);
      return;
    }
    holder = inner;
  }
}

// Letters, Return, line breaks, Backspace, bold, undo and new blocks by three people, and what is around a line
// emptied by an app that does not keep one there, with what they send late: each sees at every moment what someone
// who opens their page would, and nothing had to be caught (`safely`).
it(
  "three people on lines they share, in everything a line can be in",
  async () => {
    const said = spyOn(console, "error").mockImplementation(() => {});
    cleanups.push(() => said.mockRestore());
    let seed = Number(process.env.SEED ?? 5);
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
        const act = random(14);
        log.push(`${who}:${act}`);
        if (act < 3) send((who + 1 + random(2)) % 3, who);
        else if (act < 8) {
          const bare = step < 4 || random(4) === 0 ? emptyLine(editor) : -1;
          if (bare > 0) editor.commands.setTextSelection(bare);
          else if (random(3) === 0) select(editor, 1 + random(size));
          if (random(4) === 0) editor.commands.keyboardShortcut("Shift-Enter");
          type(editor, "xyz"[random(3)]!);
        } else if (act === 8) editor.commands.keyboardShortcut("Enter");
        else if (act === 9) editor.commands.keyboardShortcut("Backspace");
        else if (act === 10)
          select(editor, 1 + random(size), 1 + random(size)).commands.toggleBold();
        else if (act === 11) editor.commands.keyboardShortcut(random(2) ? "Tab" : "Shift-Tab");
        else if (act === 12) editor.commands.undo();
        else empty(docs[who]!, random);
        expect(said.mock.calls, `${round}: ${log.join(" ")}`).toEqual([]);
        if (hasSeam(docs[who]!.getXmlFragment("default"))) shared++;
        expect(shown(editor.state.doc), `${round}: ${log.join(" ")}`).toEqual(
          shown(opened(docs[who]!)),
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
        expect(shown(editor.state.doc), `${round}: ${log.join(" ")}, all sent`).toEqual(
          shown(opened(docs[0]!)),
        );
      // But for the first, which is the console's: thousands of rounds of open editors are gigabytes. The timers
      // they leave hold them until it is their turn.
      for (const undo of cleanups.splice(1)) undo();
      await Bun.sleep(0);
    }
    expect(shared).toBeGreaterThan(ROUNDS / 2);
  },
  Math.max(60_000, ROUNDS * 500),
);

const BREAK: Json = { type: "hardBreak" };

it("a caret after a line break in a line of two texts stays when someone else's change comes", () => {
  const { docs, editors, send } = people(2, [line(), line("end")]);
  const [me, them] = editors as [Editor, Editor];
  for (const [editor, text] of [
    [me, "mine"],
    [them, "theirs"],
  ] as const) {
    editor.commands.setTextSelection(1);
    editor.commands.insertContent([{ type: "text", text }, BREAK, { type: "text", text: "." }]);
  }
  send(0, 1);
  send(1, 0);
  type(me, "X");
  const at = me.state.selection.head;
  them.commands.setTextSelection(them.state.doc.content.size - 1);
  type(them, "!");
  send(1, 0);
  expect(me.state.selection.head).toBe(at);
  type(me, "Y");
  send(0, 1);
  expect(them.state.doc.textContent).toContain("XY");
  expect(me.state.doc.toJSON()).toEqual(opened(docs[1]!).toJSON());
});

it("what is typed in the line shown in an emptied quote is sent, and undone", () => {
  const { docs, editors, send } = people(2, [
    { type: "blockquote", content: [line("one")] },
    line("end"),
  ]);
  const [me, them] = editors as [Editor, Editor];
  docs[1]!.transact(() => {
    const quote = docs[1]!.getXmlFragment("default").get(0) as Y.XmlElement;
    quote.delete(0, quote.length);
  });
  send(1, 0);
  me.commands.setTextSelection(2);
  type(me, "a");
  type(me, "b");
  send(0, 1);
  expect(them.state.doc.child(0).textContent).toBe("ab");
  me.commands.undo();
  type(me, "c");
  send(0, 1);
  expect(them.state.doc.toJSON()).toEqual(me.state.doc.toJSON());
  expect(them.state.doc.textContent).toContain("c");
});

it("undo after typing in the line shown in an emptied quote puts the caret back in it", () => {
  const { docs, editors, send } = people(2, [
    { type: "blockquote", content: [line("one")] },
    line(),
    line("end"),
  ]);
  const [me, them] = editors as [Editor, Editor];
  const said = spyOn(console, "error").mockImplementation(() => {});
  cleanups.push(() => said.mockRestore());
  // The first thing they ever write: a place counted back from it is below zero.
  them.commands.setTextSelection(emptyLine(them));
  type(them, "theirs");
  docs[1]!.transact(() => {
    const quote = docs[1]!.getXmlFragment("default").get(0) as Y.XmlElement;
    quote.delete(0, quote.length);
  });
  send(1, 0);
  me.commands.setTextSelection(2);
  type(me, "a");
  me.commands.undo();
  expect(said.mock.calls).toEqual([]);
  expect(me.state.selection.head).toBe(2);
  type(me, "b");
  send(0, 1);
  expect(them.state.doc.child(0).textContent).toBe("b");
  expect(them.state.doc.toJSON()).toEqual(me.state.doc.toJSON());
});

it("the line shown in an emptied quote stays selected as a block when someone else's change comes", () => {
  const said = spyOn(console, "error").mockImplementation(() => {});
  cleanups.push(() => said.mockRestore());
  const { docs, editors, send } = people(2, [
    { type: "blockquote", content: [line("one")] },
    line(),
    line("end"),
  ]);
  const [me, them] = editors as [Editor, Editor];
  them.commands.setTextSelection(emptyLine(them));
  type(them, "theirs");
  docs[1]!.transact(() => {
    const quote = docs[1]!.getXmlFragment("default").get(0) as Y.XmlElement;
    quote.delete(0, quote.length);
  });
  send(1, 0);
  me.commands.setNodeSelection(1);
  type(them, "!");
  send(1, 0);
  expect(said.mock.calls).toEqual([]);
  expect(me.state.selection).toBeInstanceOf(NodeSelection);
  expect(me.state.selection.from).toBe(1);
  expect(me.state.doc.toJSON()).toEqual(opened(docs[1]!).toJSON());
});

it("a caret in a deep list does not hold the editor up when its line goes", () => {
  let list = line("mine");
  for (let level = 0; level < 12; level++)
    list = {
      type: "bulletList",
      content: [{ type: "listItem", content: level ? [line(`level ${level}`), list] : [list] }],
    };
  const { docs, editors, send } = people(2, [list, line("end")]);
  const [me] = editors as [Editor, Editor];
  let at = 0;
  me.state.doc.descendants((node, pos) => {
    if (node.text === "mine") at = pos + 2;
  });
  me.commands.setTextSelection(at);
  docs[1]!.transact(() => {
    let holder = docs[1]!.getXmlFragment("default").get(0) as Y.XmlElement;
    while (holder.toString().includes("<bulletlist>"))
      holder = holder.get(holder.length - 1) as Y.XmlElement;
    holder.delete(0, holder.length);
  });
  const start = performance.now();
  send(1, 0);
  expect(performance.now() - start).toBeLessThan(1000);
  expect(me.state.doc.toJSON()).toEqual(opened(docs[1]!).toJSON());
}, 120_000);

type Mapping = { get(type: unknown): unknown };
const mappingOf = (editor: Editor) =>
  ySyncPluginKey.getState(editor.state)!.binding.mapping as unknown as Mapping;

// Everything the binding does in a change looks up what is mapped: the lookup throws at the first, the second,
// ... time, until a change is through without it.
it.each(["once", "from there on"])(
  "an error %s in the middle of a change loses nothing",
  (how) => {
    const said = spyOn(console, "error").mockImplementation(() => {});
    cleanups.push(() => said.mockRestore());
    const ACTS: Record<string, (me: Editor, send: () => void) => void> = {
      "a letter": (me) => type(me, "M"),
      Return: (me) => me.commands.keyboardShortcut("Enter"),
      "someone's change": (_, send) => send(),
      undo: (me) => me.commands.undo(),
    };
    for (const [name, act] of Object.entries(ACTS)) {
      for (let nth = 1, isOver = false; !isOver; nth++) {
        const { docs, editors, send } = people(2, [
          { type: "blockquote", content: [line(), line("b")] },
          line("end"),
        ]);
        const [me, them] = editors as [Editor, Editor];
        for (const editor of editors) {
          editor.commands.setTextSelection(emptyLine(editor));
          editor.commands.insertContent([{ type: "text", text: "x" }, BREAK]);
        }
        send(0, 1);
        send(1, 0);
        type(me, "m");
        them.commands.setTextSelection(them.state.doc.content.size - 1);
        type(them, "T");
        const mapping = mappingOf(me);
        let left = nth;
        mapping.get = (key) => {
          left--;
          if (left === 0 || (left < 0 && how !== "once")) throw new Error("planted");
          return Map.prototype.get.call(mapping, key);
        };
        const what = `${name}, ${nth}`;
        try {
          act(me, () => send(1, 0));
        } catch (error) {
          // A command may say so to whoever gave it.
          if (!String(error).includes("planted")) throw error;
        }
        delete (mapping as { get?: unknown }).get;
        isOver = left > 0;
        type(them, "U");
        send(1, 0);
        type(me, "N");
        send(0, 1);
        const { textContent } = them.state.doc;
        expect(textContent, what).toContain("N");
        expect(textContent, what).toContain("endTU");
        expect(me.state.doc.toJSON(), what).toEqual(opened(docs[0]!).toJSON());
        expect(them.state.doc.toJSON(), what).toEqual(opened(docs[0]!).toJSON());
        for (const undo of cleanups.splice(1)) undo();
        expect(nth).toBeLessThan(500);
      }
    }
    expect(said).toHaveBeenCalled();
  },
  60_000,
);

it("a page that cannot be read after someone's change is locked until it can be", () => {
  const said = spyOn(console, "error").mockImplementation(() => {});
  cleanups.push(() => said.mockRestore());
  type Planted = { createDocumentContent: () => unknown; mapping: { get?: unknown } };
  const fail = () => {
    throw new Error("planted");
  };
  const BREAKS: Record<string, (editor: Editor) => () => void> = {
    "every read": (editor) => {
      const binding = ySyncPluginKey.getState(editor.state)!.binding as unknown as Planted;
      const { createDocumentContent } = binding;
      binding.createDocumentContent = fail;
      return () => void (binding.createDocumentContent = createDocumentContent);
    },
    "every lookup": (editor) => {
      const mapping = mappingOf(editor);
      mapping.get = fail;
      return () => void delete (mapping as { get?: unknown }).get;
    },
    "showing it": ({ view }) => {
      const { dispatch } = view;
      view.dispatch = (tr) => {
        if (tr.getMeta(ySyncPluginKey)?.isChangeOrigin) fail();
        dispatch.call(view, tr);
      };
      return () => void (view.dispatch = dispatch);
    },
  };
  for (const [broken, plant] of Object.entries(BREAKS)) {
    const told: Fit[] = [];
    const { docs, editors, send } = people(2, [line("one"), line("end")], (fit) => told.push(fit));
    const [me, them] = editors as [Editor, Editor];
    const page = (index: number) => docs[index]!.getXmlFragment("default").toString();
    me.commands.setTextSelection(2);
    type(me, "m");
    send(0, 1);
    them.commands.setTextSelection(them.state.doc.content.size - 1);
    type(them, "T");
    const theirs = page(1);
    const mend = plant(me);
    send(1, 0);
    expect(told.at(-1), broken).toEqual({ fits: false, reason: "the page could not be shown" });
    expect(me.isEditable && me.view.editable, broken).toBe(false);
    type(me, "N");
    mend();
    type(me, "N");
    expect(page(0), broken).toBe(theirs);

    type(them, "U");
    send(1, 0);
    expect(told.at(-1), broken).toEqual({ fits: true });
    expect(me.state.doc.toJSON(), broken).toEqual(opened(docs[1]!).toJSON());
    me.commands.setTextSelection(3);
    type(me, "N");
    send(0, 1);
    expect(them.state.doc.textContent, broken).toBe("omNneendTU");
    for (const undo of cleanups.splice(1)) undo();
  }
});
