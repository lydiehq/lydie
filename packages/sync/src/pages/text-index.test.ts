import { expect, test } from "bun:test";

import * as Y from "yjs";

import { waitFor } from "../../test/wait.ts";
import { createMemoryYjsPersistence } from "../collab/persistence.ts";
import { createTextIndex } from "./text-index.ts";

const pageOf = (words: string) => {
  const doc = new Y.Doc();
  const line = new Y.XmlElement("paragraph");
  line.insert(0, [new Y.XmlText(words)]);
  doc.getXmlFragment("default").insert(0, [line]);
  return doc;
};

test("an open page is indexed from memory, a closed one from its copy, and a forgotten one not at all", async () => {
  const yjs = createMemoryYjsPersistence();
  const loaded: string[] = [];
  const words = new Map<string, string>();
  const open = pageOf("in memory");
  const index = createTextIndex({
    yjs: { ...yjs, load: (id) => (loaded.push(id), yjs.load(id)) },
    texts: {
      put: async (id, text) => void words.set(id, text),
      remove: async (id) => void words.delete(id),
      indexed: async () => [...words.keys()],
      search: async () => [],
    },
    inMemory: (id) => (id === "open" ? open : null),
    settledMs: 1,
    pauseMs: 1,
  });
  for (const id of ["open", "closed", "gone"])
    await index.storage.append(id, Y.encodeStateAsUpdate(pageOf("stored")));
  await index.storage.clear("gone");
  await waitFor(() => words.size === 2, { what: "both pages to be indexed" });
  await index.close();
  expect(Object.fromEntries(words)).toEqual({ open: "in memory", closed: "stored" });
  expect(loaded).toEqual(["closed"]);
});
