import { afterEach, expect, it } from "bun:test";

import { Editor } from "@tiptap/core";

import { createLydieExtensions } from "./index";

let editor: Editor | undefined;
let host: HTMLElement | undefined;

afterEach(() => {
  editor?.destroy();
  host?.remove();
  editor = undefined;
  host = undefined;
});

const paragraph = (text: string) => ({ type: "paragraph", content: [{ type: "text", text }] });
const indicator = () => document.querySelector(".lydie-drop-indicator");

it("the drop line goes with the drop, and the drop's own edit does not bring it back", () => {
  host = document.createElement("div");
  document.body.append(host);
  editor = new Editor({
    element: host,
    extensions: createLydieExtensions(),
    content: { type: "doc", content: [paragraph("one"), paragraph("two")] },
  });
  const { view } = editor;
  // happy-dom has no layout: the pointer is always between the two paragraphs.
  const between = editor.state.doc.child(0).nodeSize;
  view.posAtCoords = () => ({ pos: between, inside: -1, affinity: 0 });
  view.coordsAtPos = () => ({ left: 0, right: 0, top: 0, bottom: 10 });

  view.dom.dispatchEvent(new DragEvent("dragover", { bubbles: true, cancelable: true }));
  expect(indicator()).not.toBeNull();

  view.dom.dispatchEvent(new DragEvent("drop", { bubbles: true, cancelable: true }));
  expect(indicator()).toBeNull();
  view.dispatch(view.state.tr.insertText("x", 1));
  expect(indicator()).toBeNull();
});
