import { afterEach, describe, expect, test } from "bun:test";

import * as Y from "yjs";

import { startTestCollabServer } from "../../test/collab-server.ts";
import { waitFor } from "../../test/wait.ts";
import { ApiError } from "../http.ts";
import { createObservable } from "../types.ts";
import { createCollab } from "./collab.ts";
import type { Collab, CollabDocument } from "./collab.ts";
import { createMemoryYjsPersistence } from "./persistence.ts";
import type { YjsPersistence } from "./persistence.ts";

const cleanups: Array<() => Promise<void> | void> = [];
afterEach(async () => {
  for (const fn of cleanups.splice(0).reverse()) await fn();
});

async function server() {
  const s = await startTestCollabServer();
  cleanups.push(() => s.stop());
  return s;
}

function client(
  s: { url: string },
  user: string,
  persistence: YjsPersistence = createMemoryYjsPersistence(),
  tokens?: () => string,
  gate?: (docId: string, signal: AbortSignal) => Promise<void>,
): Collab {
  let n = 0;
  const collab = createCollab({
    ...(gate ? { gate } : {}),
    token: async () => ({
      url: s.url,
      token: tokens ? tokens() : `${user}#${n++}`,
      expiresAt: new Date(Date.now() + 900_000).toISOString(),
    }),
    persistence,
    user: { name: user, color: "#0090ff" },
    reconnect: { delayMs: 50, maxDelayMs: 200 },
    idleDisconnectMs: 0,
  });
  cleanups.push(() => collab.close());
  return collab;
}

const text = (doc: CollabDocument) => doc.ydoc.getText("body").toJSON();
const status = (doc: CollabDocument) => doc.state.get().status;

