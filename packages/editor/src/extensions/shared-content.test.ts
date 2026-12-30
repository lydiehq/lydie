import { afterEach, beforeAll, describe, expect, it } from "bun:test";

import { Editor } from "@tiptap/core";
import { Awareness } from "y-protocols/awareness";
import * as Y from "yjs";

import { createLydieExtensions, loadCollaboration } from "./index";
import type { Fit } from "./shared-content";

const cleanups: (() => void)[] = [];
beforeAll(() => loadCollaboration());
afterEach(() => {
  for (const undo of cleanups.splice(0)) undo();
});

type Made = Y.XmlElement | Y.XmlText;

const element = (name: string, attrs: Record<string, unknown> = {}, ...children: Made[]) => {
  const made = new Y.XmlElement(name);
  for (const key in attrs) made.setAttribute(key, attrs[key] as string);
  made.insert(0, children);
  return made;
};
const text = (value: string, change?: (made: Y.XmlText) => void) => {
  const made = new Y.XmlText();
  made.insert(0, value);
  change?.(made);
  return made;
};
const line = (value: string) => element("paragraph", {}, text(value));
const fragment = (doc: Y.Doc) => doc.getXmlFragment("default");
const written = (doc: Y.Doc) =>
  fragment(doc)
    .toArray()
    .map((block) => block.toString())
    .join("");

// The page as someone else wrote it, and the web editor on a copy, connected both ways.
function shared(...blocks: Made[]) {
  const theirs = new Y.Doc();
  fragment(theirs).insert(0, blocks);
  const mine = new Y.Doc();
  Y.applyUpdate(mine, Y.encodeStateAsUpdate(theirs));
  const sent: Uint8Array[] = [];
  mine.on("update", (update: Uint8Array, origin: unknown) => {
    if (origin === "theirs") return;
    sent.push(update);
    Y.applyUpdate(theirs, update, "mine");
  });
  theirs.on("update", (update: Uint8Array, origin: unknown) => {
    if (origin !== "mine") Y.applyUpdate(mine, update, "theirs");
  });
  const told: Fit[] = [];
  const editor = new Editor({
    element: globalThis.document.createElement("div"),
    extensions: createLydieExtensions({
      collaboration: { document: mine, onFit: (fit) => told.push(fit) },
    }),
  });
  cleanups.push(() => editor.destroy());
  return { theirs, mine, sent, editor, told };
}

const typeAtEnd = ({ view }: Editor) =>
  view.dispatch(view.state.tr.insertText("!", view.state.doc.content.size - 1));

const UNFIT: [name: string, make: () => Made, reason: RegExp][] = [
  ["a block nobody here knows", () => element("kanban", { board: "b" }, line("card")), /kanban/],
  [
    "one inside a list item",
    () => element("bulletList", {}, element("listItem", {}, line("item"), element("kanban"))),
    /kanban/,
  ],
  [
    "something unknown in a line",
    () => element("paragraph", {}, text("a "), element("mention", { id: "1" }), text(" b")),
    /mention/,
  ],
  [
    "an unknown attribute",
    () => element("heading", { level: 2, textAlign: "center" }, text("Title")),
    /textAlign/,
  ],
  [
    "an unknown mark",
    () =>
      element(
        "paragraph",
        {},
        text("plain noted", (t) => t.format(6, 5, { comment: { id: "c" } })),
      ),
    /comment/,
  ],
  [
    "a mark's unknown attribute",
    () =>
      element(
        "paragraph",
        {},
        text("link", (t) => t.format(0, 4, { link: { href: "https://a.co", rel: "me" } })),
      ),
    /rel/,
  ],
  [
    "an object embedded in the text",
    () =>
      element(
        "paragraph",
        {},
        text("ab", (t) => t.insertEmbed(1, { a: 1 })),
      ),
    /embedded/,
  ],
  ["a line right in a list", () => element("bulletList", {}, line("no item")), /bulletList/],
  [
    "an item whose first line became a callout",
    () =>
      element(
        "bulletList",
        {},
        element("listItem", {}, element("callout", { kind: "note" }, line("in"))),
      ),
    /listItem/,
  ],
  ["text right in a quote", () => element("blockquote", {}, text("bare")), /blockquote/],
  ["a table without rows", () => element("table"), /table/],
  ["text outside any block", () => text("loose"), /outside any block/],
];

