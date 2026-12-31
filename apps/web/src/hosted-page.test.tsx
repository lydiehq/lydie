// A page opened in a hosted window: the real host, store and collab pool, with no server.
import { afterAll, afterEach, beforeAll, expect, test } from "bun:test";

import { GlobalRegistrator } from "@happy-dom/global-registrator";
import { createRuntime } from "@lydie/runtime";
import { openNodeStore } from "@lydie/store/node";
import { createCollab, createMemoryYjsPersistence } from "@lydie/sync";

import { startTestCollabServer } from "../../../packages/sync/test/collab-server.ts";

const root = (process.env.TMPDIR ?? process.env.TEMP ?? "/tmp").replace(/[\\/]$/, "");
const WS = "01973200-0000-0000-0000-000000000000";
const cleanup: (() => Promise<void>)[] = [];
// Before the DOM brings its own.
const RealWebSocket = WebSocket;
const globals = globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean };

beforeAll(() => {
  GlobalRegistrator.register();
  globals.IS_REACT_ACT_ENVIRONMENT = true;
});
afterAll(async () => {
  delete globals.IS_REACT_ACT_ENVIRONMENT;
  await GlobalRegistrator.unregister();
});
afterEach(async () => {
  for (const fn of cleanup.splice(0).reverse()) await fn();
});

async function openWindow() {
  // Loaded once there is a DOM: React and TipTap look for one as they load. An earlier file may
  // have loaded them without, so the package's `test` script gives each file its own modules
  // (`--isolate=modules`).
  const { act, createElement } = await import("react");
  const { createRoot } = await import("react-dom/client");
  const { createMemoryStorage, LydieApp, startApp } = await import("@lydie/app");
  const { createEventHub, createLocalBackend, handledOperations } =
    await import("@lydie/app/backend");
  const { Extension } = await import("@lydie/editor");
  const { createTestPlatform } = await import("@lydie/platform/testing");
  const { definePlugin } = await import("@lydie/plugin-api");
  const { databasesPlugin } = await import("@lydie/plugin-databases");
  const { editorViewPlugin } = await import("@lydie/plugin-editor-view");
  const { collabApi } = await import("./hosted.ts");

  const path = `${root}/lydie-web-${crypto.randomUUID()}.sqlite`;
  const store = await openNodeStore({ path, mode: "synced" });
  const hub = createEventHub();
  const runtime = createRuntime({
    ...store.ports,
    registry: handledOperations(),
    events: hub.port,
    actor: { type: "user", id: "u1" },
  });
  const backend = createLocalBackend({
    store,
    runtime,
    events: hub,
    info: { workspaceId: WS, persistent: true },
  });
  const persistence = createMemoryYjsPersistence();
  let connect = (_url: string) => {};
  const online = new Promise<string>((resolve) => (connect = resolve));
  const collab = createCollab({
    persistence,
    token: async () => ({
      url: await online,
      token: "ada",
      expiresAt: new Date(Date.now() + 900_000).toISOString(),
    }),
    gate: () => online.then(() => {}),
    WebSocketPolyfill: RealWebSocket,
  });
  let editors = 0;
  const counting = definePlugin({
    id: "counting",
    name: "Counting",
    activate(ctx) {
      ctx.editor.register({
        extensions: () => [
          Extension.create({ name: "counting", onBeforeCreate: () => void editors++ }),
        ],
      });
    },
  });
  const host = await startApp({
    backend,
    platform: createTestPlatform(),
    plugins: [editorViewPlugin, databasesPlugin, counting],
    services: { collab: collabApi(collab, { name: "Ada", color: "#0090ff" }) },
    storage: createMemoryStorage(),
    layoutDebounceMs: 0,
  });
  const container = document.body.appendChild(document.createElement("div"));
  const view = createRoot(container);
  await act(async () => view.render(createElement(LydieApp, { host })));
  cleanup.push(async () => {
    await act(async () => view.unmount());
    container.remove();
    host.dispose();
    await host.layout.flush();
    await collab.close();
    await backend.close();
    await store.close();
    for (const suffix of ["", "-wal", "-shm"]) {
      const file = Bun.file(path + suffix);
      if (await file.exists()) await file.delete();
    }
  });
  const until = async (done: () => boolean) => {
    // Shorter than the test's own timeout, so a page that crashed says what it shows.
    const deadline = Date.now() + 20_000;
    while (!done()) {
      if (Date.now() > deadline) throw new Error(`Timed out: ${container.textContent}`);
      await act(() => new Promise((resolve) => setTimeout(resolve, 5)));
    }
  };
  // The person's access to the page, as it syncs down once the server has it.
  const share = async (id: string) => {
    await store.db.execute("UPDATE documents SET scope_id = ? WHERE id = ?", [id, id]);
    await store.db.execute(
      "INSERT INTO access_scope_members (id, scope_id, workspace_id, level) VALUES (?, ?, ?, 'edit')",
      [`member-${id}`, id, WS],
    );
  };
  const editorsMade = () => editors;
  return {
    act,
    backend,
    connect,
    container,
    host,
    persistence,
    share,
    until,
    editors: editorsMade,
  };
}

