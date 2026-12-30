// A save that fails keeps the edits: opening another document and coming back brings them back.
import { afterEach, beforeEach, expect, mock, test } from "bun:test";

import * as markdown from "@lydie/markdown";
import { act } from "react";

import { encodeMessage } from "../../src/editor/protocol.ts";
import type { ToNativeMessage, ToWebMessage } from "../../src/editor/protocol.ts";

let failSaves = false;
const { save, ...rest } = markdown;
mock.module("@lydie/markdown", () => ({
  ...rest,
  save: (input: Parameters<typeof save>[0]) => {
    if (failSaves) throw new Error("cannot write this");
    return save(input);
  },
}));
const { mountEditor } = await import("./mount-editor.tsx");

let sent: ToNativeMessage[];
let root: HTMLElement;
let mounted: { unmount(): void };

type View = {
  state: {
    doc: { textContent: string; content: { size: number } };
    tr: { insertText(text: string, at: number): unknown };
  };
  dispatch(tr: unknown): void;
};
const view = () =>
  (root.querySelector(".ProseMirror") as unknown as { editor: { view: View } }).editor.view;

async function send(message: ToWebMessage) {
  await act(async () => {
    window.dispatchEvent(new MessageEvent("message", { data: encodeMessage(message) }));
  });
}

const open = (docId: string, body: string) =>
  send({
    type: "init",
    docId,
    markdown: body,
    editable: true,
    colorScheme: "light",
    fontScale: 1,
    insets: { top: 0, right: 0, bottom: 0, left: 0 },
  });

beforeEach(async () => {
  sent = [];
  failSaves = false;
  root = document.createElement("div");
  document.body.append(root);
  await act(async () => {
    mounted = mountEditor(root, (message) => sent.push(message));
  });
});

afterEach(async () => {
  await act(async () => mounted.unmount());
  root.remove();
});

test("edits whose save failed come back with their document and are saved then", async () => {
  await open("a", "Hello\n");
  await act(async () => {
    const { state } = view();
    view().dispatch(state.tr.insertText(" world", 6));
  });
  failSaves = true;
  await open("b", "Other\n");
  expect(sent.some((m) => m.type === "error")).toBe(true);
  expect(view().state.doc.textContent).toBe("Other");
  failSaves = false;
  await open("a", "Hello\n");
  expect(view().state.doc.textContent).toBe("Hello world");
  await send({ type: "flush", id: 1 });
  const changes = sent.filter((m) => m.type === "change");
  expect(changes.at(-1)).toMatchObject({ docId: "a", markdown: "Hello world\n" });
});
