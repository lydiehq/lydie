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
