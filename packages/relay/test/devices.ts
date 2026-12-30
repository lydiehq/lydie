import type { SyncClient } from "../src/client.ts";
import { edit, editorSchema } from "../src/page.ts";

export const PAGE = "page-1";

export function append(ydoc: Parameters<typeof edit>[0], text: string) {
  edit(ydoc, (tr) => {
    const s = editorSchema();
    tr.insert(tr.doc.content.size, s.node("paragraph", null, [s.text(text)]));
  });
}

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

export const statesSeen = (client: SyncClient) => {
  const states: string[] = [client.state];
  client.subscribe((event) => event.type === "state" && states.push(event.state));
  return states;
};
