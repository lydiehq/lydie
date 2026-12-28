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
ydoc.on("update", (update: Uint8Array, origin: unknown) => {
  if (origin !== channel) channel.postMessage(update);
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
      line.insert(0, [new Y.XmlText(text)]);
      return line;
    });
    ydoc.getXmlFragment("default").insert(0, lines);
  },
  join: () => channel.postMessage("hello"),
  open() {
    createRoot(document.body.appendChild(document.createElement("div"))).render(
      <LydieEditor collab={{ ydoc }} onCreate={(created) => (editor = created)} dragHandle="⠿" />,
    );
  },
  shown: () => editor?.state.doc.textContent ?? null,
};
export type Room = typeof room;
Object.assign(window, { room });
