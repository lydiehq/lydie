import { afterEach, expect, spyOn, test } from "bun:test";

import { Awareness } from "y-protocols/awareness";
import * as Y from "yjs";

import { startTestCollabServer } from "../test/collab-server.ts";
import { waitFor } from "../test/wait.ts";
import { createCollab } from "./collab/collab.ts";
import type { CollabDocument } from "./collab/collab.ts";
import { createMemoryYjsPersistence } from "./collab/persistence.ts";
import type { YjsPersistence } from "./collab/persistence.ts";
import { createRelay } from "./pages/relay.ts";
import type { Replica, ReplicaAnswer } from "./pages/relay.ts";

const cleanups: (() => unknown)[] = [];
afterEach(async () => {
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup();
});

// What was logged, which is not printed.
function heard() {
  const spy = spyOn(console, "error").mockImplementation(() => {});
  cleanups.push(() => spy.mockRestore());
  return () => spy.mock.calls.map(([line]) => String(line));
}

function textOf(updates: readonly Uint8Array[]) {
  const doc = new Y.Doc();
  for (const update of updates) Y.applyUpdate(doc, update);
  return doc.getText("body").toJSON();
}

async function openPage(persistence: YjsPersistence) {
  const server = await startTestCollabServer();
  cleanups.push(() => server.stop());
  const collab = createCollab({
    token: async () => ({
      url: server.url,
      token: "alice",
      expiresAt: new Date(Date.now() + 900_000).toISOString(),
    }),
    persistence,
    flushMs: 20,
  });
  cleanups.push(() => collab.close());
  const page = collab.open("page");
  await page.whenSynced();
  const type = (letter: string) => page.ydoc.getText("body").insert(0, letter);
  return { server, page, type };
}

// Someone who follows the page's state fails, the `at`th time something is said while a letter is typed.
function failOnce(page: CollabDocument, at: number) {
  let left = at;
  cleanups.push(
    page.state.subscribe(() => {
      if (--left === 0) throw new Error("planted");
    }),
  );
  return () => left <= 0;
}

test.each([
  ["as the letter is written down", 1],
  ["as the letter is counted", 2],
])("a listener that fails %s costs no letter", async (_when, at) => {
  const lines = heard();
  const persistence = createMemoryYjsPersistence();
  const { server, page, type } = await openPage(persistence);
  const hasFailed = failOnce(page, at);
  expect(() => type("a")).not.toThrow();
  expect(hasFailed()).toBe(true);
  type("b");
  await waitFor(async () => (await server.text("page")) === "ba", { what: "both to be sent" });
  await waitFor(async () => textOf(await persistence.load("page")) === "ba", {
    what: "both to be stored",
  });
  await page.whenSynced();
  expect(await persistence.dirty()).toEqual([]);
  expect(lines().filter((line) => line.startsWith("sync: "))).toHaveLength(1);
});

test("a letter whose handling failed is stored, and marked unsent, without another one", async () => {
  heard();
  const persistence = createMemoryYjsPersistence();
  const { server, page, type } = await openPage(persistence);
  await server.stop();
  await waitFor(() => page.state.get().status !== "synced", { what: "the connection to go" });
  failOnce(page, 1);
  type("a");
  await waitFor(async () => textOf(await persistence.load("page")) === "a", { what: "it" });
  expect(await persistence.dirty()).toEqual(["page"]);
});

test("what the relay fails to pass on reaches the native view all the same", async () => {
  const lines = heard();
  const view = new Y.Doc();
  const answer: ReplicaAnswer = {
    yjs: [],
    awareness: [],
    editable: true,
    reason: null,
    gap: false,
  };
  const take = async (updates: string[]) => {
    for (const update of updates) Y.applyUpdate(view, Uint8Array.fromBase64(update));
    return answer;
  };
  const replica: Replica = {
    open: ({ state }) => take([state!]),
    applyUpdates: take,
    applyAwareness: async () => answer,
    tick: async () => answer,
    stateVector: async () => Y.encodeStateVector(view).toBase64(),
    state: async (vector) => Y.encodeStateAsUpdate(view, Uint8Array.fromBase64(vector)).toBase64(),
    close: async () => answer,
  };
  const ydoc = new Y.Doc();
  const awareness = new Awareness(ydoc);
  cleanups.push(() => awareness.destroy());
  const relay = createRelay({
    ydoc,
    awareness,
    user: { name: "Ana", color: "#0090ff" },
    replica,
    editable: true,
    onChange: () => {},
  });
  cleanups.push(() => relay.close());
  await waitFor(() => relay.state().kind === "open");
  await relay.flush();

  // The one step of its listener that can be made to fail.
  const { push } = Array.prototype;
  let isPlanted = false;
  ydoc.on("beforeTransaction", () => {
    Array.prototype.push = function (...items: unknown[]) {
      if (!isPlanted && items[0] instanceof Uint8Array) {
        isPlanted = true;
        throw new Error("planted");
      }
      return push.apply(this, items);
    };
  });
  try {
    ydoc.getText("body").insert(0, "a");
  } finally {
    Array.prototype.push = push;
    (ydoc as unknown as { _observers: Map<string, unknown> })._observers.delete(
      "beforeTransaction",
    );
  }
  expect(isPlanted).toBe(true);
  await waitFor(() => view.getText("body").toJSON() === "a", { what: "the letter that failed" });
  ydoc.getText("body").insert(0, "b");
  await waitFor(() => view.getText("body").toJSON() === "ba", { what: "the next one" });
  expect(lines()).toHaveLength(1);
});

test.each(["fails to be handled", "is refused by the disk"])(
  "what is typed while the page loads, and %s, does not replace what was stored",
  async (how) => {
    heard();
    const disk = createMemoryYjsPersistence();
    const before = new Y.Doc();
    before.getText("body").insert(0, "never sent");
    await disk.append("page", Y.encodeStateAsUpdate(before));
    await disk.setDirty("page", true);
    let isRead = () => {};
    let refusals = how === "is refused by the disk" ? 1 : 0;
    const collab = createCollab({
      token: () => new Promise(() => {}),
      flushMs: 5,
      persistence: {
        ...disk,
        load: async (id) => {
          await new Promise<void>((resolve) => (isRead = resolve));
          return disk.load(id);
        },
        append: async (id, update) => {
          if (refusals-- > 0) throw new Error("disk is full");
          await disk.append(id, update);
        },
      },
    });
    cleanups.push(() => collab.close());
    const page = collab.open("page");
    if (how === "fails to be handled") failOnce(page, 1);
    page.ydoc.getText("body").insert(0, "typed, ");
    await waitFor(async () => textOf(await disk.load("page")).includes("typed"), {
      what: "it to be stored",
    });
    expect(textOf(await disk.load("page"))).toContain("never sent");
    isRead();
    await page.loaded;
    expect(page.ydoc.getText("body").toJSON()).toContain("never sent");
  },
);
