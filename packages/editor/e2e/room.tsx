// A shared page in Lydie's web editor; every tab of the browser that has it open is in one room.
import type { Editor } from "@tiptap/core";
import { createRoot } from "react-dom/client";
import * as Y from "yjs";

import { LydieEditor } from "../src/index";

const ydoc = new Y.Doc();
const channel = new BroadcastChannel("room");
channel.addEventListener("message", ({ data }: MessageEvent<Uint8Array | "hello">) => {
  if (data === "hello") channel.postMessage(Y.encodeStateAsUpdate(ydoc));
  else Y.applyUpdate(ydoc, data, channel);
});
// How long what this tab writes is under way, in milliseconds. It arrives in order.
let latency = () => 0;
let due = 0;
ydoc.on("update", (update: Uint8Array, origin: unknown) => {
  if (origin === channel) return;
  const now = performance.now();
  due = Math.max(due, now + latency());
  if (due <= now) channel.postMessage(update);
  else setTimeout(() => channel.postMessage(update), due - now);
});

let editor: Editor | null = null;
const room = {
  // The page's text as this tab has it.
  words: () =>
    ydoc
      .getXmlFragment("default")
      .toArray()
      .map((line) => (line as Y.XmlElement).toArray().join("")),
  write(texts: string[]) {
    const lines = texts.map((text) => {
      const line = new Y.XmlElement("paragraph");
      // Return makes a line with no text in it, not one with an empty text: two people who begin in it leave two.
      if (text) line.insert(0, [new Y.XmlText(text)]);
      return line;
    });
    ydoc.getXmlFragment("default").insert(0, lines);
  },
  // Someone's words in a line of the page, without an editor of theirs.
  insert(line: number, at: number, text: string) {
    const block = ydoc.getXmlFragment("default").get(line) as Y.XmlElement;
    (block.get(0) as Y.XmlText).insert(at, text);
  },
  caret(at: number) {
    editor!.commands.setTextSelection(at);
    editor!.view.focus();
  },
  slow(from: number, to: number) {
    latency = () => from + Math.random() * (to - from);
  },
  join: () => channel.postMessage("hello"),
  open() {
    createRoot(document.body.appendChild(document.createElement("div"))).render(
      <LydieEditor collab={{ ydoc }} onCreate={(created) => (editor = created)} dragHandle="⠿" />,
    );
  },
  // The block the caret is in and how far into it, as the editor has it; null: not in this tab.
  caretIn() {
    if (!editor?.view.hasFocus()) return null;
    const { $head, empty } = editor.state.selection;
    return empty ? [$head.index(0), $head.parentOffset] : null;
  },
  shown: () => editor?.state.doc.textContent ?? null,
};
export type Room = typeof room;
Object.assign(window, { room });