describe("collab provider", () => {
  test("a page opened as the idle connection closes connects", async () => {
    const s = await server();
    let onClosing = () => {};
    const polyfill = class extends WebSocket {
      override close(code?: number, reason?: string) {
        super.close(code, reason);
        onClosing();
      }
    };
    const collab = createCollab({
      token: async () => ({
        url: s.url,
        token: "alice",
        expiresAt: new Date(Date.now() + 900_000).toISOString(),
      }),
      persistence: createMemoryYjsPersistence(),
      idleDisconnectMs: 0,
      WebSocketPolyfill: polyfill,
    });
    cleanups.push(() => collab.close());
    const first = collab.open("page");
    await first.whenSynced();
    const again = new Promise<CollabDocument>((resolve) => {
      onClosing = () => {
        onClosing = () => {};
        resolve(collab.open("page"));
      };
    });
    first.release();
    const page = await again;
    await page.whenSynced(3_000);
    page.ydoc.getText("body").insert(0, "typed");
    await waitFor(() => !page.state.get().unsent, { what: "it to be sent" });
  });

  test("a gated document is edited and kept locally, and connects once the gate opens", async () => {
    const s = await server();
    const persistence = createMemoryYjsPersistence();
    let open!: () => void;
    const gated = new Promise<void>((resolve) => (open = resolve));
    const a = client(s, "alice", persistence, undefined, () => gated).open("new-doc");
    await a.loaded;
    a.ydoc.getText("body").insert(0, "typed before the server knew");
    // Proves no socket opens while the gate is shut.
    await new Promise((r) => setTimeout(r, 150));
    expect(status(a)).toBe("offline");
    expect(s.sockets()).toBe(0);
    expect(await persistence.dirty()).toEqual(["new-doc"]);
    // Written within the flush interval.
    await waitFor(async () => (await persistence.load("new-doc")).length > 0, {
      what: "the edit to be stored",
    });
    open();
    await a.whenSynced();
    const b = client(s, "bob").open("new-doc");
    await b.whenSynced();
    expect(text(b)).toBe("typed before the server knew");
  });

  test("forgets a stored body the user can no longer read, unless it is open or has unsent edits", async () => {
    const persistence = createMemoryYjsPersistence();
    for (const id of ["readable", "revoked", "revoked-edited", "revoked-open"]) {
      await persistence.append(id, Y.encodeStateAsUpdate(new Y.Doc()));
    }
    await persistence.setDirty("revoked-edited", true);
    const collab = createCollab({ token: () => new Promise(() => {}), persistence });
    cleanups.push(() => collab.close());
    const open = collab.open("revoked-open");
    await open.loaded;
    const forgotten = await collab.forgetUnreadable(async () => new Set(["readable"]));
    expect(forgotten).toEqual(["revoked"]);
    expect((await persistence.stored()).sort()).toEqual([
      "readable",
      "revoked-edited",
      "revoked-open",
    ]);
    open.release();
  });

  test("typing over a good connection marks the copy once, and closing says that all was sent", async () => {
    const s = await server();
    const persistence = createMemoryYjsPersistence();
    const marks: boolean[] = [];
    const heard: YjsPersistence = {
      ...persistence,
      setDirty: (id, dirty) => (marks.push(dirty), persistence.setDirty(id, dirty)),
    };
    const doc = client(s, "alice", heard).open("page");
    await waitFor(() => status(doc) === "synced", { what: "the page to sync" });
    for (const letter of "word") {
      doc.ydoc.getText("body").insert(0, letter);
      await waitFor(() => !doc.state.get().unsent, { what: "the letter to be sent" });
    }
    expect(marks).toEqual([true]);
    doc.release();
    await waitFor(() => marks.length > 1, { what: "the mark to go" });
    expect(marks).toEqual([true, false]);
    expect(await persistence.dirty()).toEqual([]);
  });

  test("a mark the disk refused to take off goes later, and never that of text typed since", async () => {
    const s = await server();
    const persistence = createMemoryYjsPersistence();
    let refusals = 0;
    const flaky: YjsPersistence = {
      ...persistence,
      setDirty: async (id, dirty) => {
        if (!dirty && refusals-- > 0) throw new Error("disk is full");
        await persistence.setDirty(id, dirty);
      },
    };
    let gate = Promise.resolve();
    const collab = client(s, "alice", flaky, undefined, () => gate);
    // Keeps the connection.
    const beside = collab.open("beside");
    await waitFor(() => status(beside) === "synced", { what: "the page beside to sync" });
    const write = async (words: string) => {
      const doc = collab.open("page");
      await waitFor(() => status(doc) === "synced", { what: "the page to sync" });
      doc.ydoc.getText("body").insert(0, words);
      await waitFor(() => !doc.state.get().unsent, { what: "the words to be sent" });
      return doc;
    };
    refusals = 1;
    (await write("one")).release();
    await waitFor(async () => (await persistence.dirty()).length === 0, { what: "the mark to go" });

    refusals = 1;
    (await write("two")).release();
    gate = new Promise(() => {});
    const again = collab.open("page");
    await again.loaded;
    again.ydoc.getText("body").insert(0, "three");
    // Longer than the closed page waits before it tries again.
    await new Promise((r) => setTimeout(r, 300));
    expect(await persistence.dirty()).toEqual(["page"]);
    again.release();
  });

  test("another window that says all was sent does not take the mark off what is typed here", async () => {
    const s = await server();
    const disk = createMemoryYjsPersistence();
    const here = client(s, "alice", disk).open("page");
    await waitFor(() => status(here) === "synced", { what: "the page to sync" });
    here.ydoc.getText("body").insert(0, "sent ");
    await waitFor(() => !here.state.get().unsent, { what: "it to be sent" });
    // Within the two seconds in which this window leaves its own mark.
    await disk.setDirty("page", false);
    await s.stop();
    await waitFor(() => status(here) !== "synced", { what: "the connection to go" });
    here.ydoc.getText("body").insert(0, "not sent ");
    await waitFor(async () => (await disk.dirty()).length === 1, { what: "the mark" });
  });

  test("what is typed in an open page after its copy was purged is marked unsent again", async () => {
    const disk = createMemoryYjsPersistence();
    const doc = client({ url: "ws://127.0.0.1:9" }, "alice", disk).open("page");
    await doc.loaded;
    doc.ydoc.getText("body").insert(0, "before ");
    await waitFor(async () => (await disk.load("page")).length > 0, { what: "it to be stored" });
    await disk.clear("page");
    doc.ydoc.getText("body").insert(0, "after ");
    await waitFor(async () => (await disk.load("page")).length > 0, { what: "it to be stored" });
    expect(await disk.dirty()).toEqual(["page"]);
  });

  test("unsent text does not wait for its mark to be written again", async () => {
    const s = await startTestCollabServer(0, { messageDelayMs: 700 });
    cleanups.push(() => s.stop());
    const disk = createMemoryYjsPersistence();
    const order: string[] = [];
    const heard: YjsPersistence = {
      ...disk,
      setDirty: (id, dirty) => (order.push(`mark ${dirty}`), disk.setDirty(id, dirty)),
      append: (id, update) => (order.push("text"), disk.append(id, update)),
    };
    const doc = client(s, "alice", heard).open("page");
    await waitFor(() => status(doc) === "synced", { what: "the page to sync" });
    order.length = 0;
    doc.ydoc.getText("body").insert(0, "one ");
    await waitFor(() => order.length >= 3, { what: "both to be written" });
    expect(order.slice(0, 3)).toEqual(["mark true", "text", "mark true"]);
  });

  test("a mark the disk refused to write again still goes once all was sent", async () => {
    // Slower than what is typed takes to be written down.
    const s = await startTestCollabServer(0, { messageDelayMs: 700 });
    cleanups.push(() => s.stop());
    const disk = createMemoryYjsPersistence();
    let isFull = false;
    let refused = 0;
    const flaky: YjsPersistence = {
      ...disk,
      setDirty: async (id, dirty) => {
        if (isFull && ++refused) throw new Error("disk is full");
        await disk.setDirty(id, dirty);
      },
    };
    const doc = client(s, "alice", flaky).open("page");
    await waitFor(() => status(doc) === "synced", { what: "the page to sync" });
    doc.ydoc.getText("body").insert(0, "one ");
    await waitFor(() => !doc.state.get().unsent, { what: "it to be sent" });
    isFull = true;
    doc.ydoc.getText("body").insert(0, "two ");
    await waitFor(() => refused > 0 && !doc.state.get().unsent, { what: "it to be sent too" });
    isFull = false;
    await waitFor(async () => (await disk.dirty()).length === 0, { what: "the mark to go" });
    // The server's delay and the mark's own come to over 6 s, more than `bun test` allows by itself.
  }, 30_000);

  test("a page closed twice does not unmark, late, what is typed in it the third time", async () => {
    const s = await server();
    const disk = createMemoryYjsPersistence();
    let finish = () => {};
    const slow: YjsPersistence = {
      ...disk,
      setDirty: async (id, dirty) => {
        if (!dirty) await new Promise<void>((resolve) => (finish = resolve));
        await disk.setDirty(id, dirty);
      },
    };
    let gate = Promise.resolve();
    const collab = client(s, "alice", slow, undefined, () => gate);
    const first = collab.open("page");
    await waitFor(() => status(first) === "synced", { what: "the page to sync" });
    first.ydoc.getText("body").insert(0, "one ");
    await waitFor(() => !first.state.get().unsent, { what: "it to be sent" });
    first.release();
    gate = new Promise(() => {});
    collab.open("page").release();
    const third = collab.open("page");
    let isLoaded = false;
    void third.loaded.then(() => (isLoaded = true));
    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(isLoaded).toBe(false);
    finish();
    await third.loaded;
    third.ydoc.getText("body").insert(0, "three ");
    await waitFor(async () => (await disk.dirty()).length === 1, { what: "the mark" });
    third.release();
  });

  test("a page written in and closed while it is asked about keeps its copy", async () => {
    const persistence = createMemoryYjsPersistence();
    await persistence.append("page", Y.encodeStateAsUpdate(new Y.Doc()));
    const collab = createCollab({ token: () => new Promise(() => {}), persistence });
    cleanups.push(() => collab.close());
    const forgotten = await collab.forgetUnreadable(async () => {
      const doc = collab.open("page");
      await doc.loaded;
      doc.ydoc.getText("body").insert(0, "typed meanwhile");
      doc.release();
      await waitFor(() => !("page" in collab.status.get().documents), { what: "it to be closed" });
      return new Set();
    });
    expect(forgotten).toEqual([]);
    expect(await persistence.dirty()).toEqual(["page"]);
    expect((await persistence.load("page")).length).toBeGreaterThan(0);
  });

  test("stores a burst of updates as one merged write, and what is left when it closes", async () => {
    const persistence = createMemoryYjsPersistence();
    const writes: number[] = [];
    const counted: YjsPersistence = {
      ...persistence,
      append: (docId, update) => (writes.push(update.length), persistence.append(docId, update)),
    };
    const collab = createCollab({
      token: () => new Promise(() => {}),
      persistence: counted,
      flushMs: 50,
    });
    const doc = collab.open("burst");
    await doc.loaded;
    const body = doc.ydoc.getText("body");
    for (const ch of "typing") body.insert(body.length, ch);
    await waitFor(() => writes.length > 0, { what: "the merged write" });
    expect(writes).toHaveLength(1);
    body.insert(body.length, " more");
    doc.release();
    await collab.close();
    expect(writes).toHaveLength(2);
    const copy = createCollab({ token: () => new Promise(() => {}), persistence });
    const again = copy.open("burst");
    await again.loaded;
    expect(again.ydoc.getText("body").toJSON()).toBe("typing more");
    await copy.close();
  });

  test("a write that failed is made up for by the next one, so nothing typed offline is lost", async () => {
    const persistence = createMemoryYjsPersistence();
    let failures = 1;
    const flaky: YjsPersistence = {
      ...persistence,
      append: async (docId, update) => {
        if (failures-- > 0) throw new Error("database is locked");
        await persistence.append(docId, update);
      },
    };
    const offline = () => createCollab({ token: () => new Promise(() => {}), persistence: flaky });
    const collab = offline();
    const doc = collab.open("doc-locked");
    await doc.loaded;
    const body = doc.ydoc.getText("body");
    body.insert(0, "one");
    await collab.flush();
    expect(await persistence.load("doc-locked")).toEqual([]);
    body.insert(3, " two");
    await collab.close();
    const copy = offline();
    cleanups.push(() => copy.close());
    const again = copy.open("doc-locked");
    await again.loaded;
    expect(text(again)).toBe("one two");
  });

  test("a write that failed is tried again as the document closes, without another edit", async () => {
    const persistence = createMemoryYjsPersistence();
    let failures = 1;
    const collab = createCollab({
      token: () => new Promise(() => {}),
      persistence: {
        ...persistence,
        append: async (docId, update) => {
          if (failures-- > 0) throw new Error("database is locked");
          await persistence.append(docId, update);
        },
      },
    });
    const doc = collab.open("doc-last");
    await doc.loaded;
    doc.ydoc.getText("body").insert(0, "last words");
    await collab.flush();
    await collab.close();
    const copy = new Y.Doc();
    for (const update of await persistence.load("doc-last")) Y.applyUpdate(copy, update);
    expect(copy.getText("body").toJSON()).toBe("last words");
  });

  // A device whose disk takes nothing while `isFull`.
  function fullDisk() {
    const persistence = createMemoryYjsPersistence();
    const disk = { isFull: true, refused: 0 };
    const orFull =
      <A extends unknown[]>(write: (...args: A) => Promise<void>) =>
      async (...args: A) => {
        if (disk.isFull) {
          disk.refused++;
          throw new Error("database or disk is full");
        }
        await write(...args);
      };
    const full: YjsPersistence = {
      ...persistence,
      append: orFull(persistence.append),
      replace: orFull(persistence.replace),
      setDirty: orFull(persistence.setDirty),
    };
    const stored = async (docId: string) => {
      const copy = new Y.Doc();
      for (const update of await persistence.load(docId)) Y.applyUpdate(copy, update);
      return copy.getText("body").toJSON();
    };
    return { persistence, full, disk, stored };
  }

  test("typing that the disk does not take is said to be unsafe, until the disk takes it", async () => {
    const { full, disk, stored } = fullDisk();
    const collab = createCollab({
      token: () => new Promise(() => {}),
      persistence: full,
      flushMs: 5,
    });
    cleanups.push(() => collab.close());
    const doc = collab.open("page");
    await doc.loaded;
    expect(doc.state.get().isUnsafe).toBe(false);
    doc.ydoc.getText("body").insert(0, "typed");
    await waitFor(() => doc.state.get().isUnsafe, { what: "it to be said" });
    disk.isFull = false;
    await waitFor(() => !doc.state.get().isUnsafe, { what: "it to be over" });
    expect(await stored("page")).toBe("typed");
  });

  test("typing that the server has is not unsafe, whatever the disk does", async () => {
    const s = await server();
    const { full, disk } = fullDisk();
    const collab = createCollab({
      token: async () => ({
        url: s.url,
        token: "alice",
        expiresAt: new Date(Date.now() + 900_000).toISOString(),
      }),
      persistence: full,
      flushMs: 1,
    });
    cleanups.push(() => collab.close());
    const doc = collab.open("page");
    await waitFor(() => status(doc) === "synced");
    doc.ydoc.getText("body").insert(0, "typed");
    await waitFor(() => !doc.state.get().unsent, { what: "the server to have it" });
    const before = disk.refused;
    await waitFor(() => disk.refused >= before + 4, { what: "the disk to go on refusing" });
    expect(doc.state.get()).toMatchObject({ unsent: false, isUnsafe: false });
  });

  test("text the server does not confirm is said to be unsent until it does, or the page closes", async () => {
    const s = await server();
    let letThrough = () => {};
    const gate = () => new Promise<void>((resolve) => (letThrough = resolve));
    const collab = client(s, "alice", undefined, undefined, gate);
    const doc = collab.open("page");
    await doc.loaded;
    expect(collab.hasUnsentText.get()).toBe(false);
    doc.ydoc.getText("body").insert(0, "typed");
    await waitFor(() => collab.hasUnsentText.get(), { what: "it to be said" });
    letThrough();
    await waitFor(() => !collab.hasUnsentText.get(), { what: "it to be over" });
    expect(doc.state.get()).toMatchObject({ status: "synced", unsent: false });

    const other = collab.open("other");
    await other.loaded;
    other.ydoc.getText("body").insert(0, "typed");
    await waitFor(() => collab.hasUnsentText.get(), { what: "the other page" });
    other.release();
    await waitFor(() => !collab.hasUnsentText.get(), { what: "the page to be gone" });
  });

  test("typing that is confirmed as it goes is never said to be unsent", async () => {
    const s = await server();
    const collab = client(s, "alice");
    const doc = collab.open("page");
    await waitFor(() => status(doc) === "synced");
    let marks = 0;
    let said = 0;
    doc.state.subscribe(({ unsent }) => unsent && marks++);
    collab.hasUnsentText.subscribe(() => said++);
    // Longer in all than one letter may take.
    const end = Date.now() + 1_500;
    while (Date.now() < end) {
      doc.ydoc.getText("body").insert(0, "a");
      await waitFor(() => !doc.state.get().unsent, { what: "the letter to be confirmed" });
    }
    expect(marks).toBeGreaterThan(1);
    expect(said).toBe(0);
  });

  // simulation/found/text-lost-when-the-last-write-fails.json
  test("text whose last write failed as its page closed is stored once the disk takes it", async () => {
    const { persistence, full, disk, stored } = fullDisk();
    const collab = createCollab({ token: () => new Promise(() => {}), persistence: full });
    cleanups.push(() => collab.close());
    const doc = collab.open("doc-full");
    await doc.loaded;
    doc.ydoc.getText("body").insert(0, "typed last");
    doc.release();
    const isUnsafe = () => collab.status.get().documents["doc-full"]?.isUnsafe;
    await waitFor(isUnsafe, { what: "it to be said of the closed page too" });
    disk.isFull = false;
    await waitFor(async () => (await stored("doc-full")) === "typed last");
    expect(await persistence.dirty()).toEqual(["doc-full"]);
    await waitFor(() => !("doc-full" in collab.status.get().documents));
  });

  // simulation/found/text-lost-when-the-disk-is-full-at-quit.json
  test("what arrives in a line that was just deleted is passed on, and not kept for good", async () => {
    const s = await server();
    const persistence = createMemoryYjsPersistence();
    const gate = () => new Promise<void>(() => {});
    const page = client(s, "alice", persistence, undefined, gate).open("page");
    await page.loaded;
    const { ydoc } = page;
    const words = (update: Uint8Array) =>
      Y.decodeUpdate(update).structs.flatMap((struct) =>
        "content" in struct && struct.content instanceof Y.ContentString
          ? [struct.content.str]
          : [],
      );
    const line = new Y.XmlElement("paragraph");
    line.insert(0, [new Y.XmlText("line")]);
    const lines = ydoc.getXmlFragment("default");
    lines.insert(0, [line]);
    const other = new Y.Doc();
    Y.applyUpdate(other, Y.encodeStateAsUpdate(ydoc));
    const before = Y.encodeStateVector(other);
    const same = other.getXmlFragment("default").get(0) as Y.XmlElement;
    (same.get(0) as Y.XmlText).insert(4, " late");
    const late = Y.encodeStateAsUpdate(other, before);

    lines.delete(0, 1);
    const passed: Uint8Array[] = [];
    ydoc.on("update", (update: Uint8Array) => passed.push(update));
    Y.applyUpdate(ydoc, late, "from elsewhere");
    expect(passed.flatMap(words)).toEqual([" late"]);

    page.release();
    const again = client(s, "alice", persistence, undefined, gate).open("page");
    await waitFor(async () => (await persistence.load("page")).length > 0, { what: "the page" });
    await again.loaded;
    expect(words(Y.encodeStateAsUpdate(again.ydoc))).toEqual([]);
  });

  test("a page left open clears its deleted lines once it is quiet, unless it is offline", async () => {
    const s = await server();
    const open = async (user: string, isOffline: boolean) => {
      const collab = createCollab({
        token: async () => ({
          url: s.url,
          token: user,
          expiresAt: new Date(Date.now() + 900_000).toISOString(),
        }),
        ...(isOffline ? { gate: () => new Promise<void>(() => {}) } : {}),
        persistence: createMemoryYjsPersistence(),
        clearDeletedMs: 20,
      });
      cleanups.push(() => collab.close());
      const doc = collab.open(`page-${user}`);
      await doc.loaded;
      const line = new Y.XmlElement("paragraph");
      line.insert(0, [new Y.XmlText("a deleted line")]);
      doc.ydoc.getXmlFragment("default").insert(0, [line]);
      doc.ydoc.getXmlFragment("default").delete(0, 1);
      return () => new TextDecoder().decode(Y.encodeStateAsUpdate(doc.ydoc));
    };
    const offline = await open("alice", true);
    const online = await open("bob", false);
    expect(online()).toContain("a deleted line");
    await waitFor(() => !online().includes("a deleted line"), { what: "the line to be cleared" });
    expect(offline()).toContain("a deleted line");
  });

  test("closing everything waits for a full disk to take the text", async () => {
    const { persistence, full, disk, stored } = fullDisk();
    const collab = createCollab({ token: () => new Promise(() => {}), persistence: full });
    const doc = collab.open("doc-quit");
    await doc.loaded;
    doc.ydoc.getText("body").insert(0, "typed last");
    const closed = collab.close();
    await waitFor(() => disk.refused >= 3, { what: "the write to be tried again" });
    disk.isFull = false;
    await closed;
    expect(await stored("doc-quit")).toBe("typed last");
    expect(await persistence.dirty()).toEqual(["doc-quit"]);
  });

  test("a page opened again while its text could not be stored has the text, and stores it", async () => {
    const { persistence, full, disk, stored } = fullDisk();
    const collab = createCollab({ token: () => new Promise(() => {}), persistence: full });
    cleanups.push(() => collab.close());
    const first = collab.open("doc-back");
    await first.loaded;
    first.ydoc.getText("body").insert(0, "typed");
    first.release();
    await waitFor(() => disk.refused >= 2);
    const again = collab.open("doc-back");
    await again.loaded;
    expect(text(again)).toBe("typed");
    again.ydoc.getText("body").insert(5, " more");
    disk.isFull = false;
    await waitFor(async () => (await stored("doc-back")) === "typed more");
    expect(await persistence.dirty()).toEqual(["doc-back"]);
  });

  // simulation/found/sent-text-stays-marked-unsent.json
  test("text the server took is not left marked unsent by one failed write", async () => {
    const s = await server();
    const persistence = createMemoryYjsPersistence();
    let failures = 1;
    const collab = client(s, "ada", {
      ...persistence,
      setDirty: async (docId, dirty) => {
        if (!dirty && failures-- > 0) throw new Error("database is locked");
        await persistence.setDirty(docId, dirty);
      },
    });
    const doc = collab.open("doc-mark");
    await doc.whenSynced();
    doc.ydoc.getText("body").insert(0, "typed");
    await waitFor(() => failures <= 0);
    await waitFor(async () => (await persistence.dirty()).length === 0);
    expect(doc.state.get().unsent).toBe(false);
  });

  test("a write that failed is tried again by itself while the page is open", async () => {
    const { full, disk, stored } = fullDisk();
    const collab = createCollab({
      token: () => new Promise(() => {}),
      persistence: full,
      flushMs: 10,
    });
    cleanups.push(() => collab.close());
    const doc = collab.open("doc-open");
    await doc.loaded;
    doc.ydoc.getText("body").insert(0, "typed once");
    await waitFor(() => disk.refused >= 3);
    disk.isFull = false;
    await waitFor(async () => (await stored("doc-open")) === "typed once");
  });

  test("a write that fails as access ends does not bring the copy back", async () => {
    const s = await server();
    const persistence = createMemoryYjsPersistence();
    let fail = (_: Error) => {};
    let held = false;
    const slow: YjsPersistence = {
      ...persistence,
      append: (docId, update) =>
        held ? new Promise((_, reject) => (fail = reject)) : persistence.append(docId, update),
    };
    const collab = client(s, "bob", slow);
    const doc = collab.open("doc-ended");
    const theirs = client(s, "ann").open("doc-ended");
    await Promise.all([doc.whenSynced(), theirs.whenSynced()]);
    held = true;
    theirs.ydoc.getText("body").insert(0, "secret");
    await waitFor(() => text(doc) === "secret");
    void collab.flush();
    s.setAccess("bob", "doc-ended", "none");
    s.recheck();
    await waitFor(() => status(doc) === "unavailable");
    fail(new Error("database is locked"));
    await collab.close();
    expect(await persistence.stored()).toEqual([]);
  });

  test("a document closed and opened again at once has what was typed last", async () => {
    const collab = createCollab({
      token: () => new Promise(() => {}),
      persistence: createMemoryYjsPersistence(),
    });
    cleanups.push(() => collab.close());
    const first = collab.open("doc-again");
    await first.loaded;
    first.ydoc.getText("body").insert(0, "typed last");
    first.release();
    const second = collab.open("doc-again");
    await second.loaded;
    expect(text(second)).toBe("typed last");
  });

  test("a copy that cannot be read, of a page nobody waits for, is no unhandled rejection", async () => {
    const unhandled: unknown[] = [];
    const note = (error: unknown) => unhandled.push(error);
    process.on("unhandledRejection", note);
    cleanups.push(() => void process.off("unhandledRejection", note));
    const collab = createCollab({
      token: () => new Promise(() => {}),
      persistence: {
        ...createMemoryYjsPersistence(),
        load: () => Promise.reject(new Error("disk is gone")),
      },
    });
    cleanups.push(() => collab.close());
    void collab.warm("doc-warmed");
    await waitFor(() => collab.status.get().documents["doc-warmed"]?.reason === "disk is gone");
    await new Promise((resolve) => setImmediate(resolve));
    expect(unhandled).toEqual([]);
  });

  test("the token is fetched while the page waits for the server to have it", async () => {
    const s = await server();
    let tokens = 0;
    let letIn = () => {};
    const waiting = new Promise<void>((resolve) => (letIn = resolve));
    const count = () => `alice#${tokens++}`;
    const collab = client(s, "alice", undefined, count, () => waiting);
    const doc = collab.open("page");
    await waitFor(() => tokens === 1, { what: "the token" });
    letIn();
    await doc.whenSynced();
    expect(tokens).toBe(1);
  });

  test("an empty page the server gave is here the next time, without the server", async () => {
    const s = await server();
    const persistence = createMemoryYjsPersistence();
    const first = client(s, "alice", persistence);
    const doc = first.open("page");
    await doc.whenSynced();
    doc.release();
    await first.close();
    const offline = createCollab({ token: () => new Promise(() => {}), persistence });
    cleanups.push(() => offline.close());
    const again = offline.open("page");
    await again.loaded;
    expect(again.hasBody()).toBe(true);
  });

  test("releasing a gated document stops waiting and keeps its edits", async () => {
    const s = await server();
    const persistence = createMemoryYjsPersistence();
    let aborted = false;
    const collab = client(s, "alice", persistence, undefined, (_id, signal) => {
      return new Promise<void>((_, reject) =>
        signal.addEventListener("abort", () => {
          aborted = true;
          reject(new Error("aborted"));
        }),
      );
    });
    const doc = collab.open("offline-doc");
    await doc.loaded;
    doc.ydoc.getText("body").insert(0, "kept");
    doc.release();
    await waitFor(() => aborted, { what: "the gate to be aborted" });
    expect(await persistence.dirty()).toEqual(["offline-doc"]);
  });

  test("two clients converge, with presence", async () => {
    const s = await server();
    const a = client(s, "alice").open("doc-1");
    const b = client(s, "bob").open("doc-1");
    await a.whenSynced();
    await b.whenSynced();
    a.ydoc.getText("body").insert(0, "Hello");
    await waitFor(() => text(b) === "Hello", { what: "A's edit on B" });
    b.ydoc.getText("body").insert(5, " world");
    await waitFor(() => text(a) === "Hello world", { what: "B's edit on A" });
    await waitFor(
      () =>
        [...a.awareness.getStates().values()].some(
          (state) => (state as { user?: { name: string } }).user?.name === "bob",
        ),
      { what: "B's presence on A" },
    );
    expect(status(a)).toBe("synced");
  });

  test("multiplexes every document over one socket", async () => {
    const s = await server();
    const collab = client(s, "alice");
    const docs = ["d1", "d2", "d3"].map((id) => collab.open(id));
    await Promise.all(docs.map((d) => d.whenSynced()));
    expect(s.sockets()).toBe(1);
    expect(collab.status.get().connection).toBe("connected");
    expect(Object.keys(collab.status.get().documents).sort()).toEqual(["d1", "d2", "d3"]);
  });

  test("an edit made offline survives a restart and syncs when the server is back", async () => {
    const s = await server();
    const persistence = createMemoryYjsPersistence();
    // Seed the document on the server, then go offline.
    const first = client(s, "alice", persistence);
    const doc = first.open("doc-2");
    await doc.whenSynced();
    doc.ydoc.getText("body").insert(0, "online.");
    await doc.whenSynced();
    await s.stop();
    await waitFor(() => status(doc) === "offline" || status(doc) === "connecting", {
      what: "offline status",
    });
    doc.ydoc.getText("body").insert(7, " offline edit.");
    expect(doc.state.get().unsyncedChanges).toBeGreaterThan(0);
    // "Restart": the app closes; nothing reached the server.
    await first.close();
    expect(await persistence.dirty()).toEqual(["doc-2"]);

    await s.restart();
    const second = client(s, "alice", persistence);
    // Not even opened by the user: pushPending connects the dirty document.
    const pushed = await second.pushPending(10_000);
    expect(pushed).toEqual({ pushed: ["doc-2"], pending: [] });
    expect(await s.text("doc-2")).toBe("online. offline edit.");
    expect(await persistence.dirty()).toEqual([]);
  });

  test("reconnects with backoff after the server goes away", async () => {
    const s = await server();
    const doc = client(s, "alice").open("doc-3");
    const peer = client(s, "bob").open("doc-3");
    await doc.whenSynced();
    await s.stop();
    await waitFor(() => status(doc) !== "synced", { what: "disconnect" });
    doc.ydoc.getText("body").insert(0, "while away");
    await s.restart();
    await waitFor(() => text(peer) === "while away", { timeoutMs: 10_000, what: "convergence" });
    await doc.whenSynced();
  });

  test("wake replaces a socket that died without saying so, and keeps what was typed meanwhile", async () => {
    const s = await server();
    let dead = false;
    // As a phone's socket after the app was suspended: open by its own account, and silent.
    class Suspended extends WebSocket {
      private readonly early = !dead;
      override send(data: string | ArrayBuffer) {
        if (!(dead && this.early)) super.send(data);
      }
      override addEventListener(type: string, listener: (event: Event) => void) {
        super.addEventListener(type, (event: Event) => {
          if (!(dead && this.early)) listener(event);
        });
      }
    }
    const phone = createCollab({
      token: async () => ({
        url: s.url,
        token: "ada",
        expiresAt: new Date(Date.now() + 900_000).toISOString(),
      }),
      persistence: createMemoryYjsPersistence(),
      WebSocketPolyfill: Suspended,
    });
    cleanups.push(() => phone.close());
    const mine = phone.open("doc-wake");
    const theirs = client(s, "grace").open("doc-wake");
    await Promise.all([mine.whenSynced(), theirs.whenSynced()]);

    dead = true;
    mine.ydoc.getText("body").insert(0, "phone ");
    theirs.ydoc.getText("body").insert(0, "web ");
    await theirs.whenSynced();
    expect(text(mine)).toBe("phone ");
    phone.wake();
    await waitFor(() => text(theirs) === text(mine) && text(mine).includes("web"));
    expect(text(mine)).toContain("phone");
  });

  test("flush stores what was typed before it resolves", async () => {
    const persistence = createMemoryYjsPersistence();
    const s = await server();
    const collab = client(s, "ada", persistence, undefined, () => new Promise(() => {}));
    const doc = collab.open("doc-flush");
    await doc.loaded;
    doc.ydoc.getText("body").insert(0, "last words");
    await collab.flush();
    const copy = new Y.Doc();
    for (const update of await persistence.load("doc-flush")) Y.applyUpdate(copy, update);
    expect(copy.getText("body").toJSON()).toBe("last words");
  });

  test("starts read-only for view access and flips with lydie.access", async () => {
    const s = await server();
    s.setAccess("bob", "doc-4", "view");
    const doc = client(s, "bob").open("doc-4");
    await doc.whenSynced();
    expect(doc.state.get().readOnly).toBe(true);
    s.setAccess("bob", "doc-4", "edit");
    s.recheck();
    await waitFor(() => doc.state.get().readOnly === false, { what: "upgrade" });
    expect(doc.state.get().level).toBe("edit");
    s.setAccess("bob", "doc-4", "comment");
    s.recheck();
    await waitFor(() => doc.state.get().readOnly === true, { what: "downgrade" });
    expect(doc.state.get().level).toBe("comment");
  });

  test("changes made just before access is lowered stay unsent, and are sent if it comes back", async () => {
    const s = await server();
    const doc = client(s, "bob").open("doc-lowered");
    await doc.whenSynced();
    doc.ydoc.getText("body").insert(0, "sent");
    await waitFor(() => !doc.state.get().unsent);
    s.setAccess("bob", "doc-lowered", "view");
    s.recheck();
    // Before the message that says so is here.
    doc.ydoc.getText("body").insert(4, ", too late");
    await waitFor(() => doc.state.get().readOnly);
    // A pause, since the point is that no acknowledgement comes.
    await new Promise((resolve) => setTimeout(resolve, 100));
    expect(doc.state.get()).toMatchObject({ readOnly: true, unsent: true });
    expect(await s.text("doc-lowered")).toBe("sent");
    s.setAccess("bob", "doc-lowered", "edit");
    s.recheck();
    await waitFor(() => !doc.state.get().unsent, { what: "the rest" });
    expect(await s.text("doc-lowered")).toBe("sent, too late");
  });

  test("revoked access (4403) makes the document unavailable and forgets the local copy", async () => {
    const s = await server();
    const persistence = createMemoryYjsPersistence();
    const doc = client(s, "bob", persistence).open("doc-5");
    await doc.whenSynced();
    doc.ydoc.getText("body").insert(0, "secret");
    await doc.whenSynced();
    expect(persistence.docs.get("doc-5")?.length).toBeGreaterThan(0);
    s.setAccess("bob", "doc-5", "none");
    s.recheck();
    await waitFor(() => status(doc) === "unavailable", { what: "unavailable" });
    expect(doc.state.get()).toMatchObject({ reason: "forbidden", readOnly: true });
    await waitFor(() => !persistence.docs.has("doc-5"), { what: "local copy dropped" });
    // It stays unavailable: no reconnect loop (a short wait proves it does not happen).
    await new Promise((resolve) => setTimeout(resolve, 300));
    expect(status(doc)).toBe("unavailable");
    let rejected = false;
    await doc.whenSynced(500).catch(() => (rejected = true));
    expect(rejected).toBe(true);
  });

  test("access that ends while changes are unsent keeps the copy until it is discarded", async () => {
    const s = await server();
    const persistence = createMemoryYjsPersistence();
    const first = client(s, "bob", persistence);
    const doc = first.open("doc-kept");
    await doc.whenSynced();
    s.setAccess("bob", "doc-kept", "none");
    await s.stop();
    doc.ydoc.getText("body").insert(0, "never sent");
    await s.restart();
    await waitFor(() => status(doc) === "unavailable");
    expect(doc.state.get()).toMatchObject({ readOnly: true, keptUnsent: true });
    const stored = async () => {
      const copy = new Y.Doc();
      for (const update of await persistence.load("doc-kept")) Y.applyUpdate(copy, update);
      return copy.getText("body").toJSON();
    };
    await first.flush();
    expect(await stored()).toBe("never sent");
    // What an editor still held when it heard.
    doc.ydoc.getText("body").insert(10, ", nor this");
    await first.close();
    expect(await stored()).toBe("never sent, nor this");
    expect(await persistence.dirty()).toEqual(["doc-kept"]);
    await client(s, "bob", persistence).discard("doc-kept");
    expect(await persistence.stored()).toEqual([]);
  });

  test("a document never accessible is unavailable at once", async () => {
    const s = await server();
    s.setAccess("eve", "doc-6", "none");
    const doc = client(s, "eve").open("doc-6");
    await waitFor(() => status(doc) === "unavailable", { what: "refusal" });
    expect(doc.state.get().reason).toBe("forbidden");
  });

  test("refreshes a stale token and connects", async () => {
    const s = await server();
    s.staleTokens.add("alice#stale");
    let calls = 0;
    const doc = client(s, "alice", undefined, () =>
      calls++ === 0 ? "alice#stale" : "alice#fresh",
    ).open("doc-7");
    await doc.whenSynced(10_000);
    expect(calls).toBeGreaterThanOrEqual(2);
  });

  test("an ended session stops asking for tokens; signing in again reconnects", async () => {
    const s = await server();
    s.staleTokens.add("alice#stale");
    const signedIn = createObservable(true);
    let ended = true;
    let calls = 0;
    const collab = createCollab({
      // The first token opens the socket and is then refused; the session has ended meanwhile.
      token: async () => {
        calls++;
        if (calls > 1 && ended) {
          signedIn.set(false);
          throw new ApiError("auth", "GET /v1/collab/token -> 401", 401);
        }
        return {
          url: s.url,
          token: calls === 1 ? "alice#stale" : "alice#fresh",
          expiresAt: new Date(Date.now() + 900_000).toISOString(),
        };
      },
      persistence: createMemoryYjsPersistence(),
      reconnect: { delayMs: 50, maxDelayMs: 200 },
      idleDisconnectMs: 0,
      signedIn,
    });
    cleanups.push(() => collab.close());
    const doc = collab.open("doc-ended");
    doc.ydoc.getText("body").insert(0, "kept");
    await waitFor(() => status(doc) === "auth-expired", { what: "auth-expired" });
    const asked = calls;
    // Proves no token is asked for: several retries' worth of the 50-200 ms backoff.
    await new Promise((resolve) => setTimeout(resolve, 500));
    expect(calls).toBe(asked);

    ended = false;
    signedIn.set(true);
    await doc.whenSynced(10_000);
    expect(collab.status.get().connection).toBe("connected");
    expect(await s.text("doc-ended")).toBe("kept");
  });

  test("a document the server closes for its session asks again at once, on the same socket", async () => {
    const s = await server();
    let ended = false;
    const signedIn = createObservable(true);
    const collab = createCollab({
      token: async () => {
        if (ended) throw new ApiError("auth", "The session has ended", 401);
        return { url: s.url, token: "ada", expiresAt: new Date(Date.now() + 9e5).toISOString() };
      },
      persistence: createMemoryYjsPersistence(),
      signedIn,
    });
    cleanups.push(() => collab.close());
    const doc = collab.open("doc-session");
    await doc.whenSynced();
    const closeAll = () => {
      for (const connection of s.hocuspocus.documents.get("doc-session")!.getConnections()) {
        connection.close({ code: 4401, reason: "unauthenticated" });
      }
    };

    // Only the token had run out.
    const seen: string[] = [];
    doc.state.subscribe((state) => seen.push(state.status));
    closeAll();
    await waitFor(() => seen.includes("connecting") && status(doc) === "synced");
    expect(s.sockets()).toBe(1);

    // Signing in again does not trust the old socket: it may have died without a word.
    ended = true;
    signedIn.set(false);
    closeAll();
    await waitFor(() => status(doc) === "auth-expired");
    doc.ydoc.getText("body").insert(0, "kept");
    ended = false;
    signedIn.set(true);
    await doc.whenSynced(5000);
    expect(await s.text("doc-session")).toBe("kept");
    expect(s.sockets()).toBe(2);
  });

  test("warm fetches a document ahead of its opening and holds it; a stored copy is here at once", async () => {
    const s = await server();
    const writer = client(s, "alice").open("warm-doc");
    await writer.loaded;
    writer.ydoc.getText("body").insert(0, "written elsewhere");
    await writer.whenSynced();

    // Nothing on this device: the body comes from the server, and an open then finds it.
    const persistence = createMemoryYjsPersistence();
    const bob = client(s, "bob", persistence);
    const waiting = bob.warm("warm-doc", 200);
    expect(waiting).toBeInstanceOf(Promise);
    await waiting;
    expect(bob.warm("warm-doc", 200)).toBeUndefined();
    const opened = bob.open("warm-doc");
    expect(status(opened)).not.toBe("loading");
    expect(text(opened)).toBe("written elsewhere");
    opened.release();
    // Let go after the hold, with the copy written.
    await waitFor(() => bob.status.get().documents["warm-doc"] === undefined);
    expect((await persistence.load("warm-doc")).length).toBeGreaterThan(0);

    // With a copy on the device the wait ends when it is read, before any connection.
    let open!: () => void;
    const gated = new Promise<void>((resolve) => (open = resolve));
    const later = client(s, "bob", persistence, undefined, () => gated);
    await later.warm("warm-doc", 200);
    const local = later.open("warm-doc");
    expect(status(local)).toBe("offline");
    expect(text(local)).toBe("written elsewhere");
    local.release();
    open();
  });

  test("a stored update whose beginning never arrived is not a copy of the page", async () => {
    const s = await server();
    const writer = client(s, "alice").open("half-doc");
    await writer.loaded;
    writer.ydoc.getText("body").insert(0, "the beginning");
    const before = Y.encodeStateVector(writer.ydoc);
    writer.ydoc.getText("body").insert(13, ", the end");
    await writer.whenSynced();
    const persistence = createMemoryYjsPersistence();
    await persistence.append("half-doc", Y.encodeStateAsUpdate(writer.ydoc, before));

    let open!: () => void;
    const gated = new Promise<void>((resolve) => (open = resolve));
    const doc = client(s, "bob", persistence, undefined, () => gated).open("half-doc");
    await doc.loaded;
    expect(text(doc)).toBe("");
    expect(doc.hasBody()).toBe(false);
    open();
    await doc.body;
    expect(text(doc)).toBe("the beginning, the end");
  });

  test("handles share one Y.Doc; the connection closes after the last release", async () => {
    const s = await server();
    const collab = client(s, "alice");
    const one = collab.open("doc-8");
    const two = collab.open("doc-8");
    expect(one.ydoc).toBe(two.ydoc);
    await one.whenSynced();
    one.release();
    expect(collab.status.get().documents["doc-8"]).toBeDefined();
    two.release();
    await waitFor(() => !collab.status.get().documents["doc-8"], { what: "dispose" });
  });

  // The server handles a document's close after the hooks of the messages before it; a provider
  // for the same document attaching meanwhile had its authentication dropped by the closing
  // connection and never synced (a collection's page panel closed and opened again). Each
  // provider is now a session of its own there.
  test("a document closed and opened again at once syncs, with slow server hooks", async () => {
    const s = await startTestCollabServer(0, { messageDelayMs: 30 });
    cleanups.push(() => s.stop());
    const bob = client(s, "bob").open("doc-10");
    await bob.whenSynced();
    bob.ydoc.getText("body").insert(0, "hello");
    await bob.whenSynced();
    const collab = client(s, "alice");
    const one = collab.open("doc-10");
    await one.whenSynced();
    one.release();
    const two = collab.open("doc-10");
    await two.whenSynced(3000);
    expect(text(two)).toBe("hello");
    bob.ydoc.getText("body").insert(5, " again");
    await waitFor(() => text(two) === "hello again", { what: "a later edit" });
  });

  test("closing while the token is on its way opens no socket", async () => {
    const s = await server();
    let give!: () => void;
    const asked = new Promise<void>((resolve) => (give = resolve));
    let called = false;
    const collab = createCollab({
      token: async () => {
        called = true;
        await asked;
        return {
          url: s.url,
          token: "alice#1",
          expiresAt: new Date(Date.now() + 900_000).toISOString(),
        };
      },
      persistence: createMemoryYjsPersistence(),
      idleDisconnectMs: 0,
    });
    collab.open("doc-closed");
    await waitFor(() => called, { what: "token asked for" });
    await collab.close();
    give();
    // Proves nothing connects after the close.
    await new Promise((resolve) => setTimeout(resolve, 150));
    expect(s.sockets()).toBe(0);
    expect(collab.status.get().connection).toBe("idle");
  });

  test("without signedIn, a refused token is retried and the document connects once one comes", async () => {
    const s = await server();
    let refusals = 2;
    const collab = createCollab({
      token: async () => {
        if (refusals-- > 0) throw new ApiError("auth", "GET /v1/collab/token -> 401", 401);
        return {
          url: s.url,
          token: "alice#1",
          expiresAt: new Date(Date.now() + 900_000).toISOString(),
        };
      },
      persistence: createMemoryYjsPersistence(),
      reconnect: { delayMs: 20, maxDelayMs: 50 },
      idleDisconnectMs: 0,
    });
    cleanups.push(() => collab.close());
    const doc = collab.open("doc-retried");
    await doc.whenSynced(5000);
    expect(collab.status.get().connection).toBe("connected");
  });

  test("the idle disconnect is idle, not offline", async () => {
    const s = await server();
    const collab = client(s, "alice");
    const doc = collab.open("doc-idle");
    await doc.whenSynced();
    doc.release();
    await waitFor(() => collab.status.get().connection === "idle", { what: "idle" });
  });

  test("a local copy that cannot be read leaves loading, read-only and unconnected", async () => {
    const s = await server();
    const persistence: YjsPersistence = {
      ...createMemoryYjsPersistence(),
      load: async () => {
        throw new Error("disk is gone");
      },
    };
    const doc = client(s, "alice", persistence).open("doc-unreadable");
    let failed: unknown = null;
    await doc.loaded.catch((error: unknown) => (failed = error));
    expect(failed).toBeInstanceOf(Error);
    expect(doc.state.get()).toMatchObject({
      status: "offline",
      readOnly: true,
      reason: "disk is gone",
    });
    expect(s.sockets()).toBe(0);
  });
});
