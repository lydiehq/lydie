// A page opened in a hosted window: the real host, store and collab pool, with no server.
import { afterAll, afterEach, beforeAll, expect, test } from "bun:test";

import { GlobalRegistrator } from "@happy-dom/global-registrator";
import { createRuntime } from "@lydie/runtime";
import { openNodeStore } from "@lydie/store/node";
import { createCollab, createMemoryYjsPersistence } from "@lydie/sync";

const root = (process.env.TMPDIR ?? process.env.TEMP ?? "/tmp").replace(/[\\/]$/, "");
const WS = "01973200-0000-0000-0000-000000000000";
const cleanup: (() => Promise<void>)[] = [];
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
  const { editorViewPlugin } = await import("@lydie/plugin-editor-view");
  const { collabApi } = await import("./hosted.ts");

  const path = `${root}/lydie-web-${crypto.randomUUID()}.sqlite`;
  const store = await openNodeStore({ path });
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
  const collab = createCollab({
    persistence,
    token: () => Promise.reject(new Error("offline")),
    gate: () => new Promise(() => {}),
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
    plugins: [editorViewPlugin, counting],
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
  return { act, backend, container, host, persistence, until, editors: () => editors };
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