test("opens with one editor, on the collaborative body, where it was scrolled to", async () => {
  const page = await openWindow();
  const { markdownToYjs } = await import("./to-yjs.ts");
  const doc = await page.backend.ops.doc.create({
    workspaceId: WS,
    title: "Garden plan",
    markdown: "As it was imported",
  });
  await page.persistence.append(doc.id, markdownToYjs("As it was edited since"));
  // Each scroll and whether the body was there: a browser cannot scroll a page without one.
  const scrolled: [number, boolean][] = [];
  const scrollTop = Object.getOwnPropertyDescriptor(Element.prototype, "scrollTop")!;
  Object.defineProperty(Element.prototype, "scrollTop", {
    ...scrollTop,
    set(this: Element, value: number) {
      if (this.hasAttribute("data-scroll-root"))
        scrolled.push([value, this.textContent!.includes("As it was edited since")]);
      scrollTop.set!.call(this, value);
    },
  });
  cleanup.push(async () => void Object.defineProperty(Element.prototype, "scrollTop", scrollTop));

  await page.act(async () => page.host.app.openDoc(doc.id, { state: { scroll: 240 } }));
  await page.until(() => page.container.textContent!.includes("As it was edited since"));
  expect(page.editors()).toBe(1);
  expect(scrolled[0]).toEqual([240, true]);
}, 30_000);

test("a page with something the editor cannot show says so, and keeps it", async () => {
  const page = await openWindow();
  const Y = await import("yjs");
  const { markdownToYjs } = await import("./to-yjs.ts");
  const doc = await page.backend.ops.doc.create({ workspaceId: WS, title: "Plan", markdown: "" });
  const theirs = new Y.Doc();
  Y.applyUpdate(theirs, markdownToYjs("The part that shows"));
  const body = theirs.getXmlFragment("default");
  body.insert(1, [new Y.XmlElement("kanban")]);
  await page.persistence.append(doc.id, Y.encodeStateAsUpdate(theirs));
  await page.act(async () => page.host.app.openDoc(doc.id));
  await page.until(() => page.container.textContent!.includes("The part that shows"));
  await page.until(() => page.container.textContent!.includes("cannot show"));
  const text = page.container.querySelector(".ProseMirror")!;
  expect(text.getAttribute("contenteditable")).toBe("false");
  const kept = new Y.Doc();
  for (const update of await page.persistence.load(doc.id)) Y.applyUpdate(kept, update);
  expect(kept.getXmlFragment("default").toString()).toContain("<kanban>");
}, 30_000);

