import { expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";

import { BlockSelection } from "@lydie/plume";
import { keptTextSuite } from "@lydie/plume-yjs/testing/kept-text";
import { Editor } from "@tiptap/core";
import { TextSelection } from "@tiptap/pm/state";
import { ySyncPluginKey } from "@tiptap/y-tiptap";
import * as Y from "yjs";

import { createLydieExtensions, loadCollaboration } from "./index";

await loadCollaboration();

keptTextSuite((page) => {
  const editor = new Editor({
    element: document.createElement("div"),
    extensions: createLydieExtensions({ collaboration: { document: page } }),
  });
  const { view } = editor;
  return {
    state: () => editor.state,
    select(anchor, head, blocks) {
      const { tr, doc } = editor.state;
      const selection = blocks
        ? BlockSelection.around(doc, anchor, head)!
        : TextSelection.create(doc, anchor, head);
      view.dispatch(tr.setSelection(selection));
    },
    press(name) {
      const parts = name.split("-");
      const event = new KeyboardEvent("keydown", {
        key: parts.at(-1)!,
        ctrlKey: parts.includes("Mod"),
        shiftKey: parts.includes("Shift"),
        altKey: parts.includes("Alt"),
      });
      const isTaken = view.someProp("handleKeyDown", (handle) => handle(view, event));
      // What the browser does with it.
      if (!isTaken && ["Backspace", "Delete"].includes(name) && !editor.state.selection.empty)
        view.dispatch(editor.state.tr.deleteSelection());
    },
    type(text) {
      const { from, to } = editor.state.selection;
      const typed = () => editor.state.tr.insertText(text, from, to);
      if (!view.someProp("handleTextInput", (handle) => handle(view, from, to, text, typed)))
        view.dispatch(typed());
    },
    paste: (text) => void view.pasteText(text),
    destroy: () => editor.destroy(),
  };
}, 15);

test("both editors keep blocks by the same code", () => {
  const [web, phone] = [
    join(import.meta.dir, "kept-blocks.ts"),
    join(import.meta.dir, "../../../plume-yjs/src/kept-blocks.ts"),
  ].map((file) => readFileSync(file, "utf8").replaceAll("@tiptap/pm/", "prosemirror-"));
  expect(web).toBe(phone);
});

test("a list that was put in again as it was is known in all its parts", () => {
  const page = new Y.Doc();
  const editor = new Editor({
    element: document.createElement("div"),
    extensions: createLydieExtensions({ collaboration: { document: page } }),
  });
  const line = (text: string) => ({ type: "paragraph", content: [{ type: "text", text }] });
  const list = (...items: string[]) => ({
    type: "bulletList",
    content: items.map((text) => ({ type: "listItem", content: [line(text)] })),
  });
  const quote = (...content: object[]) => ({ type: "blockquote", content });
  const put = (...content: object[]) => {
    const { doc, schema, tr } = editor.state;
    const made = schema.nodeFromJSON({ type: "doc", content });
    editor.view.dispatch(tr.replaceWith(0, doc.content.size, made.content));
  };
  const { mapping } = ySyncPluginKey.getState(editor.state)!.binding!;
  const unknown: string[] = [];
  const look = (of: Y.XmlFragment) => {
    for (const child of of.toArray()) {
      if (!(child instanceof Y.XmlElement)) continue;
      if (!mapping.has(child)) unknown.push(child.nodeName);
      look(child);
    }
  };
  put(quote(list("one")), line("end"));
  put(quote(quote(list("two")), list("one")), line("end"));
  look(page.getXmlFragment("default"));
  put(quote(quote(list("two"), { type: "paragraph" }), list("one")), line("end"));
  look(page.getXmlFragment("default"));
  expect(unknown).toEqual([]);
  editor.destroy();
});
