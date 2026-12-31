import type * as Y from "yjs";

import type { SyncClient } from "../src/client.ts";
import { edit, editorSchema } from "../src/page.ts";
import { encode } from "../src/protocol.ts";
import type { TestRelay } from "./test-relay.ts";

export const PAGE = "page-1";

export function append(ydoc: Parameters<typeof edit>[0], text: string) {
  edit(ydoc, (tr) => {
    const s = editorSchema();
    tr.insert(tr.doc.content.size, s.node("paragraph", null, [s.text(text)]));
  });
}

// The text of a page's nth block, to type in as an editor does.
export const textOf = (ydoc: Y.Doc, block: number) =>
  (ydoc.getXmlFragment("default").get(block) as Y.XmlElement).get(0) as Y.XmlText;

export async function until(done: () => boolean, what: string) {
  const deadline = Date.now() + 10_000;
  while (!done()) {
    if (Date.now() > deadline) throw new Error(`Timed out waiting for ${what}`);
    await new Promise((resolve) => setImmediate(resolve));
  }
}

// Text that does not compress, `size` characters of it.
export function noise(size: number): string {
  let state = 1;
  return Array.from({ length: size }, () => {
    state = (state * 1103515245 + 12345) & 0x7fffffff;
    return String.fromCharCode(0x4e00 + ((state >> 8) % 20_000));
  }).join("");
}

// Someone who sends what no client would: an update of these bytes.
export async function pushRaw(relay: TestRelay, user: string, doc: string, update: Uint8Array) {
  const before = relay.head;
  const link = relay.transport(user)({ message() {}, close() {} });
  link.send(encode({ type: "hello", history: "", since: 0, model: 1, partly: null }));
  const nothing = { records: [], models: [] };
  link.send(encode({ type: "push", ref: 1, atomic: false, items: [{ doc, update }], ...nothing }));
  await until(() => relay.head > before, "the raw update");
  link.close();
}

export const statesSeen = (client: SyncClient) => {
  const states: string[] = [client.state];
  client.subscribe((event) => event.type === "state" && states.push(event.state));
  return states;
};
