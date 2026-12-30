import { afterEach, beforeAll, describe, expect, it } from "bun:test";

import { act, cleanup, render, waitFor } from "@testing-library/react";
import { Editor } from "@tiptap/core";
import * as Y from "yjs";

import { LydieEditor } from "../react/LydieEditor";
import { createLydieExtensions, loadCollaboration } from "./index";

const cleanups: (() => void)[] = [];
beforeAll(() => loadCollaboration());
afterEach(() => {
  cleanup();
  for (const undo of cleanups.splice(0)) undo();
});

const fragment = (doc: Y.Doc) => doc.getXmlFragment("default");
const lines = (doc: Y.Doc) =>
  fragment(doc)
    .toArray()
    .map((block) => (block as Y.XmlElement).toArray().join(""));

function sharedPage(...texts: string[]) {
  const doc = new Y.Doc();
  fragment(doc).insert(
    0,
    texts.map((text) => {
      const line = new Y.XmlElement("paragraph");
      if (text) line.insert(0, [new Y.XmlText(text)]);
      return line;
    }),
  );
  return doc;
}

// Both ways from here on, whatever either already has.
function connect(mine: Y.Doc, server: Y.Doc) {
  const sent: Uint8Array[] = [];
  mine.on("update", (update: Uint8Array, origin: unknown) => {
    if (origin === "server") return;
    sent.push(update);
    Y.applyUpdate(server, update);
  });
  server.on("update", (update: Uint8Array) => Y.applyUpdate(mine, update, "server"));
  Y.applyUpdate(server, Y.encodeStateAsUpdate(mine));
  Y.applyUpdate(mine, Y.encodeStateAsUpdate(server), "server");
  return sent;
}

function open(document: Y.Doc) {
  const editor = new Editor({
    element: globalThis.document.createElement("div"),
    extensions: createLydieExtensions({ collaboration: { document } }),
  });
  cleanups.push(() => editor.destroy());
  return editor;
}

function opened(...texts: string[]) {
  const server = sharedPage(...texts);
  const mine = new Y.Doc();
  const sent = connect(mine, server);
  return { server, mine, sent, editor: open(mine) };
}

// In one transaction, with no selection made before it.
const deleteAll = ({ view }: Editor) =>
  view.dispatch(view.state.tr.delete(0, view.state.doc.content.size));

describe("a shared page emptied by the first change to it", () => {
  it("is empty for everyone, and undo brings it back", () => {
    for (const texts of [["One"], ["One", "Two"]]) {
      const { server, mine, editor } = opened(...texts);
      deleteAll(editor);
      expect(lines(server)).toEqual([""]);
      expect(open(mine).state.doc.textContent).toBe("");
      editor.commands.undo();
      expect(lines(server).filter(Boolean)).toEqual(texts);
      expect(editor.state.doc.textContent).toBe(texts.join(""));
      editor.commands.redo();
      expect(lines(server).join("")).toBe("");
    }
  });

  it("is empty for everyone in <LydieEditor> too", async () => {
    const server = sharedPage("One", "Two");
    const ydoc = new Y.Doc();
    connect(ydoc, server);
    let editor: Editor | undefined;
    render(<LydieEditor collab={{ ydoc }} onCreate={(created) => (editor = created)} />);
    await waitFor(() => expect(editor).toBeDefined());
    act(() => deleteAll(editor!));
    expect(lines(server)).toEqual([""]);
  });

  it("is empty for everyone when its only block, a divider, goes", () => {
    const server = new Y.Doc();
    fragment(server).insert(0, [new Y.XmlElement("horizontalRule")]);
    const mine = new Y.Doc();
    connect(mine, server);
    const editor = open(mine);
    editor.commands.setNodeSelection(0);
    editor.commands.deleteSelection();
    const left = fragment(server).toArray() as Y.XmlElement[];
    expect(left.map(({ nodeName }) => nodeName)).toEqual(["paragraph"]);
    expect(open(server).state.doc.toJSON()).toEqual(editor.state.doc.toJSON());
  });

  it("keeps the one character that was left", () => {
    const { server, editor } = opened("One", "Two");
    editor.view.dispatch(editor.state.tr.delete(2, editor.state.doc.content.size - 1));
    expect(lines(server)).toEqual(["O"]);
  });

  it("is empty when its text came after the editor opened", () => {
    const mine = new Y.Doc();
    const editor = open(mine);
    const server = sharedPage("One", "Two");
    connect(mine, server);
    expect(editor.state.doc.textContent).toBe("OneTwo");
    deleteAll(editor);
    expect(lines(server)).toEqual([""]);
  });

  it("loses only what had arrived", () => {
    const server = sharedPage("First");
    const mine = new Y.Doc();
    Y.applyUpdate(mine, Y.encodeStateAsUpdate(server));
    const second = new Y.XmlElement("paragraph");
    second.insert(0, [new Y.XmlText("Second")]);
    fragment(server).insert(1, [second]);
    const editor = open(mine);
    deleteAll(editor);
    connect(mine, server);
    expect(lines(server).filter(Boolean)).toEqual(["Second"]);
    expect(editor.state.doc.textContent).toBe("Second");
  });
});