describe("a shared page with something the editor cannot place", () => {
  it.each(UNFIT)("%s: is left as it is, read-only, until it is gone", (_name, make, reason) => {
    for (const arrives of [false, true]) {
      const { theirs, sent, editor, told } = shared(
        line("before"),
        ...(arrives ? [] : [make()]),
        line("after"),
      );
      if (arrives) fragment(theirs).insert(1, [make()]);
      const page = written(theirs);
      expect(editor.isEditable).toBe(false);
      expect(told).toHaveLength(1);
      expect((told[0] as { reason: string }).reason).toMatch(reason);
      expect(editor.state.doc.textContent).toStartWith("before");
      expect(editor.state.doc.textContent).toEndWith("after");
      typeAtEnd(editor);
      editor.commands.undo();
      editor.commands.selectAll();
      editor.commands.deleteSelection();
      expect(written(theirs)).toBe(page);
      expect(sent).toEqual([]);

      // The others go on, and it stays so.
      const first = (fragment(theirs).get(0) as Y.XmlElement).get(0) as Y.XmlText;
      first.insert(0, "still ");
      expect(editor.state.doc.textContent).toStartWith("still before");
      expect(editor.isEditable).toBe(false);
      expect(written(theirs)).toBe(page.replace("before", "still before"));

      fragment(theirs).delete(1, 1);
      expect(editor.isEditable).toBe(true);
      expect(told.at(-1)).toEqual({ fits: true });
      typeAtEnd(editor);
      expect(written(theirs)).toContain("still before");
      expect(editor.state.doc.textContent).toContain("!");
      expect(sent.length).toBeGreaterThan(0);
    }
  });
});

const EMPTIED: [name: string, make: () => Y.XmlElement][] = [
  ["callout", () => element("callout", { kind: "note", title: "Title" })],
  ["quote", () => element("blockquote")],
  [
    "list item",
    () => element("bulletList", {}, element("listItem", {}, line("a")), element("listItem")),
  ],
  ["task", () => element("taskList", {}, element("taskItem", { checked: true }))],
  ["list", () => element("orderedList", { start: 3 })],
  ["column", () => element("columnList", {}, element("column", {}, line("l")), element("column"))],
  [
    "cell",
    () =>
      element(
        "table",
        {},
        element("tableRow", {}, element("tableCell", {}, line("x")), element("tableCell")),
      ),
  ],
  ["footnote", () => element("footnoteDefinition", { label: "1" })],
  ["directive", () => element("directive", { name: "box" })],
];

it("an element embedded in the second of two texts in a line does not freeze the editor", () => {
  const mine = new Y.Doc();
  fragment(mine).insert(0, [
    element(
      "paragraph",
      {},
      text("one"),
      text("two", (t) => t.insertEmbed(3, new Y.XmlElement("image"))),
    ),
  ]);
  const page = written(mine);
  let changes = 0;
  // y-tiptap merges the two, which fails after the text was put in, and then does it again.
  mine.on("afterTransaction", () => {
    if (++changes > 100) throw new Error("It never ends");
  });
  const editor = new Editor({
    element: globalThis.document.createElement("div"),
    extensions: createLydieExtensions({ collaboration: { document: mine } }),
  });
  cleanups.push(() => editor.destroy());
  expect(editor.isEditable).toBe(false);
  expect(written(mine)).toBe(page);
});

