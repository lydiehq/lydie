import { afterEach, expect, test } from "bun:test";

import * as Y from "yjs";

import { startTestCollabServer } from "../../test/collab-server.ts";
import { closeTestStores, openTestStore } from "../../test/store.ts";
import { waitFor } from "../../test/wait.ts";
import { createCollab } from "../collab/collab.ts";
import type { CollabToken } from "../collab/collab.ts";
import { openHostedBody } from "./body.ts";
import type { Replica, ReplicaAnswer, ReplicaConfig } from "./relay.ts";

const cleanups: (() => unknown)[] = [];
afterEach(async () => {
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup();
});

const words = (doc: Y.Doc) =>
  doc
    .getXmlFragment("default")
    .toArray()
    .map((block) => ((block as Y.XmlElement).get(0) as Y.XmlText).toJSON());

function paragraph(text: string) {
  const element = new Y.XmlElement("paragraph");
  element.insert(0, [new Y.XmlText(text)]);
  return element;
}

// A native view that, as an editor on an empty page does, begins one of its own when it is given none.
function eagerReplica() {
  const doc = new Y.Doc();
  const opened: string[][] = [];
  const answer = (yjs: string[] = []): ReplicaAnswer => ({
    yjs,
    awareness: [],
    editable: true,
    reason: null,
    gap: false,
  });
  const base64 = (bytes: Uint8Array) => Buffer.from(bytes).toString("base64");
  const apply = (updates: string[]) => {
    for (const update of updates) Y.applyUpdate(doc, Buffer.from(update, "base64"));
  };
  const replica: Replica = {
    async open({ state, updates }: ReplicaConfig) {
      apply(updates ?? [state!]);
      opened.push(words(doc));
      if (words(doc).length > 0) return answer();
      const before = Y.encodeStateVector(doc);
      doc.getXmlFragment("default").insert(0, [paragraph("Untitled")]);
      return answer([base64(Y.encodeStateAsUpdate(doc, before))]);
    },
    async applyUpdates(updates) {
      apply(updates);
      return answer();
    },
    applyAwareness: async () => answer(),
    tick: async () => answer(),
    stateVector: async () => base64(Y.encodeStateVector(doc)),
    state: async (vector) =>
      base64(Y.encodeStateAsUpdate(doc, new Uint8Array(Buffer.from(vector, "base64")))),
    close: async () => answer(),
  };
  return { replica, opened };
}

// A page of the server's with two paragraphs, of which this phone has the title and no text yet.
async function pageOfTheServer(token: (url: string) => Promise<CollabToken>) {
  const server = await startTestCollabServer();
  cleanups.push(() => server.stop());
  const { store } = await openTestStore();
  cleanups.push(() => closeTestStores());
  const id = crypto.randomUUID();
  const written = new Y.Doc();
  written.getXmlFragment("default").insert(0, [paragraph("First"), paragraph("Second")]);
  server.stored.set(id, Y.encodeStateAsUpdate(written));
  // As sync writes them.
  await store.db.execute(
    "INSERT INTO documents (id, workspace_id, title, scope_id) VALUES (?, 'w1', 'Theirs', 's1')",
    [id],
  );
  await store.db.execute(
    "INSERT INTO access_scope_members (id, scope_id, workspace_id, level) VALUES ('m1', 's1', 'w1', 'edit')",
  );
  let connect = () => {};
  const gate = new Promise<void>((resolve) => (connect = resolve));
  const collab = createCollab({
    persistence: store.yjs,
    token: () => token(server.url),
    gate: () => gate,
    reconnect: { delayMs: 20, maxDelayMs: 50 },
    idleDisconnectMs: 0,
  });
  cleanups.push(() => collab.close());
  const body = openHostedBody({
    documentId: id,
    collab,
    store,
    user: { name: "Maya", color: "#0090ff" },
  });
  cleanups.push(() => body.close());
  return { server, store, id, collab, connect, body };
}

const tokenFor = async (url: string): Promise<CollabToken> => ({
  url,
  token: "maya",
  expiresAt: new Date(Date.now() + 900_000).toISOString(),
});

test("a page whose text has not arrived takes no view, so an empty one never writes over it", async () => {
  const { server, store, id, collab, connect, body } = await pageOfTheServer(tokenFor);
  const { replica, opened } = eagerReplica();
  const seen = new Set<string>();
  body.status.subscribe(({ kind }) => seen.add(kind));
  // The copy on this phone has been read, and there is none; the server has said nothing.
  await waitFor(() => collab.status.get().documents[id]?.status !== "loading", {
    what: "the disk",
  });
  await new Promise((resolve) => setTimeout(resolve, 50));
  expect(body.status.get().kind).toBe("loading");
  expect(() => body.attach(replica)).toThrow("cannot be opened now (loading)");
  expect(await store.yjs.dirty()).toEqual([]);

  connect();
  await waitFor(() => body.status.get().kind === "ready", { what: "the text" });
  expect([...seen]).toEqual(["ready"]);
  body.attach(replica);
  await waitFor(() => opened.length > 0, { what: "the view" });
  expect(opened).toEqual([["First", "Second"]]);
  await body.close();
  await collab.close();
  await server.stop();
  const kept = new Y.Doc();
  Y.applyUpdate(kept, server.stored.get(id)!);
  expect(words(kept)).toEqual(["First", "Second"]);
});