describe("an empty page", () => {
  it("sends nothing while it stays empty, with an empty line in it or with nothing", () => {
    for (const texts of [[""], []]) {
      const { server, sent, editor } = opened(...texts);
      const before = lines(server);
      deleteAll(editor);
      editor.commands.selectAll();
      editor.commands.deleteSelection();
      editor.view.dispatch(editor.state.tr.insertText("x", 1).delete(1, 2));
      expect(sent).toEqual([]);
      expect(lines(server)).toEqual(before);
    }
  });

  it("whose text has not arrived never takes that text away, also typed and deleted in", () => {
    for (const typed of [false, true]) {
      const mine = new Y.Doc();
      const editor = open(mine);
      if (typed) editor.view.dispatch(editor.state.tr.insertText("draft", 1));
      deleteAll(editor);
      // Nothing was written, so there is nothing to send.
      if (!typed) expect(fragment(mine).length).toBe(0);
      const server = sharedPage("One", "Two");
      connect(mine, server);
      expect(lines(server).filter(Boolean)).toEqual(["One", "Two"]);
      expect(editor.state.doc.textContent).toBe("OneTwo");
    }
  });
});

describe("a block and its duplicate", () => {
  const at = ({ state }: Editor, index: number) => {
    let end = 0;
    state.doc.forEach((node, offset, i) => {
      if (i === index) end = offset + 1 + node.content.size;
    });
    return end;
  };
  const type = (editor: Editor, index: number, text: string) =>
    editor.view.dispatch(editor.state.tr.insertText(text, at(editor, index)));

  it("keep what two people type in them at the same time", () => {
    for (const index of [0, 1]) {
      const theirs = sharedPage("same", "end");
      const mine = new Y.Doc();
      connect(mine, theirs);
      const [me, them] = [open(mine), open(theirs)];
      me.commands.setTextSelection(3);
      me.commands.duplicateBlock();
      expect(lines(theirs).slice(0, 3)).toEqual(["same", "same", "end"]);

      // Neither has the other's words yet.
      const late = new Y.Doc();
      Y.applyUpdate(late, Y.encodeStateAsUpdate(theirs));
      const other = open(late);
      type(me, index, " mine");
      type(other, 1 - index, " theirs");
      Y.applyUpdate(theirs, Y.encodeStateAsUpdate(late));
      const wanted = ["same theirs", "same theirs"];
      wanted[index] = "same mine";
      for (const editor of [me, them]) {
        const shown: string[] = [];
        editor.state.doc.forEach((node) => shown.push(node.textContent));
        expect(shown.slice(0, 3)).toEqual([...wanted, "end"]);
      }
    }
  });
});