describe("a container two edits emptied", () => {
  it.each(EMPTIED)(
    "%s: has a line to type in, which is written once someone does",
    (_name, make) => {
      for (const arrives of [false, true]) {
        const { theirs, mine, sent, editor, told } = shared(
          line("before"),
          ...(arrives ? [] : [make()]),
          line("after"),
        );
        if (arrives) fragment(theirs).insert(1, [make()]);
        const page = written(theirs);
        expect(editor.isEditable).toBe(true);
        expect(told).toEqual([]);
        expect(sent).toEqual([]);

        const lines: number[] = [];
        editor.state.doc.descendants((node, pos) => {
          if (node.isTextblock && node.childCount === 0) lines.push(pos + 1);
        });
        const [at] = lines;
        expect(at).toBeDefined();
        editor.commands.setTextSelection(at!);
        expect(written(theirs)).toBe(page);
        // Words elsewhere, theirs and mine, leave it alone and the caret in it.
        const first = (fragment(theirs).get(0) as Y.XmlElement).get(0) as Y.XmlText;
        first.insert(0, "x");
        expect(editor.state.selection.from).toBe(at! + 1);
        editor.view.dispatch(editor.state.tr.insertText("y", 1));
        expect(written(theirs)).toBe(page.replace("before", "yxbefore"));

        editor.view.dispatch(editor.state.tr.insertText("typed", editor.state.selection.from));
        expect(written(theirs)).toContain("typed");
        expect(written(theirs)).toBe(written(mine));
        const other = new Editor({
          element: globalThis.document.createElement("div"),
          extensions: createLydieExtensions({ collaboration: { document: theirs } }),
        });
        cleanups.push(() => other.destroy());
        expect(other.state.doc.toJSON()).toEqual(editor.state.doc.toJSON());
      }
    },
  );

  it.each(EMPTIED)(
    "%s: has its line once an update that was missing elsewhere has come",
    (_name, make) => {
      const { theirs, mine, editor } = shared(line("before"), line("after"));
      // Someone types two letters, someone else empties a container, and the first letter comes last.
      const [typist, other] = [new Y.Doc(), new Y.Doc()];
      for (const doc of [typist, other]) Y.applyUpdate(doc, Y.encodeStateAsUpdate(theirs));
      const letters: Uint8Array[] = [];
      typist.on("update", (update: Uint8Array) => letters.push(update));
      const first = (fragment(typist).get(0) as Y.XmlElement).get(0) as Y.XmlText;
      first.insert(0, "x");
      first.insert(0, "y");
      fragment(other).insert(1, [make()]);
      Y.applyUpdate(mine, letters[1]!, "theirs");
      expect(mine.store.pendingStructs).not.toBeNull();
      Y.applyUpdate(mine, Y.encodeStateAsUpdate(other), "theirs");
      Y.applyUpdate(mine, letters[0]!, "theirs");
      expect(mine.store.pendingStructs).toBeNull();
      const page = new Y.Doc();
      Y.applyUpdate(page, Y.encodeStateAsUpdate(mine));
      const fresh = new Editor({
        element: globalThis.document.createElement("div"),
        extensions: createLydieExtensions({ collaboration: { document: page } }),
      });
      cleanups.push(() => fresh.destroy());
      expect(editor.isEditable).toBe(true);
      expect(editor.state.doc.toJSON()).toEqual(fresh.state.doc.toJSON());
    },
  );

  it("two people who each delete one of a quote's two lines: nobody's page locks", () => {
    const { theirs, editor, told } = shared(
      element("blockquote", {}, line("one"), line("two")),
      line("after"),
    );
    const apart = new Y.Doc();
    Y.applyUpdate(apart, Y.encodeStateAsUpdate(theirs));
    const other = new Editor({
      element: globalThis.document.createElement("div"),
      extensions: createLydieExtensions({
        collaboration: { document: apart, onFit: (fit) => told.push(fit) },
      }),
    });
    cleanups.push(() => other.destroy());
    editor.view.dispatch(editor.state.tr.delete(1, 6));
    other.view.dispatch(other.state.tr.delete(6, 11));
    Y.applyUpdate(theirs, Y.encodeStateAsUpdate(apart));
    Y.applyUpdate(apart, Y.encodeStateAsUpdate(theirs));
    expect((fragment(theirs).get(0) as Y.XmlElement).length).toBe(0);
    for (const each of [editor, other]) {
      expect(each.isEditable).toBe(true);
      expect(each.state.doc.firstChild!.toString()).toBe("blockquote(paragraph)");
    }
    expect(told).toEqual([]);
    expect((fragment(theirs).get(0) as Y.XmlElement).length).toBe(0);
  });

  it("a page nothing is left of is an empty one, not one that does not fit", () => {
    const { theirs, editor, told } = shared(line("one"), line("two"));
    fragment(theirs).delete(0, 2);
    expect(editor.isEditable).toBe(true);
    expect(told).toEqual([]);
    editor.view.dispatch(editor.state.tr.insertText("new", 1));
    expect(written(theirs)).toContain("new");
  });
});