test("without a connection such a page says so, and still takes no view", async () => {
  const { store, connect, body } = await pageOfTheServer(() =>
    Promise.reject(new TypeError("Network down")),
  );
  connect();
  await waitFor(() => body.status.get().kind === "offline", {
    what: "the word that it is offline",
  });
  expect(() => body.attach(eagerReplica().replica)).toThrow("cannot be opened now (offline)");
  expect(await store.yjs.dirty()).toEqual([]);
});

test("a view that could not be edited for a while is edited, and its words kept, once it can", async () => {
  const { server, collab, connect, body } = await pageOfTheServer(tokenFor);
  connect();
  await waitFor(() => body.status.get().kind === "ready", { what: "the text" });
  const { replica, opened } = eagerReplica();
  const relay = body.attach(replica);
  await waitFor(() => opened.length > 0, { what: "the view" });
  const base64 = (bytes: Uint8Array) => Buffer.from(bytes).toString("base64");
  const none = { yjs: [], awareness: [], gap: false };
  const theirs = new Y.Doc();
  theirs.getXmlFragment("other").insert(0, [paragraph("Withheld")]);

  relay.received({ ...none, editable: false, reason: null, gap: true });
  expect(body.status.get().kind).toBe("ready");
  relay.received({ ...none, editable: false, reason: "no place for it" });
  expect(body.status.get()).toMatchObject({ kind: "read-only", detail: "no place for it" });
  relay.received({
    ...none,
    editable: true,
    reason: null,
    yjs: [base64(Y.encodeStateAsUpdate(theirs))],
  });
  expect(body.status.get().kind).toBe("ready");
  await body.close();
  await collab.close();
  await server.stop();
  const kept = new Y.Doc();
  for (const stored of server.stored.values()) Y.applyUpdate(kept, stored);
  expect(kept.getXmlFragment("other").toString()).toContain("Withheld");
});

test("a view whose engine changed the page by reading it is never written from, whatever words it says it in", async () => {
  const { server, collab, connect, body } = await pageOfTheServer(tokenFor);
  connect();
  await waitFor(() => body.status.get().kind === "ready", { what: "the text" });
  const { replica, opened } = eagerReplica();
  const relay = body.attach(replica);
  await waitFor(() => opened.length > 0, { what: "the view" });
  const theirs = new Y.Doc();
  theirs.getXmlFragment("other").insert(0, [paragraph("Altered")]);
  const yjs = [Buffer.from(Y.encodeStateAsUpdate(theirs)).toString("base64")];
  const answer = { yjs: [], awareness: [], gap: false };

  relay.received({ ...answer, editable: false, reason: "Siden", code: "changed-by-reading" });
  expect(body.status.get()).toMatchObject({ kind: "read-only", detail: "Siden" });
  relay.received({ ...answer, yjs, editable: true, reason: null, code: null });
  expect(body.status.get()).toMatchObject({ kind: "read-only", detail: "Siden" });
  await body.close();
  await collab.close();
  await server.stop();
  for (const stored of server.stored.values()) {
    const kept = new Y.Doc();
    Y.applyUpdate(kept, stored);
    expect(kept.getXmlFragment("other").toString()).toBe("");
  }
});

test("a page made here with text takes no view until the server has given that text, and then all of it", async () => {
  const server = await startTestCollabServer();
  cleanups.push(() => server.stop());
  const { store } = await openTestStore();
  cleanups.push(() => closeTestStores());
  const id = crypto.randomUUID();
  await store.db.execute(
    "INSERT INTO documents (id, workspace_id, title) VALUES (?, 'w1', 'Imported')",
    [id],
  );
  await store.ports.db.write((tx) =>
    tx.bodies.put(id, "w1", { markdown: "Buy seeds", version: "v1" }, "2026-12-30T12:00:00.000Z"),
  );
  let connect = () => {};
  const gate = new Promise<void>((resolve) => (connect = resolve));
  const collab = createCollab({
    persistence: store.yjs,
    token: () => tokenFor(server.url),
    gate: () => gate,
  });
  cleanups.push(() => collab.close());
  const user = { name: "Maya", color: "#0090ff" };
  const body = openHostedBody({ documentId: id, collab, store, user });
  cleanups.push(() => body.close());
  await waitFor(() => body.status.get().kind === "unsent", { what: "what is up with it" });
  expect(() => body.attach(eagerReplica().replica)).toThrow("cannot be opened now (unsent)");
  expect(await store.yjs.dirty()).toEqual([]);

  const written = new Y.Doc();
  written.getXmlFragment("default").insert(0, [paragraph("Buy seeds")]);
  server.stored.set(id, Y.encodeStateAsUpdate(written));
  connect();
  await waitFor(() => body.status.get().kind === "ready", { what: "the text" });
  const { replica, opened } = eagerReplica();
  body.attach(replica);
  await waitFor(() => opened.length > 0, { what: "the view" });
  expect(opened).toEqual([["Buy seeds"]]);
});