describe("two people who begin to type in the same empty line", () => {
  it("each go on in their own words, and nothing is lost or there twice", () => {
    for (const [first, second] of [
      [1, 2],
      [2, 1],
    ] as const)
      for (const [mine, theirs, next] of [
        ["hello ", "world ", "!"],
        ["👧", "か", "h"],
      ] as const)
        for (const atOnce of [false, true]) {
          const start = sharedPage("", "end");
          const docs = [first, second].map((client) => {
            const doc = new Y.Doc();
            Y.applyUpdate(doc, Y.encodeStateAsUpdate(start));
            doc.clientID = client;
            return doc;
          }) as [Y.Doc, Y.Doc];
          const waiting: [Uint8Array[], Uint8Array[]] = [[], []];
          docs.forEach((doc, index) =>
            doc.on("update", (update: Uint8Array, origin: unknown) => {
              if (origin !== "other") waiting[1 - index]!.push(update);
            }),
          );
          const [me, them] = docs.map(open) as [Editor, Editor];
          const deliver = () => {
            const now = waiting.map((updates) => updates.splice(0));
            now.forEach((updates, index) => {
              for (const update of updates) Y.applyUpdate(docs[index]!, update, "other");
            });
          };
          const type = (editor: Editor, text: string) =>
            editor.view.dispatch(editor.state.tr.insertText(text));
          me.commands.setTextSelection(1);
          them.commands.setTextSelection(1);
          type(me, mine);
          type(them, theirs);
          deliver();
          type(me, next);
          if (!atOnce) deliver();
          type(them, "z");
          deliver();
          deliver();
          const wanted = [`${mine}${next}${theirs}z`, `${theirs}z${mine}${next}`];
          const shown = me.state.doc.firstChild!.textContent;
          expect(wanted).toContain(shown);
          expect(them.state.doc.firstChild!.textContent).toBe(shown);
          expect(lines(docs[0])[0]).toBe(shown);
        }
  });

  it("deep in a callout: the words stay on screen when something else in it changes", () => {
    const server = new Y.Doc();
    const callout = new Y.XmlElement("callout");
    fragment(server).insert(0, [callout]);
    const [empty, other] = [new Y.XmlElement("paragraph"), new Y.XmlElement("paragraph")];
    other.insert(0, [new Y.XmlText("other")]);
    callout.insert(0, [empty, other]);
    const mine = new Y.Doc();
    connect(mine, server);
    const editor = open(mine);
    editor.commands.setTextSelection(2);
    editor.view.dispatch(editor.state.tr.insertText("mine"));
    empty.insert(0, [new Y.XmlText("theirs ")]);
    editor.view.dispatch(editor.state.tr.insertText("!"));
    (other.get(0) as Y.XmlText).insert(0, "an");
    const shown = editor.state.doc.firstChild!.content.content.map((node) => node.textContent);
    expect(shown).toEqual(["theirs mine!", "another"]);
    expect(empty.toArray().join("")).toBe("theirs mine!");
  });

  it("the one whose caret is there and has not typed stays before the other's words", () => {
    const server = sharedPage("", "end");
    const mine = new Y.Doc();
    connect(mine, server);
    const editor = open(mine);
    editor.commands.setTextSelection(1);
    (fragment(server).get(0) as Y.XmlElement).insert(0, [new Y.XmlText("theirs")]);
    editor.view.dispatch(editor.state.tr.insertText("mine "));
    expect(lines(server)[0]).toBe("mine theirs");
  });
});

it("shows all the letters that arrived, in whatever order they came", () => {
  const server = sharedPage("-", "end");
  const people = [1, 2].map((client) => {
    const doc = new Y.Doc();
    Y.applyUpdate(doc, Y.encodeStateAsUpdate(server));
    doc.clientID = client;
    return doc;
  });
  const made: Uint8Array[] = [];
  for (const doc of people)
    doc.on("update", (update: Uint8Array, origin: unknown) => {
      if (origin !== "other") made.push(update);
    });
  const type = (person: number, at: number, letter: string) => {
    const line = fragment(people[person]!).get(0) as Y.XmlElement;
    (line.get(0) as Y.XmlText).insert(at, letter);
  };
  const hear = (person: number) =>
    Y.applyUpdate(people[person]!, Y.encodeStateAsUpdate(people[1 - person]!), "other");
  type(0, 0, "a");
  type(1, 0, "b");
  hear(1);
  type(1, 0, "c");
  hear(0);
  type(1, 2, "d");
  type(0, 0, "e");
  type(0, 4, "f");
  // In this order Yjs 13.6.33 keeps the last ones back though it has them all (yjs#851).
  const updates = [5, 2, 1, 0, 3, 4].map((index) => made[index]!);
  const [bare, mine] = [new Y.Doc(), new Y.Doc()];
  for (const doc of [bare, mine]) Y.applyUpdate(doc, Y.encodeStateAsUpdate(server));
  const editor = open(mine);
  for (const update of updates) {
    Y.applyUpdate(bare, update);
    Y.applyUpdate(mine, update, "server");
  }
  expect(bare.store.pendingStructs).not.toBeNull();
  expect(mine.store.pendingStructs).toBeNull();
  Y.applyUpdate(server, Y.mergeUpdates(updates));
  expect(lines(server)[0]).toHaveLength(7);
  expect(editor.state.doc.firstChild!.textContent).toBe(lines(server)[0]!);
});