test("a page made here from Markdown shows its text to read until the server has it, never an empty page to write in", async () => {
  const page = await openWindow();
  const { markdownToYjs } = await import("./to-yjs.ts");
  const doc = await page.backend.ops.doc.create({
    workspaceId: WS,
    title: "Imported",
    markdown: "Buy seeds in March",
  });
  await page.act(async () => page.host.app.openDoc(doc.id));
  const editor = () => page.container.querySelector<HTMLElement>("[data-doc-content]");
  await page.until(() => editor() !== null);
  expect(editor()!.textContent).toBe("Buy seeds in March");
  expect(editor()!.getAttribute("contenteditable")).toBe("false");
  expect(page.container.textContent).toContain("still on its way to Lydie Cloud");
  expect(await page.persistence.stored()).toEqual([]);

  // The server's copy of it arrives.
  const server = await startTestCollabServer();
  cleanup.unshift(() => server.stop());
  server.stored.set(doc.id, markdownToYjs("Buy seeds in March, she said"));
  page.connect(server.url);
  await page.until(() => editor()?.getAttribute("contenteditable") === "true");
  expect(editor()!.textContent).toBe("Buy seeds in March, she said");
  expect(page.container.textContent).not.toContain("still on its way");
}, 30_000);

test("a page whose text has not come yet is not an empty one to write in", async () => {
  const page = await openWindow();
  const { markdownToYjs } = await import("./to-yjs.ts");
  const doc = await page.backend.ops.doc.create({ workspaceId: WS, title: "Theirs" });
  await page.share(doc.id);
  await page.act(async () => page.host.app.openDoc(doc.id));
  await page.until(() => page.container.textContent!.includes("not reached this device yet"));
  expect(page.container.querySelector("[data-doc-content]")).toBeNull();

  const server = await startTestCollabServer();
  cleanup.unshift(() => server.stop());
  server.stored.set(doc.id, markdownToYjs("What they wrote"));
  page.connect(server.url);
  await page.until(
    () =>
      page.container.querySelector('[data-doc-content][contenteditable="true"]')?.textContent ===
      "What they wrote",
  );
  expect(page.container.textContent).not.toContain("not reached this device yet");
}, 30_000);

test("a page being written in stays open to write in when the server gets it", async () => {
  const page = await openWindow();
  const doc = await page.backend.ops.doc.create({ workspaceId: WS, title: "New" });
  await page.act(async () => page.host.app.openDoc(doc.id));
  const editor = () =>
    page.container.querySelector<HTMLElement>('[data-doc-content][contenteditable="true"]');
  await page.until(() => editor() !== null);
  const before = editor();
  let level: unknown;
  const access = page.backend.live("doc.access", { id: doc.id });
  cleanup.unshift(async () => stop());
  const stop = access.subscribe(() => (level = access.getSnapshot().data[0]?.level));
  await page.share(doc.id);
  await page.until(() => level === "edit");
  expect(editor()).toBe(before!);
}, 30_000);

test("a page made here without text can be written in at once", async () => {
  const page = await openWindow();
  const doc = await page.backend.ops.doc.create({ workspaceId: WS, title: "New" });
  await page.act(async () => page.host.app.openDoc(doc.id));
  await page.until(
    () => page.container.querySelector('[data-doc-content][contenteditable="true"]') !== null,
  );
}, 30_000);

test("a collection's description shows for what the shared page says, not for its first Markdown", async () => {
  const page = await openWindow();
  const { markdownToYjs } = await import("./to-yjs.ts");
  const collection = async (title: string, markdown: string, shared: string) => {
    const { id } = await page.backend.ops.doc.create({ workspaceId: WS, title, markdown });
    await page.backend.ops.database.create({ workspaceId: WS, documentId: id });
    await page.persistence.append(id, markdownToYjs(shared));
    return id;
  };
  const written = await collection("Seeds", "", "What to sow, and when");
  const cleared = await collection("Tools", "What hangs in the shed", "");
  const shows = () =>
    page.container.querySelector('[data-testid="collection-description"]')?.className !== "hidden";
  const opened = (id: string) => () =>
    page.container.querySelector(`[id="description-${id}"] [data-doc-content]`) !== null &&
    page.container.querySelector('[data-testid="collection-views"]') !== null;

  await page.act(async () => page.host.app.openDoc(written));
  await page.until(opened(written));
  expect(shows()).toBe(true);
  await page.act(async () => page.host.app.openDoc(cleared));
  await page.until(opened(cleared));
  expect(shows()).toBe(false);
}, 30_000);

