// The browser tab's title and icon against a real host (SQLite through the Node driver).
import { afterEach, beforeEach, describe, expect, test } from "bun:test";

import { createTestPlatform } from "@lydie/platform/testing";
import { definePlugin } from "@lydie/plugin-api";
import { createRuntime } from "@lydie/runtime";
import { openNodeStore } from "@lydie/store/node";

import { removeTempDatabases, tempDatabase } from "../../test/temp.ts";
import { createEventHub, createLocalBackend } from "../backend/local.ts";
import { handledOperations } from "../backend/registry.ts";
import { startApp } from "../start.ts";
import { syncBrowserTab } from "./browser-tab.ts";
import { faviconSvg, faviconUrl } from "./favicon.ts";
import { createMemoryStorage } from "./stores.ts";

const WS = "01973200-0000-0000-0000-000000000000";
const closers: (() => Promise<void> | void)[] = [];

beforeEach(() => {
  document.head.innerHTML = '<link rel="icon" href="/favicon.svg" type="image/svg+xml" />';
});

afterEach(async () => {
  for (const fn of closers.splice(0).reverse()) await fn();
  await removeTempDatabases();
  document.head.innerHTML = "";
});

const favicon = () => document.querySelector('link[rel="icon"]')?.getAttribute("href");

async function until(predicate: () => boolean, ms = 20_000) {
  const started = Date.now();
  while (!predicate()) {
    if (Date.now() - started > ms) throw new Error("Timed out waiting");
    await new Promise((resolve) => setTimeout(resolve, 5));
  }
}

async function setup() {
  const store = await openNodeStore({ path: tempDatabase() });
  await store.workspaces.put({ id: WS, name: "Test" });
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
  const platform = createTestPlatform({ capabilities: { browserTab: true } });
  const host = await startApp({
    backend,
    platform,
    plugins: [
      definePlugin({
        id: "test-views",
        name: "Test views",
        activate(ctx) {
          ctx.views.register({ path: "/d/:id", component: () => null });
          ctx.views.register({ path: "/trash", title: "Trash", component: () => null });
        },
      }),
    ],
    storage: createMemoryStorage(),
    layoutDebounceMs: 0,
  });
  closers.push(async () => {
    host.dispose();
    await host.layout.flush();
    await backend.close();
    await store.close();
  });
  closers.push(syncBrowserTab(host));
  return { host, backend, title: () => platform.test.title };
}

describe("the browser tab", () => {
  test("has the focused page's title and icon, and follows both", async () => {
    const { host, backend, title } = await setup();
    const { id } = await backend.ops.doc.create({ workspaceId: WS, title: "Plans" });
    host.app.openDoc(id);
    await until(() => title() === "Plans");
    expect(favicon()).toBe(faviconUrl("page"));

    await backend.ops.doc.rename({ id, title: "Trip" });
    await until(() => title() === "Trip");
    await backend.ops.doc.setProperties({ id, set: { icon: "🚀" } });
    await until(() => favicon() === faviconUrl({ icon: "🚀" }));

    // No document: the view's title, and Lydie's own icon.
    host.app.open("/trash");
    await until(() => title() === "Trash");
    expect(favicon()).toBe("/favicon.svg");
  });

  test("shows a collection as one", async () => {
    const { host, backend, title } = await setup();
    const { id } = await backend.ops.doc.create({ workspaceId: WS, title: "Books" });
    await backend.ops.database.create({ workspaceId: WS, documentId: id });
    host.app.openDoc(id);
    await until(() => title() === "Books" && favicon() === faviconUrl("collection"));
  });
});

describe("the favicon", () => {
  test("is well-formed whatever the icon is", () => {
    for (const icon of ["🚀", "👩‍💻", "doodle:star:blue", "doodle:nope", "<b>", "&", "Draft"]) {
      const doc = new DOMParser().parseFromString(faviconSvg({ icon }), "image/svg+xml");
      expect(doc.querySelector("parsererror")).toBeNull();
      expect(doc.documentElement.tagName.toLowerCase()).toBe("svg");
    }
  });

  test("draws an emoji whole, a doodle as its drawing, and one letter of a text", () => {
    expect(faviconSvg({ icon: "👩‍💻" })).toContain(">👩‍💻</text>");
    expect(faviconSvg({ icon: "doodle:star:blue" })).not.toContain("<text");
    expect(faviconSvg({ icon: "Draft" })).toContain(">D</text>");
    expect(faviconSvg({ icon: "<b>" })).toContain(">&lt;</text>");
  });
});