// One line holds two texts, theirs and mine, and a change of mine to the page crosses what they type next.
it.each([
  ["Return in a line below", 2, 1, "split"],
  ["Return in the line above", 0, 2, "split"],
  ["Return at the end of the line", 1, -1, "split"],
  ["Return at its start", 1, 0, "split"],
  ["Return in a list below", 4, 1, "split"],
  ["a line below deleted", 2, 0, "delete"],
  ["a line below made a list", 2, 0, "list"],
  ["a line below made bold", 2, 0, "bold"],
] as const)(
  "%s: what the other types in a line of two texts is kept",
  (_what, line, offset, act) => {
    for (const clients of [
      [1, 2],
      [2, 1],
    ]) {
      const start = sharedPage("above", "", "one", "two", "three");
      const docs = clients.map((client) => {
        const doc = new Y.Doc();
        Y.applyUpdate(doc, Y.encodeStateAsUpdate(start));
        doc.clientID = client;
        return doc;
      }) as [Y.Doc, Y.Doc];
      const [me, them] = docs.map(open) as [Editor, Editor];
      const settle = () => {
        const all = docs.map((doc) => Y.encodeStateAsUpdate(doc));
        Y.applyUpdate(docs[0], all[1]!, "other");
        Y.applyUpdate(docs[1], all[0]!, "other");
      };
      const caret = (editor: Editor, index: number, at: number) => {
        let pos = 1;
        for (let before = 0; before < index; before++)
          pos += editor.state.doc.child(before).nodeSize;
        const { size } = editor.state.doc.child(index).content;
        editor.commands.setTextSelection(pos + (at < 0 ? size : at));
      };
      if (_what.includes("in a list")) {
        caret(me, 4, 0);
        me.commands.toggleBulletList();
        settle();
      }
      for (const [editor, typed] of [
        [me, "mine"],
        [them, "theirs"],
      ] as const) {
        caret(editor, 1, 0);
        editor.view.dispatch(editor.state.tr.insertText(typed));
      }
      settle();
      caret(me, line, offset);
      if (_what.includes("in a list")) me.commands.setTextSelection(me.state.doc.content.size - 4);
      if (act === "split") me.commands.keyboardShortcut("Enter");
      if (act === "delete") {
        const { $from } = me.state.selection;
        me.view.dispatch(me.state.tr.delete($from.before(), $from.after()));
      }
      if (act === "list") me.commands.toggleBulletList();
      if (act === "bold") me.chain().selectParentNode().toggleBold().run();
      them.view.dispatch(them.state.tr.insertText(" more"));
      settle();
      expect(me.state.doc.textContent).toContain("theirs more");
      expect(me.state.doc.textContent).toContain("mine");
      expect(them.state.doc.toJSON()).toEqual(me.state.doc.toJSON());
      // And the page is what a new copy makes of it.
      const again = new Y.Doc();
      Y.applyUpdate(again, Y.encodeStateAsUpdate(docs[0]));
      expect(open(again).state.doc.toJSON()).toEqual(me.state.doc.toJSON());
    }
  },
);

it("keeps the caret in its line when someone types in it and another line says the same", () => {
  for (const [said, at] of [
    ["same", 2],
    ["same", 0],
    ["same", 4],
    ["", 0],
  ] as const) {
    const { server, editor } = opened(said, "x", said, "y");
    editor.commands.setTextSelection(1 + at);
    const line = fragment(server).get(0) as Y.XmlElement;
    if (said) (line.get(0) as Y.XmlText).insert(said.length, "!");
    else line.insert(0, [new Y.XmlText("!")]);
    expect(editor.state.doc.firstChild!.textContent).toBe(`${said}!`);
    expect(editor.state.selection.head).toBe(1 + at);
  }
});

it("a caret goes with its line when someone moves that up, also from its very start", () => {
  for (const offset of [0, 2, 5]) {
    const { server, editor } = opened("top", "one", "words", "end");
    const other = new Y.Doc();
    Y.applyUpdate(other, Y.encodeStateAsUpdate(server));
    const theirs = open(other);
    editor.commands.setTextSelection(10 + 1 + offset);
    expect(editor.state.selection.$head.parent.textContent).toBe("words");
    const { doc, tr } = theirs.state;
    const [one, words] = [doc.child(1), doc.child(2)];
    theirs.view.dispatch(tr.replaceWith(5, 5 + one.nodeSize + words.nodeSize, [words, one]));
    Y.applyUpdate(server, Y.encodeStateAsUpdate(other));
    expect(lines(server)).toEqual(["top", "words", "one", "end"]);
    const { $head } = editor.state.selection;
    expect([$head.parent.textContent, $head.parentOffset]).toEqual(["words", offset]);
  }
});