test("a collection's first rows are fetched before its page opens, as its view then asks for them", async () => {
  const page = await openWindow();
  const { prefetchDoc } = await import("@lydie/plugin-api");
  const { database } = await page.backend.ops.database.create({ workspaceId: WS, title: "Seeds" });
  await page.backend.ops.database.createRow({ databaseId: database.id, title: "Beans" });
  let asked: unknown[] = [];
  const live = page.backend.live.bind(page.backend);
  page.backend.live = ((name, params) => {
    if (name === "database.view") asked.push(params);
    return live(name, params);
  }) as typeof live;

  await prefetchDoc(page.backend, database.id);
  const ahead = asked;
  asked = [];
  await page.act(async () => page.host.app.openDoc(database.id));
  await page.until(() => page.container.textContent!.includes("Beans"));
  // All of them: the page is fetched ahead once more as it opens, before the table asks.
  for (const params of asked) expect(ahead).toContainEqual(params);
}, 30_000);

test("text that was not sent when access to its page went is offered, not passed over", async () => {
  // Happy DOM reports an animation that ends early (the page's drawing) as an unhandled error.
  const { animate } = Element.prototype;
  Reflect.deleteProperty(Element.prototype, "animate");
  cleanup.push(async () => void Object.assign(Element.prototype, { animate }));
  const page = await openWindow();
  const { markdownToYjs } = await import("./to-yjs.ts");
  const doc = await page.backend.ops.doc.create({ workspaceId: WS, title: "Theirs" });
  await page.persistence.append(doc.id, markdownToYjs("What I wrote on the train"));
  await page.persistence.setDirty(doc.id, true);
  await page.act(async () => page.host.app.openDoc(doc.id));
  await page.until(() => page.container.textContent!.includes("on the train"));

  const server = await startTestCollabServer();
  cleanup.unshift(() => server.stop());
  server.setAccess("ada", doc.id, "none");
  page.connect(server.url);
  await page.until(() => page.container.textContent!.includes("You no longer have access"));
  expect(page.container.textContent).toContain("What you wrote last was not sent");
  const copied: string[] = [];
  const { clipboard } = navigator;
  clipboard.writeText = async (text) => void copied.push(text);
  const button = [...page.container.querySelectorAll("button")].find(
    (b) => b.textContent === "Copy the text",
  )!;
  await page.act(async () => button.click());
  expect(copied).toEqual(["What I wrote on the train"]);
}, 30_000);

test("a page being written in says when neither the device nor the server has the text", async () => {
  const page = await openWindow();
  const doc = await page.backend.ops.doc.create({ workspaceId: WS, title: "Diary" });
  await page.act(async () => page.host.app.openDoc(doc.id));
  const editable = '[data-doc-content][contenteditable="true"]';
  await page.until(() => page.container.querySelector(editable) !== null);
  expect(page.container.textContent).not.toContain("cannot be saved on this device");

  const { append, replace, setDirty } = page.persistence;
  const refuse = async () => {
    throw new Error("database or disk is full");
  };
  Object.assign(page.persistence, { append: refuse, replace: refuse, setDirty: refuse });
  const session = page.host.app.services!.collab!.open(doc.id);
  cleanup.push(async () => session.release());
  const { applyUpdate } = await import("yjs");
  const { markdownToYjs } = await import("./to-yjs.ts");
  applyUpdate(session.ydoc as Parameters<typeof applyUpdate>[0], markdownToYjs("Dear diary"));
  await page.until(() => page.container.textContent!.includes("cannot be saved on this device"));
  Object.assign(page.persistence, { append, replace, setDirty });
  await page.until(() => !page.container.textContent!.includes("cannot be saved on this device"));
}, 30_000);
