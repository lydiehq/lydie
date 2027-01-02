// The host with real backends (SQLite through the Node driver) in happy-dom: tab pooling, render
// isolation, global undo and layout restore.
import { afterEach, describe, expect, test } from "bun:test";

import { operations } from "@lydie/contract";
import { createTestPlatform } from "@lydie/platform/testing";
import {
  createAndOpen,
  definePlugin,
  docIdOf,
  docPath,
  HOME_PATH,
  prefetchDoc,
  useQuery,
  useQuerySelect,
} from "@lydie/plugin-api";
import type { DocumentRef, PluginDef, ViewProps } from "@lydie/plugin-api";
import { pageRowViewParams } from "@lydie/plugin-api/databases";
import { createRuntime } from "@lydie/runtime";
import { groupsOf } from "@lydie/runtime/layout";
import { openNodeStore } from "@lydie/store/node";
import { act, cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { useEffect } from "react";

import { removeTempDatabases, tempDatabase } from "../../test/temp.ts";
import { createEventHub, createLocalBackend } from "../backend/local.ts";
import { handledOperations } from "../backend/registry.ts";
import { createMemoryStorage } from "../host/stores.ts";
import { startApp } from "../start.ts";
import { LydieApp } from "./LydieApp.tsx";

const WS = "01973200-0000-0000-0000-000000000000";
const closers: (() => Promise<void>)[] = [];

afterEach(async () => {
  cleanup();
  for (const fn of closers.splice(0).reverse()) await fn();
  await removeTempDatabases();
});

const counts = {
  mounts: new Map<string, number>(),
  renders: new Map<string, number>(),
  titles: new Map<string, number>(),
};
const bump = (map: Map<string, number>, key: string) => map.set(key, (map.get(key) ?? 0) + 1);

// A doc view that counts mounts and renders and reads the body (like the editor).
function CountingView({ tab }: ViewProps) {
  const id = docIdOf(tab.path) ?? "";
  bump(counts.renders, id);
  useEffect(() => {
    bump(counts.mounts, id);
  }, [id]);
  const { data } = useQuery("doc.get", { id, includeBody: true });
  return <div data-testid={`view-${id}`}>{data[0]?.body?.markdown ?? ""}</div>;
}

function CountingTitle({ path }: { path: string }) {
  const id = docIdOf(path) ?? "";
  bump(counts.titles, id);
  const title = useQuerySelect("doc.get", { id }, (s) => s.data[0]?.document.title ?? "");
  return <>{title}</>;
}

const menuRuns: string[] = [];

const testPlugin = definePlugin({
  id: "test-views",
  name: "Test views",
  activate(ctx) {
    ctx.views.register({
      path: "/d/:id",
      component: CountingView,
      tabTitle: CountingTitle as never,
    });
    ctx.documentMenu.register({
      id: "test.stamp",
      label: "Stamp page",
      run: (doc) => void menuRuns.push(doc.id),
      many: {
        label: (docs) => `Stamp ${docs.length} pages`,
        run: (docs) => void menuRuns.push(docs.map((d) => d.id).join(",")),
      },
    });
  },
});

async function setup(
  options: {
    path?: string;
    storage?: ReturnType<typeof createMemoryStorage>;
    platform?: Parameters<typeof createTestPlatform>[0];
    plugins?: readonly PluginDef[];
    holdMs?: number;
  } = {},
) {
  const path = options.path ?? tempDatabase();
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
  const platform = createTestPlatform(options.platform);
  const host = await startApp({
    backend,
    platform,
    plugins: [testPlugin, ...(options.plugins ?? [])],
    ...(options.holdMs !== undefined ? { holdMs: options.holdMs } : {}),
    storage: options.storage ?? createMemoryStorage(),
    layoutDebounceMs: 0,
  });
  const close = async () => {
    host.dispose();
    await host.layout.flush();
    await backend.close();
    await store.close();
  };
  closers.push(close);
  return { host, backend, runtime, path, close, platform };
}

async function settle(ms = 60) {
  await act(async () => {
    await new Promise((r) => setTimeout(r, ms));
  });
}

async function waitFor(predicate: () => boolean | Promise<boolean>, ms = 20_000) {
  const start = Date.now();
  while (!(await predicate())) {
    if (Date.now() - start > ms) throw new Error("Timed out");
    await settle(10);
  }
}

type TestHost = Awaited<ReturnType<typeof setup>>["host"];

async function openPalette(host: TestHost) {
  await act(async () => host.app.runCommand("core.palette"));
  const box = await screen.findByRole("combobox", { name: "Command palette" });
  await waitFor(() => screen.queryByTestId("picker-context") !== null);
  return box;
}

async function selectionSetup() {
  const { host, backend } = await setup();
  render(<LydieApp host={host} />);
  const open = async (id: string) => {
    await act(async () => host.app.openDoc(id));
    await settle();
  };
  const select = async (titles: readonly string[], options: { withContent?: boolean } = {}) => {
    const docs: DocumentRef[] = [];
    for (const title of titles) {
      const doc = await backend.ops.doc.create({
        workspaceId: WS,
        title,
        ...(options.withContent ? { markdown: `${title} body` } : {}),
      });
      docs.push({ id: doc.id, title, parentId: null });
    }
    const cleared = { count: 0 };
    let withdraw = () => {};
    await act(async () => {
      withdraw = host.app.documentSelection.publish({
        docs,
        top: docs,
        clear: () => {
          cleared.count++;
        },
      });
    });
    return { docs, cleared, withdraw: () => act(() => withdraw()) };
  };
  const titles = () => screen.getAllByRole("option").map((o) => o.textContent ?? "");
  return { host, backend, open, select, titles };
}

function resetCounts() {
  counts.mounts.clear();
  counts.renders.clear();
  counts.titles.clear();
}

describe("shell", () => {
  test("switching to a pooled tab mounts nothing; changing one tab re-renders nothing else", async () => {
    resetCounts();
    const { host, backend } = await setup();
    const docs: { id: string }[] = [];
    for (const title of ["One", "Two", "Three"]) {
      docs.push(
        await backend.ops.doc.create({ workspaceId: WS, title, markdown: `${title} body` }),
      );
    }
    render(<LydieApp host={host} />);
    await act(async () => {
      // The first replaces the window's Home tab.
      docs.forEach((doc, i) => host.app.openDoc(doc.id, { mode: i === 0 ? "replace" : "tab" }));
    });
    await waitFor(() => screen.queryByText("Three body") !== null);
    // Visit every tab once so all are pooled.
    const tabs = screen.getAllByTestId("tab");
    expect(tabs).toHaveLength(3);
    for (const tab of tabs) {
      await act(async () => fireEvent.click(tab));
    }
    await waitFor(() => docs.every((doc) => counts.mounts.has(doc.id)));
    const mountsBefore = new Map(counts.mounts);
    for (const doc of docs) expect(mountsBefore.get(doc.id)).toBe(1);

    // Switch back and forth: no view mounts again.
    for (const tab of [tabs[0]!, tabs[2]!, tabs[1]!]) {
      await act(async () => fireEvent.click(tab));
    }
    // Proves no view mounts again; nothing to wait for.
    await settle();
    expect(counts.mounts).toEqual(mountsBefore);
    // Hidden views stay in the DOM.
    expect(screen.getAllByTestId("tab-view")).toHaveLength(3);

    // The end of a new tab's opening transition re-renders the tab row. happy-dom runs none, so a
    // fallback timer would end it, and `fireEvent.transitionEnd` loses the property's name.
    for (const tab of tabs) {
      const end = new Event("transitionend", { bubbles: true });
      fireEvent(tab, Object.assign(end, { propertyName: "width" }));
    }

    // "Typing" in tab Two: a body save and a tab-state write. Only Two's view renders.
    const rendersBefore = new Map(counts.renders);
    const titlesBefore = new Map(counts.titles);
    await act(async () => {
      await backend.ops.doc.updateBody(
        { id: docs[1]!.id, markdown: "Two edited" },
        { history: false },
      );
    });
    await waitFor(() => screen.queryByText("Two edited") !== null);
    const twoTab = host.layout.getState().windows[0]!.root;
    const twoTabId = twoTab.type === "group" ? twoTab.tabs[1]!.id : "";
    await act(async () => host.app.setTabState(twoTabId, { scroll: 120 }));
    // Proves the other views do not re-render; nothing to wait for.
    await settle();
    expect(counts.renders.get(docs[0]!.id)).toBe(rendersBefore.get(docs[0]!.id));
    expect(counts.renders.get(docs[2]!.id)).toBe(rendersBefore.get(docs[2]!.id));
    expect(counts.renders.get(docs[1]!.id)!).toBeGreaterThan(rendersBefore.get(docs[1]!.id)!);
    // The tab bar titles did not re-render (the body save does not change the title).
    expect(counts.titles).toEqual(titlesBefore);
  });

  test("the pool evicts the least recently used view beyond its limit", async () => {
    resetCounts();
    const { host, backend } = await setup();
    const docs: { id: string }[] = [];
    for (let i = 0; i < 12; i++)
      docs.push(await backend.ops.doc.create({ workspaceId: WS, title: `D${i}` }));
    render(<LydieApp host={host} />);
    for (const [i, doc] of docs.entries()) {
      await act(async () => host.app.openDoc(doc.id, { mode: i === 0 ? "replace" : "tab" }));
    }
    // Default pool: 8 views; the active one is always mounted.
    await waitFor(
      () =>
        counts.mounts.has(docs.at(-1)!.id) &&
        screen.getAllByTestId("tab-view").length <= host.pool.limit,
    );
    // Re-activating an evicted tab mounts it again.
    const first = screen.getAllByTestId("tab")[0]!;
    await act(async () => fireEvent.click(first));
    await waitFor(() => counts.mounts.get(docs[0]!.id) === 2);
    expect(counts.mounts.get(docs[0]!.id)).toBe(2);
  });

  test("keys reuse the command list until a plugin's commands change", async () => {
    const { host } = await setup();
    // Zod's `safeParse` is an accessor, which `spyOn` does not take: count through a property.
    const input = operations["doc.delete"].input;
    const own = Object.getOwnPropertyDescriptor(input, "safeParse");
    const safeParse = input.safeParse.bind(input);
    let parses = 0;
    Object.defineProperty(input, "safeParse", {
      configurable: true,
      value: (...args: Parameters<typeof safeParse>) => (parses++, safeParse(...args)),
    });
    const press = () => host.handleKey(new KeyboardEvent("keydown", { key: "q" }));
    press();
    parses = 0;
    for (let i = 0; i < 5; i++) press();
    expect(parses).toBe(0);
    expect(host.app.commands().some((c) => c.id === "op.doc.delete")).toBe(true);

    // A plugin's command for the operation takes its place.
    const off = host.contributions.add("command", "test", {
      id: "test.delete",
      title: "Delete it",
      operation: "doc.delete",
      run() {},
    });
    const ids = host.app.commands().map((c) => c.id);
    expect(ids).toContain("test.delete");
    expect(ids).not.toContain("op.doc.delete");
    off();
    expect(host.app.commands().some((c) => c.id === "op.doc.delete")).toBe(true);
    if (own) Object.defineProperty(input, "safeParse", own);
    else delete (input as { safeParse?: unknown }).safeParse;
  });

  test("palette operations get the open document only where they require an id", async () => {
    const { host, backend } = await setup();
    const doc = await backend.ops.doc.create({ workspaceId: WS, title: "Open" });
    render(<LydieApp host={host} />);
    await act(async () => host.app.openDoc(doc.id));
    await waitFor(() => host.app.activeTab()?.path === docPath(doc.id));
    // database.create's optional `id` mints the new document; passing the open one conflicted.
    await act(async () => host.app.runCommand("op.database.create"));
    expect(host.toasts.get()).toEqual([]);
    const databases = await backend.query("database.list", { workspaceId: WS });
    expect(databases).toHaveLength(1);
    expect(databases[0]!.id).not.toBe(doc.id);
  });

  test("New document goes first among its siblings", async () => {
    const { host, backend } = await setup();
    for (const title of ["A", "B"]) await backend.ops.doc.create({ workspaceId: WS, title });
    await act(async () => host.app.runCommand("core.newDocument"));
    const top = await backend.query("doc.children", { workspaceId: WS, parentId: null });
    expect(top.map((d) => d.title)).toEqual(["Untitled", "A", "B"]);
  });

  test("Notion's page commands: go to parent and copy link", async () => {
    const { host, backend } = await setup();
    const parent = await backend.ops.doc.create({ workspaceId: WS, title: "Projects" });
    const child = await backend.ops.doc.create({
      workspaceId: WS,
      title: "Plan",
      parentId: parent.id,
    });
    render(<LydieApp host={host} />);
    await act(async () => host.app.openDoc(child.id));
    const written: string[] = [];
    const original = Object.getOwnPropertyDescriptor(navigator, "clipboard");
    Object.defineProperty(navigator, "clipboard", {
      configurable: true,
      value: { writeText: async (text: string) => void written.push(text) },
    });
    try {
      await act(async () => host.app.runCommand("core.copyLink"));
    } finally {
      if (original) Object.defineProperty(navigator, "clipboard", original);
    }
    expect(written).toEqual(["[[Plan]]"]);
    await act(async () => host.app.runCommand("core.goToParent"));
    expect(host.app.activeTab()?.path).toBe(docPath(parent.id));
  });

  test("in a browser tab, the browser's own shortcuts stay the browser's", async () => {
    const { host } = await setup({ platform: { capabilities: { browserTab: true } } });
    render(<LydieApp host={host} />);
    await screen.findByTestId("tab-bar");
    const seen: string[] = [];
    const listener = (event: KeyboardEvent) => seen.push(event.key);
    document.body.addEventListener("keydown", listener);
    const tabs = screen.queryAllByTestId("tab").length;
    try {
      // Ctrl+T (new browser tab) and Ctrl+Shift+I (developer tools) reach nothing in the page and
      // are not prevented; Ctrl+K still opens the palette.
      for (const init of [
        { key: "t", code: "KeyT", ctrlKey: true },
        { key: "I", code: "KeyI", ctrlKey: true, shiftKey: true },
      ]) {
        const event = new KeyboardEvent("keydown", { bubbles: true, cancelable: true, ...init });
        await act(async () => void document.body.dispatchEvent(event));
        expect(event.defaultPrevented).toBe(false);
      }
      expect(seen).toEqual([]);
      expect(screen.queryAllByTestId("tab")).toHaveLength(tabs);
      await act(async () => void fireEvent.keyDown(document.body, { key: "k", ctrlKey: true }));
      expect(host.overlay.get()?.id).toBe("core.palette");
      expect(seen).toEqual(["k"]);
    } finally {
      document.body.removeEventListener("keydown", listener);
    }
  });

  test("app.confirm shows an in-app dialog, one request at a time, and pauses keybindings", async () => {
    const { host } = await setup();
    render(<LydieApp host={host} />);
    let first: Promise<boolean> | undefined;
    let second: Promise<boolean> | undefined;
    await act(async () => {
      first = host.app.confirm({ message: "First?", confirmLabel: "Yes", destructive: true });
      second = host.app.confirm({ message: "Second?" });
    });
    await screen.findByRole("alertdialog", { name: "First?" });
    // Mod+K would open the palette under the dialog (the test platform is not macOS).
    const modK = () => act(async () => void fireEvent.keyDown(window, { key: "k", ctrlKey: true }));
    await modK();
    expect(host.overlay.get()).toBeNull();
    await act(async () => fireEvent.click(screen.getByRole("button", { name: "Yes" })));
    expect(await first).toBe(true);
    await screen.findByRole("alertdialog", { name: "Second?" });
    await act(async () => fireEvent.click(screen.getByRole("button", { name: "Cancel" })));
    expect(await second).toBe(false);
    expect(host.confirms.get()).toEqual([]);
    await modK();
    expect(host.overlay.get()?.id).toBe("core.palette");
  });

  test("Delete document asks only when the document has content", async () => {
    const { host, backend } = await setup();
    const empty = await backend.ops.doc.create({ workspaceId: WS, title: "Blank" });
    const full = await backend.ops.doc.create({ workspaceId: WS, title: "Plan", markdown: "Ship" });
    render(<LydieApp host={host} />);
    const isDeleted = async (id: string) =>
      (await backend.query("doc.get", { id, includeBody: false }))[0]?.document.deletedAt !== null;

    await act(async () => host.app.openDoc(empty.id));
    await waitFor(() => host.app.activeTab()?.path === docPath(empty.id));
    await act(async () => host.app.runCommand("op.doc.delete"));
    expect(screen.queryByRole("alertdialog")).toBeNull();
    expect(await isDeleted(empty.id)).toBe(true);

    await act(async () => host.app.openDoc(full.id));
    await waitFor(() => host.app.activeTab()?.path === docPath(full.id));
    let run: Promise<void> | undefined;
    await act(async () => void (run = host.app.runCommand("op.doc.delete")));
    const dialog = await screen.findByRole("alertdialog", { name: "Move “Plan” to the trash?" });
    expect(await isDeleted(full.id)).toBe(false);
    await act(async () =>
      fireEvent.click(within(dialog).getByRole("button", { name: "Move to trash" })),
    );
    await run;
    expect(await isDeleted(full.id)).toBe(true);
  });

  test("the palette searches documents by body text and opens the one chosen", async () => {
    const { host, backend } = await setup();
    const doc = await backend.ops.doc.create({
      workspaceId: WS,
      title: "Recipes",
      markdown: "Grandma's tomato soup with basil",
    });
    render(<LydieApp host={host} />);
    await act(async () => host.app.runCommand("core.palette"));
    const box = await screen.findByRole("combobox", { name: "Command palette" });
    await act(async () => fireEvent.change(box, { target: { value: "basil" } }));
    await waitFor(() => screen.queryByRole("option", { name: /Recipes/ }) !== null);
    // Commands that merely contain the letters rank under the documents.
    expect(screen.getAllByRole("option")[0]!.textContent).toContain("Recipes");
    await act(async () => fireEvent.keyDown(box, { key: "Enter" }));
    await waitFor(() => host.app.activeTab()?.path === docPath(doc.id));
    expect(screen.queryByRole("combobox", { name: "Command palette" })).toBeNull();
  });

  test("palette: title matches lead with their group as breadcrumb", async () => {
    const { host } = await setup();
    render(<LydieApp host={host} />);
    await act(async () => host.app.runCommand("core.palette"));
    const box = await screen.findByRole("combobox", { name: "Command palette" });
    expect(screen.getAllByRole("option").length).toBeGreaterThan(5);
    await act(async () => fireEvent.change(box, { target: { value: "split" } }));
    const first = screen.getAllByRole("option")[0]!;
    expect(first.textContent).toContain("Tabs");
    expect(first.textContent).toContain("Split");
  });

  test("palette: a keyword finds a command; the sidebar's New menu lists what else can be made", async () => {
    const runs: string[] = [];
    const tracker = definePlugin({
      id: "tracker",
      name: "Tracker",
      activate(ctx) {
        ctx.commands.register({
          id: "tracker.new",
          title: "New collection",
          group: "Collection",
          keywords: ["database"],
          newMenu: "Collection",
          run: () => void runs.push("new"),
        });
      },
    });
    const { host } = await setup({ plugins: [tracker] });
    render(<LydieApp host={host} />);
    await act(async () => host.app.runCommand("core.palette"));
    const box = await screen.findByRole("combobox", { name: "Command palette" });
    await act(async () => fireEvent.change(box, { target: { value: "database" } }));
    expect(screen.getAllByRole("option")[0]!.textContent).toContain("New collection");
    await act(async () => fireEvent.keyDown(box, { key: "Escape" }));

    await act(async () => fireEvent.click(screen.getByRole("button", { name: "New collection…" })));
    expect(screen.getByRole("menuitem", { name: "Document" })).toBeTruthy();
    await act(async () => fireEvent.click(screen.getByRole("menuitem", { name: "Collection" })));
    expect(runs).toEqual(["new"]);
  });

  test("palette: the open document is a pill whose actions lead; removing it leaves them out", async () => {
    menuRuns.length = 0;
    const { host, backend } = await setup();
    const doc = await backend.ops.doc.create({ workspaceId: WS, title: "Plan" });
    render(<LydieApp host={host} />);
    await act(async () => host.app.openDoc(doc.id));
    await waitFor(() => host.app.activeTab()?.path === docPath(doc.id));
    await act(async () => host.app.runCommand("core.palette"));
    const box = await screen.findByRole("combobox", { name: "Command palette" });
    await waitFor(() => screen.queryByTestId("picker-context") !== null);
    expect(screen.getByTestId("picker-context").textContent).toContain("Plan");
    const titles = () => screen.getAllByRole("option").map((o) => o.textContent ?? "");
    // The document's menu items and operations come first; Restore only applies to deleted ones.
    expect(titles()[0]).toContain("Stamp page");
    expect(titles()[1]).toContain("Delete document");
    expect(titles().some((t) => t.includes("Restore document"))).toBe(false);

    await act(async () => fireEvent.change(box, { target: { value: "stamp" } }));
    expect(titles()[0]).toContain("Stamp page");
    await act(async () => fireEvent.keyDown(box, { key: "Enter" }));
    expect(menuRuns).toEqual([doc.id]);

    await act(async () => host.app.runCommand("core.palette"));
    const again = await screen.findByRole("combobox", { name: "Command palette" });
    await waitFor(() => screen.queryByTestId("picker-context") !== null);
    await act(async () => fireEvent.keyDown(again, { key: "Backspace" }));
    expect(screen.queryByTestId("picker-context")).toBeNull();
    expect(titles().some((t) => t.includes("Delete document") || t.includes("Stamp page"))).toBe(
      false,
    );
  });

  test("palette: a selection is the pill before the open document; its actions lead", async () => {
    menuRuns.length = 0;
    const { host, backend, open, select, titles } = await selectionSetup();
    const plan = await backend.ops.doc.create({ workspaceId: WS, title: "Plan" });
    await open(plan.id);
    const { docs } = await select(["One", "Two", "Three"]);
    const box = await openPalette(host);
    expect(screen.getByTestId("picker-context").textContent).toContain("3 documents");
    expect(titles().slice(0, 3)).toEqual([
      expect.stringContaining("Open 3 documents in new tabs"),
      expect.stringContaining("Stamp 3 pages"),
      expect.stringContaining("Delete 3 documents"),
    ]);
    expect(
      titles().some((t) => /Stamp page|Delete document|Restore document|Add to favorites/.test(t)),
    ).toBe(false);

    await act(async () => fireEvent.change(box, { target: { value: "stamp" } }));
    expect(titles()[0]).toContain("Stamp 3 pages");
    await act(async () => fireEvent.keyDown(box, { key: "Enter" }));
    await settle();
    expect(menuRuns).toEqual([docs.map((d) => d.id).join(",")]);
  });

  test("palette: Delete N documents trashes the selection and clears it", async () => {
    const { host, backend, select, titles } = await selectionSetup();
    const { docs, cleared } = await select(["One", "Two", "Three"], { withContent: true });
    const box = await openPalette(host);
    await act(async () => fireEvent.change(box, { target: { value: "delete" } }));
    expect(titles()[0]).toContain("Delete 3 documents");
    await act(async () => fireEvent.keyDown(box, { key: "Enter" }));
    const dialog = await screen.findByRole("alertdialog", {
      name: "Move 3 documents to the trash?",
    });
    await act(async () =>
      fireEvent.click(within(dialog).getByRole("button", { name: "Move to trash" })),
    );
    await waitFor(() => cleared.count > 0);
    for (const doc of docs) {
      const [row] = await backend.query("doc.get", { id: doc.id, includeBody: false });
      expect(row?.document.deletedAt).not.toBeNull();
    }
    expect(cleared.count).toBe(1);
  });

  test("palette: removing the selection's pill moves to the open document, then to none", async () => {
    const { host, backend, open, select, titles } = await selectionSetup();
    const plan = await backend.ops.doc.create({ workspaceId: WS, title: "Plan" });
    await open(plan.id);
    await select(["One", "Two"]);
    const box = await openPalette(host);
    expect(screen.getByTestId("picker-context").textContent).toContain("2 documents");
    await act(async () => fireEvent.keyDown(box, { key: "Backspace" }));
    await waitFor(
      () => screen.getByTestId("picker-context").textContent?.includes("Plan") ?? false,
    );
    expect(titles()[0]).toContain("Stamp page");
    expect(titles().some((t) => t.includes("Delete 2 documents"))).toBe(false);
    await act(async () => fireEvent.keyDown(box, { key: "Backspace" }));
    expect(screen.queryByTestId("picker-context")).toBeNull();
  });

  test("palette: with no document open, removing the selection's pill leaves none", async () => {
    const { host, select } = await selectionSetup();
    await select(["One", "Two"]);
    const box = await openPalette(host);
    expect(screen.getByTestId("picker-context").textContent).toContain("2 documents");
    await act(async () => fireEvent.keyDown(box, { key: "Backspace" }));
    expect(screen.queryByTestId("picker-context")).toBeNull();
  });

  test("palette: a withdrawn selection leaves the open document as the pill", async () => {
    const { host, backend, open, select } = await selectionSetup();
    const plan = await backend.ops.doc.create({ workspaceId: WS, title: "Plan" });
    await open(plan.id);
    const { withdraw } = await select(["One", "Two"]);
    await withdraw();
    await openPalette(host);
    await waitFor(
      () => screen.getByTestId("picker-context").textContent?.includes("Plan") ?? false,
    );
    expect(screen.queryByText(/2 documents/)).toBeNull();
  });

  test("palette: a command with choices opens them as a page; the chosen one is its args", async () => {
    const runs: unknown[] = [];
    const queries: string[] = [];
    const picker = definePlugin({
      id: "test-choices",
      name: "Test choices",
      activate(ctx) {
        ctx.commands.register({
          id: "test-choices.pickFruit",
          title: "Pick fruit",
          choices: {
            placeholder: "Search fruit",
            list: async (query) => {
              queries.push(query);
              return [
                { id: "apple", title: "Apple" },
                { id: "pear", title: "Pear", current: true },
              ].filter((c) => c.title.toLowerCase().includes(query.toLowerCase()));
            },
          },
          run: ({ args }) => void runs.push(args),
        });
      },
    });
    const { host } = await setup({ plugins: [picker] });
    render(<LydieApp host={host} />);
    const titles = () => screen.getAllByRole("option").map((o) => o.textContent ?? "");
    const open = async () => {
      if (!screen.queryByRole("combobox", { name: "Command palette" })) {
        await act(async () => host.app.runCommand("core.palette"));
      }
      const box = await screen.findByRole("combobox", { name: "Command palette" });
      await act(async () => fireEvent.change(box, { target: { value: "pick fruit" } }));
      await act(async () => fireEvent.keyDown(box, { key: "Enter" }));
      await waitFor(() => screen.queryByRole("option", { name: /Apple/ }) !== null);
      return box;
    };

    const box = await open();
    // Entering the page leaves the palette open, with the command as its pill and an empty search.
    expect(runs).toEqual([]);
    expect(screen.getByTestId("picker-context").textContent).toContain("Pick fruit");
    expect((box as HTMLInputElement).value).toBe("");
    expect(box.getAttribute("placeholder")).toBe("Search fruit");
    expect(titles()).toEqual(["Apple", "Pear(current)"]);
    await act(async () => fireEvent.change(box, { target: { value: "pe" } }));
    await waitFor(() => titles().length === 1);
    expect(queries.at(-1)).toBe("pe");
    await act(async () => fireEvent.keyDown(box, { key: "Enter" }));
    await waitFor(() => runs.length > 0);
    expect(runs).toEqual(["pear"]);
    expect(screen.queryByRole("combobox", { name: "Command palette" })).toBeNull();

    // Escape and Backspace in the empty search go back to the commands, without closing.
    const again = await open();
    await act(async () => fireEvent.keyDown(again, { key: "Escape" }));
    expect(screen.queryByRole("combobox", { name: "Command palette" })).not.toBeNull();
    expect(screen.queryByRole("option", { name: /Apple/ })).toBeNull();
    const third = await open();
    await act(async () => fireEvent.keyDown(third, { key: "Backspace" }));
    expect(screen.queryByRole("option", { name: /Apple/ })).toBeNull();
    expect(runs).toEqual(["pear"]);
  });

  test("palette: a switch shows what running it will do, and its own name still finds it", async () => {
    let on = false;
    const lamp = definePlugin({
      id: "test-lamp",
      name: "Test lamp",
      activate(ctx) {
        ctx.commands.register({
          id: "test-lamp.toggleLamp",
          title: "Toggle lamp",
          paletteTitle: () => (on ? "Turn off lamp" : "Turn on lamp"),
          run: () => {
            on = !on;
          },
        });
      },
    });
    const { host } = await setup({ plugins: [lamp] });
    render(<LydieApp host={host} />);
    const search = async (text: string) => {
      await act(async () => host.app.runCommand("core.palette"));
      const box = await screen.findByRole("combobox", { name: "Command palette" });
      await act(async () => fireEvent.change(box, { target: { value: text } }));
      return box;
    };
    const box = await search("lamp");
    expect(screen.getAllByRole("option")[0]!.textContent).toBe("Turn on lamp");
    await act(async () => fireEvent.keyDown(box, { key: "Enter" }));
    await waitFor(() => on);
    await search("toggle lamp");
    expect(screen.getAllByRole("option")[0]!.textContent).toBe("Turn off lamp");
    // Settings → Keyboard shortcuts lists it by its own name.
    expect(host.app.commands().find((c) => c.id === "test-lamp.toggleLamp")?.title).toBe(
      "Toggle lamp",
    );
  });

  test("Cmd+Z outside the editor undoes the active tab's operations", async () => {
    const { host, backend } = await setup();
    const doc = await backend.ops.doc.create({ workspaceId: WS, title: "Before" });
    render(<LydieApp host={host} />);
    await act(async () => host.app.openDoc(doc.id));
    await act(async () => {
      await backend.ops.doc.rename(
        { id: doc.id, title: "After" },
        { scope: host.app.historyScope() },
      );
    });
    await waitFor(() => backend.history.canUndo(host.app.historyScope()));
    await act(async () => {
      fireEvent.keyDown(document.body, { key: "z", code: "KeyZ", ctrlKey: true, metaKey: false });
    });
    await waitFor(() => backend.history.canRedo(host.app.historyScope()));
    expect(host.toasts.get()).toEqual([]);
    expect((await backend.ops.doc.get({ id: doc.id })).document.title).toBe("Before");
    // Inside a text field Cmd+Z belongs to the field.
    const input = document.createElement("input");
    document.body.append(input);
    await act(async () => {
      fireEvent.keyDown(input, { key: "z", code: "KeyZ", ctrlKey: true });
    });
    // Proves the field's Cmd+Z does not redo or undo; nothing to wait for.
    await settle();
    expect(backend.history.canRedo(host.app.historyScope())).toBe(true);
    input.remove();
  });

  test("keyboard: new tab, close, reopen, split, back and forward", async () => {
    const { host, backend } = await setup();
    const a = await backend.ops.doc.create({ workspaceId: WS, title: "A" });
    const b = await backend.ops.doc.create({ workspaceId: WS, title: "B" });
    render(<LydieApp host={host} />);
    const key = (init: Record<string, unknown>) =>
      act(async () => {
        fireEvent.keyDown(document.body, { ctrlKey: true, ...init });
      });
    await act(async () => host.app.openDoc(a.id));
    await act(async () => host.app.openDoc(b.id));
    await waitFor(() => host.app.activeTab()?.path === docPath(b.id));
    // Back/forward within the tab.
    await key({ key: "[", code: "BracketLeft" });
    expect(host.app.activeTab()?.path).toBe(docPath(a.id));
    await key({ key: "]", code: "BracketRight" });
    expect(host.app.activeTab()?.path).toBe(docPath(b.id));
    // New tab, close it, reopen it.
    await key({ key: "t", code: "KeyT" });
    expect(screen.getAllByTestId("tab")).toHaveLength(2);
    await key({ key: "w", code: "KeyW" });
    expect(screen.getAllByTestId("tab")).toHaveLength(1);
    await key({ key: "T", code: "KeyT", shiftKey: true });
    expect(screen.getAllByTestId("tab")).toHaveLength(2);
    // Split right.
    await key({ key: "\\", code: "Backslash" });
    expect(screen.getAllByTestId("tab-group")).toHaveLength(2);
    // Cmd+1 goes to the first tab of the focused group.
    await key({ key: "t", code: "KeyT" });
    const focused = [...groupsOf(host.layout.getState().windows[0]!.root)].find((g) =>
      g.tabs.some((t) => t.id === host.app.activeTab()?.id),
    )!;
    expect(focused.tabs).toHaveLength(2);
    expect(host.app.activeTab()?.id).toBe(focused.tabs[1]!.id);
    await key({ key: "1", code: "Digit1" });
    expect(host.app.activeTab()?.id).toBe(focused.tabs[0]!.id);
  });

  test("a page opened beside without focus leaves the first pane focused; a tab can be sent elsewhere", async () => {
    const { host, backend } = await setup();
    const [a, b, c] = await Promise.all(
      ["A", "B", "C"].map((title) => backend.ops.doc.create({ workspaceId: WS, title })),
    );
    render(<LydieApp host={host} />);
    await act(async () => host.app.openDoc(a!.id));
    await act(async () => host.app.openDoc(b!.id, { mode: "split", focus: false }));
    const groups = () => [...groupsOf(host.layout.getState().windows[0]!.root)];
    await waitFor(() => groups().length === 2);
    expect(groups().map((g) => g.tabs.map((t) => t.path))).toEqual([
      [docPath(a!.id)],
      [docPath(b!.id)],
    ]);
    // The pane it was opened from is still the one commands and the keyboard act on.
    expect(host.app.activeTab()?.path).toBe(docPath(a!.id));

    // The tab beside shows another page, without becoming the focused one.
    const beside = groups()[1]!.tabs[0]!;
    await act(async () => host.app.navigateTab(beside.id, docPath(c!.id)));
    expect(groups()[1]!.tabs.map((t) => t.path)).toEqual([docPath(c!.id)]);
    expect(host.app.activeTab()?.path).toBe(docPath(a!.id));

    // A second page opened beside joins that pane as a tab, focus still unmoved.
    await act(async () => host.app.openDoc(b!.id, { mode: "split", focus: false }));
    await waitFor(() => groups()[1]!.tabs.length === 2);
    expect(groups()[1]!.tabs.map((t) => t.path)).toEqual([docPath(c!.id), docPath(b!.id)]);
    expect(host.app.activeTab()?.path).toBe(docPath(a!.id));
  });

  test("close all tabs: every pane's unpinned tabs go, and reopen one at a time", async () => {
    const { host, backend } = await setup();
    const [a, b, c] = await Promise.all(
      ["A", "B", "C"].map((title) => backend.ops.doc.create({ workspaceId: WS, title })),
    );
    render(<LydieApp host={host} />);
    await act(async () => host.app.openDoc(a!.id));
    await act(async () => host.app.openDoc(b!.id, { mode: "tab" }));
    await act(async () => host.app.openDoc(c!.id, { mode: "split" }));
    const paths = () =>
      [...groupsOf(host.layout.getState().windows[0]!.root)].flatMap((g) =>
        g.tabs.map((t) => t.path),
      );
    await waitFor(() => paths().length === 3);
    const first = groupsOf(host.layout.getState().windows[0]!.root).next().value!.tabs[0]!;
    await act(async () => host.dispatch({ type: "pin", tabId: first.id, pinned: true }));
    expect(paths()).toEqual([docPath(a!.id), docPath(b!.id), docPath(c!.id)]);

    await act(async () => host.app.runCommand("core.closeAllTabs"));
    expect(paths()).toEqual([docPath(a!.id)]);
    expect(screen.getAllByTestId("tab-group")).toHaveLength(1);
    await act(async () => host.app.runCommand("core.reopenTab"));
    expect(paths()).toContain(docPath(c!.id));

    await act(async () => host.dispatch({ type: "pin", tabId: first.id, pinned: false }));
    await act(async () => host.app.runCommand("core.closeAllTabs"));
    expect(paths()).toEqual([HOME_PATH]);
    // Only Home left: nothing to close.
    expect(host.app.commands().find((cmd) => cmd.id === "core.closeAllTabs")?.enabled).toBe(false);
  });

  test("Linear's keys: G then X sequences and bare keys, only outside text, dialogs and lists", async () => {
    const { host } = await setup();
    const runs: string[] = [];
    for (const [id, keybinding] of [
      ["test.goX", "G X"],
      ["test.help", "?"],
      ["test.y", "Y"],
    ] as const) {
      host.contributions.add("command", "test", {
        id,
        title: id,
        keybinding,
        run: () => void runs.push(id),
      });
    }
    render(
      <>
        <LydieApp host={host} />
        <input aria-label="Field" />
        {/* oxlint-disable-next-line jsx-a11y/prefer-tag-over-role -- a list like react-aria's */}
        <div role="listbox" tabIndex={-1} aria-label="List" />
      </>,
    );
    const press = (init: { key: string; code?: string; shiftKey?: boolean; repeat?: boolean }) =>
      act(async () => void fireEvent.keyDown(document.activeElement ?? document.body, init));

    await press({ key: "g", code: "KeyG" });
    await press({ key: "Shift" });
    await press({ key: "x", code: "KeyX" });
    expect(runs).toEqual(["test.goX"]);
    // X alone is nothing; a key that does not continue the sequence is read on its own.
    await press({ key: "x", code: "KeyX" });
    await press({ key: "g", code: "KeyG" });
    await press({ key: "y", code: "KeyY" });
    expect(runs).toEqual(["test.goX", "test.y"]);
    await press({ key: "?", code: "Slash", shiftKey: true });
    expect(runs).toEqual(["test.goX", "test.y", "test.help"]);
    // Held down, a bare key does not repeat.
    await press({ key: "y", code: "KeyY", repeat: true });
    expect(runs).toHaveLength(3);

    // Typing, a list's own keys and an open overlay keep their letters.
    for (const label of ["Field", "List"]) {
      act(() => screen.getByLabelText(label).focus());
      await press({ key: "g", code: "KeyG" });
      await press({ key: "x", code: "KeyX" });
      await press({ key: "y", code: "KeyY" });
    }
    act(() => (document.activeElement as HTMLElement).blur());
    await act(async () => host.app.runCommand("core.palette"));
    await press({ key: "y", code: "KeyY" });
    expect(runs).toHaveLength(3);
  });

  test("back and forward buttons and two-finger swipes follow the tab's history", async () => {
    const { host, backend, platform } = await setup({
      platform: { capabilities: { trackpad: true } },
    });
    const a = await backend.ops.doc.create({ workspaceId: WS, title: "A" });
    const b = await backend.ops.doc.create({ workspaceId: WS, title: "B" });
    render(<LydieApp host={host} />);
    const back = () => screen.getByRole("button", { name: /^Go back/ });
    const forward = () => screen.getByRole("button", { name: /^Go forward/ });
    await act(async () => host.app.openDoc(a.id));
    await act(async () => host.app.openDoc(b.id));
    await waitFor(() => !back().hasAttribute("disabled"));
    expect(forward().hasAttribute("disabled")).toBe(true);
    await act(async () => fireEvent.click(back()));
    expect(host.app.activeTab()?.path).toBe(docPath(a.id));
    expect(back().hasAttribute("disabled")).toBe(true);
    await act(async () => fireEvent.click(forward()));
    expect(host.app.activeTab()?.path).toBe(docPath(b.id));
    // Scrolling left past the start goes back when the fingers lift.
    const scroll = (phase: "began" | "changed" | "ended", deltaX: number, timeStamp: number) =>
      platform.test.trackpadScroll({
        phase,
        momentumPhase: "none",
        deltaX,
        deltaY: 0,
        swipeEnabled: true,
        timeStamp,
        x: 400,
        y: 300,
      });
    await act(async () => {
      scroll("began", 0, 0);
      for (let i = 1; i <= 20; i++) scroll("changed", -12, i * 16);
    });
    expect(host.app.activeTab()?.path).toBe(docPath(b.id));
    await act(async () => scroll("ended", 0, 21 * 16));
    expect(host.app.activeTab()?.path).toBe(docPath(a.id));
  });

  test("collapsed, the left edge (not the toggle) peeks at the sidebar until the pointer leaves", async () => {
    const { host } = await setup();
    host.shell.set((s) => ({ ...s, sidebarOpen: false }));
    render(<LydieApp host={host} />);
    const trigger = () => document.querySelector<HTMLElement>("div[data-sidebar-peek-trigger]");
    await waitFor(() => trigger() !== null);
    const ledge = trigger()!;
    const toggle = screen.getByRole("button", { name: /^Expand sidebar/ });
    const away = screen.getByTestId("tab-bar");
    const peek = () => screen.queryByTestId("sidebar-peek")?.dataset.peek ?? "closed";
    // "leaving" lasts only as long as the exit animation, so it is recorded rather than polled.
    const phases: string[] = [];
    const observer = new MutationObserver(() => {
      if (phases.at(-1) !== peek()) phases.push(peek());
    });
    observer.observe(document.body, {
      subtree: true,
      attributes: true,
      attributeFilter: ["data-peek"],
    });
    try {
      // The pointer has to have been elsewhere first (an edge dragged to collapse it).
      fireEvent.pointerMove(ledge);
      // Longer than the open delay (100 ms): proves it does not open.
      await settle(150);
      expect(peek()).toBe("closed");
      fireEvent.pointerMove(away);
      fireEvent.pointerMove(ledge);
      await waitFor(() => peek() === "open");
      expect(screen.getByTestId("sidebar").closest("[inert]")).toBeNull();
      fireEvent.pointerMove(screen.getByTestId("sidebar"));
      // Longer than the close delay (300 ms): proves it stays open.
      await settle(400);
      expect(peek()).toBe("open");
      // A menu opened from the peek is drawn outside the shell and holds it open.
      const portal = document.body.appendChild(document.createElement("div"));
      fireEvent.pointerMove(portal);
      await settle(400);
      expect(peek()).toBe("open");
      portal.remove();
      phases.length = 0;
      fireEvent.pointerMove(away);
      await waitFor(() => peek() === "closed");
      expect(phases).toEqual(["leaving", "closed"]);
      expect(screen.getByTestId("sidebar").closest("[inert]")).not.toBeNull();
      // Hovering the toggle does not peek; pressing it expands the sidebar.
      fireEvent.pointerMove(toggle);
      // Longer than the open delay: proves it does not open.
      await settle(150);
      expect(peek()).toBe("closed");
      fireEvent.pointerMove(ledge);
      await waitFor(() => peek() === "open");
      fireEvent.keyDown(window, { key: "Escape" });
      await waitFor(() => peek() === "closed");
      // Opened for good, the sidebar is in the layout again.
      await act(async () => fireEvent.click(toggle));
      await waitFor(() => trigger() === null);
      expect(peek()).toBe("closed");
    } finally {
      observer.disconnect();
    }
  });

  test("on a phone the sidebar starts closed and opens over the page until a page opens", async () => {
    const real = window.matchMedia;
    // A 390 px touch screen.
    window.matchMedia = ((query: string) => ({
      matches: query.includes("max-width: 767px") || query.includes("hover: none"),
      media: query,
      addEventListener() {},
      removeEventListener() {},
    })) as unknown as typeof window.matchMedia;
    try {
      const { host, backend } = await setup();
      const doc = await backend.ops.doc.create({ workspaceId: WS, title: "Phone page" });
      expect(host.shell.get().sidebarOpen).toBe(true);
      render(<LydieApp host={host} />);
      await waitFor(() => !host.shell.get().sidebarOpen);
      expect(screen.queryByTestId("sidebar-drawer")).toBeNull();
      // No edge to hover on a touch screen.
      expect(document.querySelector("div[data-sidebar-peek-trigger]")).toBeNull();

      await act(async () => host.shell.set((s) => ({ ...s, sidebarOpen: true })));
      await screen.findByTestId("sidebar-drawer");
      // A column of its own would squeeze the page.
      expect(host.shell.get().sidebarOpen).toBe(true);
      await act(async () => host.app.openDoc(doc.id));
      await waitFor(() => !host.shell.get().sidebarOpen);
      expect(screen.queryByTestId("sidebar-drawer")).toBeNull();

      // Settings fill a phone's screen: the drawer would cover them.
      await act(async () => host.shell.set((s) => ({ ...s, sidebarOpen: true })));
      await screen.findByTestId("sidebar-drawer");
      await act(async () => host.app.overlays.open("core.palette"));
      await waitFor(() => !host.shell.get().sidebarOpen);
      await act(async () => host.app.overlays.close("core.palette"));

      await act(async () => host.shell.set((s) => ({ ...s, sidebarOpen: true })));
      fireEvent.pointerDown(await screen.findByTestId("sidebar-drawer-backdrop"));
      await waitFor(() => !host.shell.get().sidebarOpen);
    } finally {
      window.matchMedia = real;
    }
  });

  test("a window made narrow closes the sidebar, and has it back once wide", async () => {
    const real = window.matchMedia;
    let isNarrow = false;
    const listeners = new Set<() => void>();
    window.matchMedia = ((query: string) => ({
      matches: query.includes("max-width: 767px") && isNarrow,
      media: query,
      addEventListener: (_: string, listener: () => void) => listeners.add(listener),
      removeEventListener: (_: string, listener: () => void) => listeners.delete(listener),
    })) as unknown as typeof window.matchMedia;
    const resize = (narrow: boolean) =>
      act(async () => {
        isNarrow = narrow;
        for (const listener of [...listeners]) listener();
      });
    try {
      const { host } = await setup();
      const isOpen = () => host.shell.get().sidebarOpen;
      const set = (sidebarOpen: boolean) =>
        act(async () => host.shell.set((s) => ({ ...s, sidebarOpen })));
      render(<LydieApp host={host} />);
      expect(isOpen()).toBe(true);
      await resize(true);
      expect(isOpen()).toBe(false);
      expect(screen.queryByTestId("sidebar-drawer")).toBeNull();
      // Opened and closed as a drawer in between.
      await set(true);
      await screen.findByTestId("sidebar-drawer");
      await set(false);
      await resize(false);
      expect(isOpen()).toBe(true);

      // Closed by the person: it stays closed.
      await set(false);
      await resize(true);
      await resize(false);
      expect(isOpen()).toBe(false);
    } finally {
      window.matchMedia = real;
    }
  });

  test("the sidebar gives the reason of one refused change, and only the count of several", async () => {
    const { host, backend } = await setup();
    const refused = (operationId: string) => ({
      operationId,
      operation: "doc.rename",
      reason: { code: "forbidden", message: "Read only" },
      rejectedAt: "2027-01-02T00:00:00.000Z",
    });
    let status = { ...backend.status.get(), rejected: [refused("a")] };
    const listeners = new Set<() => void>();
    backend.status.get = () => status;
    backend.status.subscribe = (listener) => {
      listeners.add(listener);
      return () => listeners.delete(listener);
    };
    render(<LydieApp host={host} />);
    await screen.findByText("1 change was refused by the server: Read only");
    await act(async () => {
      status = { ...status, rejected: [refused("a"), refused("b")] };
      for (const listener of listeners) listener();
    });
    await screen.findByText("2 changes were refused by the server.");
  });

  test("a browser tab has no back and forward buttons", async () => {
    const { host } = await setup({ platform: { capabilities: { browserTab: true } } });
    render(<LydieApp host={host} />);
    await screen.findByTestId("tab-bar");
    expect(screen.queryByRole("button", { name: /^Go back/ })).toBeNull();
  });

  test("tabs leave a document when it goes to the trash, but not one opened from the trash", async () => {
    const { host, backend } = await setup();
    const folder = await backend.ops.doc.create({ workspaceId: WS, title: "Folder" });
    const child = await backend.ops.doc.create({
      workspaceId: WS,
      title: "Child",
      parentId: folder.id,
    });
    const other = await backend.ops.doc.create({ workspaceId: WS, title: "Other" });
    const pathOf = (tabId: string) => host.layout.getTab(tabId)?.path;
    // A page trashed before its first read counts as opened from the trash.
    const openChild = async (mode?: "tab") => {
      await act(async () => host.app.openDoc(child.id, mode && { mode }));
      const row = () => backend.live("doc.get", { id: child.id }).getSnapshot().data[0];
      await waitFor(() => row()?.document.deletedAt === null);
    };
    render(<LydieApp host={host} />);

    // Back to the page before.
    await act(async () => host.app.openDoc(other.id));
    const first = host.app.activeTab()!.id;
    await openChild();
    await act(async () => void (await backend.ops.doc.delete({ id: child.id })));
    await waitFor(() => pathOf(first) === docPath(other.id));
    expect(host.layout.getTab(first)!.forward).toEqual([]);

    // No history: to the parent.
    await act(async () => void (await backend.ops.doc.restore({ id: child.id })));
    await openChild("tab");
    const second = host.app.activeTab()!.id;
    await act(async () => void (await backend.ops.doc.delete({ id: child.id })));
    await waitFor(() => pathOf(second) === docPath(folder.id));

    // The folder goes with its child: back would land on the folder, so to a new tab page.
    await act(async () => void (await backend.ops.doc.restore({ id: child.id })));
    await openChild();
    expect(pathOf(second)).toBe(docPath(child.id));
    await act(async () => void (await backend.ops.doc.delete({ id: folder.id })));
    await waitFor(() => pathOf(second) === "/");

    // Opened from the trash: it stays.
    await act(async () => host.app.openDoc(child.id));
    // Proves the tab does not leave it; nothing to wait for.
    await settle(100);
    expect(pathOf(second)).toBe(docPath(child.id));
  });

  test("the layout is restored after a restart", async () => {
    const storage = createMemoryStorage();
    const first = await setup({ storage });
    const a = await first.backend.ops.doc.create({ workspaceId: WS, title: "A" });
    const b = await first.backend.ops.doc.create({ workspaceId: WS, title: "B" });
    first.host.app.openDoc(a.id);
    first.host.app.openDoc(b.id, { mode: "split" });
    first.host.app.setTabState(first.host.app.activeTab()!.id, { scroll: 42 });
    const before = first.host.layout.getState();
    await first.close();
    closers.splice(closers.indexOf(first.close), 1);

    const second = await setup({ path: first.path, storage });
    expect(second.host.layout.getState()).toEqual(before);
    expect(second.host.app.activeTab()?.path).toBe(docPath(b.id));
  });

  test("a page with a preload opens once its data is here; the open page stays meanwhile", async () => {
    const ready = new Map<string, () => void>();
    const slow = definePlugin({
      id: "test-slow",
      name: "Slow pages",
      activate(ctx) {
        ctx.views.register({
          path: "/slow/:id",
          component: () => null,
          // "/slow/here" has its data already.
          preload: (path) =>
            path === "/slow/here"
              ? undefined
              : new Promise<void>((resolve) => ready.set(path, resolve)),
        });
      },
    });
    const { host } = await setup({ plugins: [slow], holdMs: 80 });
    const path = () => host.app.activeTab()?.path;
    const start = path();

    host.app.open("/slow/here");
    expect(path()).toBe("/slow/here");

    host.app.open("/slow/a");
    expect(path()).toBe("/slow/here");
    ready.get("/slow/a")!();
    await waitFor(() => path() === "/slow/a");

    // Data that does not come in time: the page opens anyway and shows its own loading state.
    host.app.open("/slow/b");
    expect(path()).toBe("/slow/a");
    await waitFor(() => path() === "/slow/b");

    // Going elsewhere drops a waiting page.
    host.app.open("/slow/c");
    host.app.open("/slow/here");
    ready.get("/slow/c")!();
    // Longer than holdMs: proves the dropped page does not open after all.
    await settle(120);
    expect(path()).toBe("/slow/here");
    expect(start).not.toBe("/slow/here");
  });

  test("the first screen waits for the focused page's data, and no longer than its limit", async () => {
    let ready = () => {};
    const slow = definePlugin({
      id: "test-slow",
      name: "Slow pages",
      activate(ctx) {
        ctx.views.register({
          path: "/slow/:id",
          component: () => null,
          // "/slow/here" has its data already.
          preload: (path) =>
            path === "/slow/here" ? undefined : new Promise<void>((resolve) => (ready = resolve)),
        });
      },
    });
    const { host } = await setup({ plugins: [slow], holdMs: 0 });
    host.app.open("/slow/a");

    let shown = false;
    void host.firstScreen(5000).then(() => (shown = true));
    // Proves it is not shown while the page's data is still coming.
    await settle(120);
    expect(shown).toBe(false);
    ready();
    await waitFor(() => shown);

    // A chunk a mounted component still loads holds it too.
    host.app.open("/slow/here");
    let loaded = () => {};
    host.app.loading(new Promise<void>((resolve) => (loaded = resolve)));
    shown = false;
    void host.firstScreen(5000).then(() => (shown = true));
    await settle(120);
    expect(shown).toBe(false);
    loaded();
    await waitFor(() => shown);

    host.app.open("/slow/b");
    await host.firstScreen(50);
  });

  test("while a page is held, the focused tab says where it is going", async () => {
    let ready = () => {};
    const slow = definePlugin({
      id: "test-slow",
      name: "Slow pages",
      activate(ctx) {
        ctx.views.register({
          path: "/slow/:id",
          component: () => null,
          preload: () => new Promise<void>((resolve) => (ready = resolve)),
        });
      },
    });
    const { host } = await setup({ plugins: [slow], holdMs: 1000 });
    const heard: (string | undefined)[] = [];
    const off = host.app.subscribeActiveTab(() => heard.push(host.app.activeTab()?.opening));

    host.app.open("/slow/a");
    expect(host.app.activeTab()?.opening).toBe("/slow/a");
    expect(host.app.activeTab()?.path).not.toBe("/slow/a");
    ready();
    await waitFor(() => host.app.activeTab()?.path === "/slow/a");
    expect(host.app.activeTab()?.opening).toBeUndefined();
    // One change on landing: the new path and no destination together.
    expect(heard).toEqual(["/slow/a", undefined]);

    // A background tab is not where the focused tab goes.
    host.app.open("/slow/b", { mode: "background" });
    expect(host.app.activeTab()?.opening).toBeUndefined();
    // Nor does opening one drop the page the focused tab is waiting for.
    host.app.open("/slow/c");
    host.app.open("/slow/d", { mode: "background" });
    expect(host.app.activeTab()?.opening).toBe("/slow/c");
    off();
  });

  test("a new page is where the tab goes from the moment its row paints, and opens once written", async () => {
    const { host, backend } = await setup();
    const open = await backend.ops.doc.create({ workspaceId: WS, title: "Open" });
    await act(async () => host.app.openDoc(open.id));
    const top = backend.live("doc.children", { workspaceId: WS, parentId: null });
    const off = top.subscribe(() => {});
    await waitFor(() => !top.getSnapshot().isLoading);

    let id = "";
    const done = createAndOpen(host.app, (newId) => {
      id = newId;
      return backend.ops.doc.create({ workspaceId: WS, id, title: "Untitled", beforeId: open.id });
    });
    // Same task: the row is first, the tab is going to it and the open page stays meanwhile.
    expect(top.getSnapshot().data.map((d) => d.id)).toEqual([id, open.id]);
    expect(host.app.activeTab()?.opening).toBe(docPath(id));
    expect(host.app.activeTab()?.path).toBe(docPath(open.id));
    await act(async () => void (await done));
    await waitFor(() => host.app.activeTab()?.path === docPath(id));
    expect(host.app.activeTab()?.opening).toBeUndefined();

    // A create that fails opens nothing.
    const failed = createAndOpen(host.app, () => Promise.reject(new Error("no")));
    expect(host.app.activeTab()?.opening).toBeDefined();
    await expect(failed).rejects.toThrow("no");
    await waitFor(() => host.app.activeTab()?.opening === undefined);
    expect(host.app.activeTab()?.path).toBe(docPath(id));
    off();
  });

  test("prefetchDoc holds a page's queries: the view's first read has the body and its parents", async () => {
    const { backend } = await setup();
    const parent = await backend.ops.doc.create({ workspaceId: WS, title: "Parent" });
    const child = await backend.ops.doc.create({
      workspaceId: WS,
      title: "Child",
      parentId: parent.id,
      markdown: "Hello",
    });
    const waiting = prefetchDoc(backend, child.id);
    expect(waiting).toBeInstanceOf(Promise);
    await waiting;
    const body = backend.live("doc.get", { id: child.id, includeBody: true }).getSnapshot();
    expect(body.isLoading).toBe(false);
    expect(body.data[0]?.body?.markdown).toBe("Hello");
    expect(backend.live("doc.ancestors", { id: child.id }).getSnapshot().data).toEqual([
      { id: parent.id, title: "Parent" },
    ]);
    // All of it is here: nothing to wait for.
    expect(prefetchDoc(backend, child.id)).toBeUndefined();
  });

  test("prefetchDoc starts the collaborative body, and does not wait for one the server lacks", async () => {
    const { backend } = await setup();
    const doc = await backend.ops.doc.create({ workspaceId: WS, title: "New here" });
    const asked: string[] = [];
    // No access row has synced down for this page (it was made here): its body never "arrives".
    const collab = {
      open: () => {
        throw new Error("not opened");
      },
      prefetch: (id: string) => {
        asked.push(id);
        return new Promise<void>(() => {});
      },
    };
    await prefetchDoc(backend, doc.id, collab);
    expect(asked).toEqual([doc.id]);
  });

  test("prefetchDoc holds a collection page's row view: relation titles paint with the page", async () => {
    const { backend } = await setup();
    const projects = await backend.ops.database.create({ workspaceId: WS, title: "Projects" });
    const project = await backend.ops.database.createRow({
      databaseId: projects.database.id,
      title: "Mobile onboarding",
    });
    const tasks = await backend.ops.database.create({ workspaceId: WS, title: "Tasks" });
    const relation = await backend.ops.database.addProperty({
      databaseId: tasks.database.id,
      name: "Project",
      type: "relation",
      config: { relation: { databaseId: projects.database.id } },
    });
    const task = await backend.ops.database.createRow({
      databaseId: tasks.database.id,
      title: "Write copy",
    });
    await backend.ops.database.setValues({
      databaseId: tasks.database.id,
      rowIds: [task.id],
      set: { [relation.id]: [project.id] },
    });

    await prefetchDoc(backend, task.id);
    const definition = backend.live("database.get", { id: tasks.database.id }).getSnapshot();
    const params = pageRowViewParams(definition.data[0]!, task);
    const view = backend.live("database.view", params).getSnapshot();
    expect(view.isLoading).toBe(false);
    const item = view.data.find((i) => i.kind === "row" && i.row.id === task.id);
    const row = item?.kind === "row" ? item.row : null;
    expect(row?.computed[relation.id]).toEqual([
      expect.objectContaining({ id: project.id, title: "Mobile onboarding" }),
    ]);
  });
});