describe("a page some updates are missing for", () => {
  it("is not judged, and nothing is written, until they are here", () => {
    const { theirs, mine, sent, editor, told } = shared(
      line("before"),
      element("blockquote", {}, line("quote")),
      line("after"),
    );
    const other = new Y.Doc();
    Y.applyUpdate(other, Y.encodeStateAsUpdate(theirs));
    const updates: Uint8Array[] = [];
    other.on("update", (update: Uint8Array) => updates.push(update));
    const quote = fragment(other).get(1) as Y.XmlElement;
    ((quote.get(0) as Y.XmlElement).get(0) as Y.XmlText).insert(5, "s");
    quote.delete(0, 1);
    Y.applyUpdate(mine, updates[1]!, "theirs");
    expect(editor.isEditable).toBe(false);
    expect(told).toEqual([{ fits: false, reason: null }]);
    typeAtEnd(editor);
    expect(sent).toEqual([]);
    Y.applyUpdate(mine, updates[0]!, "theirs");
    expect(editor.isEditable).toBe(true);
    expect(told.at(-1)).toEqual({ fits: true });
    expect(sent).toEqual([]);
  });
});

describe("a caret in the line shown in an emptied container", () => {
  const caretIn = (make: () => Made) => {
    const made = shared(line("before"), make(), line("after"));
    let at = -1;
    made.editor.state.doc.descendants((node, pos) => {
      if (at < 0 && node.isTextblock && node.childCount === 0) at = pos + 1;
    });
    made.editor.commands.setTextSelection(at);
    return made;
  };

  it.each(EMPTIED)("%s: someone else's change comes, and the caret stays in it", (_name, make) => {
    const { theirs, editor } = caretIn(make);
    const { from } = editor.state.selection;
    const [first, , last] = fragment(theirs).toArray() as Y.XmlElement[];
    (last!.get(0) as Y.XmlText).insert(0, "z");
    expect(editor.state.doc.textContent).toEndWith("zafter");
    expect(editor.state.selection.from).toBe(from);
    (first!.get(0) as Y.XmlText).insert(0, "y");
    expect(editor.state.doc.textContent).toStartWith("ybefore");
    expect(editor.state.selection.from).toBe(from + 1);
  });

  it.each(EMPTIED)("%s: it is shown to others before it, and is a place", async (_name, make) => {
    const mine = new Y.Doc();
    fragment(mine).insert(0, [line("before"), make(), line("after")]);
    const awareness = new Awareness(mine);
    const element = globalThis.document.body.appendChild(globalThis.document.createElement("div"));
    const editor = new Editor({
      element,
      extensions: createLydieExtensions({
        collaboration: { document: mine, awareness, user: { name: "A", color: "#112233" } },
      }),
    });
    cleanups.push(() => {
      editor.destroy();
      awareness.destroy();
      element.remove();
    });
    editor.view.hasFocus = () => true;
    let at = -1;
    editor.state.doc.descendants((node, pos) => {
      if (at < 0 && node.isTextblock && node.childCount === 0) at = pos + 1;
    });
    editor.commands.setTextSelection(at);
    const { cursor } = awareness.getLocalState() as { cursor: { anchor: unknown } };
    const place = Y.createRelativePositionFromJSON(cursor.anchor);
    expect(place.item?.clock ?? 0).toBeGreaterThanOrEqual(0);
    expect(Y.createAbsolutePositionFromRelativePosition(place, mine)).not.toBeNull();
  });

  it("another editor that tells of a place that is none is not shown, and stops nothing", () => {
    const mine = new Y.Doc();
    fragment(mine).insert(0, [line("one"), line("two")]);
    const awareness = new Awareness(mine);
    const editor = new Editor({
      element: globalThis.document.createElement("div"),
      extensions: createLydieExtensions({ collaboration: { document: mine, awareness } }),
    });
    cleanups.push(() => {
      editor.destroy();
      awareness.destroy();
    });
    const none = { type: null, tname: "default", item: { client: mine.clientID, clock: -4 } };
    awareness.states.set(7, {
      user: { name: "B", color: "#112233" },
      cursor: { anchor: none, head: none },
    });
    awareness.emit("change", [{ added: [7], updated: [], removed: [] }, "remote"]);
    ((fragment(mine).get(0) as Y.XmlElement).get(0) as Y.XmlText).insert(3, "!");
    expect(editor.state.doc.textContent).toBe("one!two");
  });
});
