// The tree as other plugins use it (the hosted spaces sidebar): one space's top level, drops from
// another tree through `onForeignDrop`, drops within the tree as `doc.move`.
import { afterEach, describe, expect, jest, mock, test } from "bun:test";

import {
  BackendProvider,
  gettingStartedId,
  HostProvider,
  selectionActions,
} from "@lydie/plugin-api";
import type {
  AppApi,
  Backend,
  ChildEntry,
  Contributed,
  DocumentSelection,
  HostBridge,
  LiveState,
  ToastOptions,
} from "@lydie/plugin-api";
import type { ConfirmOptions } from "@lydie/plugin-api/ui";
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";

import { DocumentTree } from "./DocumentTree.tsx";

afterEach(cleanup);

const T = "2026-11-13T00:00:00.000Z";
const doc = (id: string, title: string, teamspaceId: string | null): ChildEntry => ({
  id,
  workspaceId: "ws",
  parentId: null,
  title,
  sortKey: id,
  properties: {},
  createdAt: T,
  updatedAt: T,
  deletedAt: null,
  childCount: 0,
  teamspaceId,
});

const NONE: never[] = [];
const SYNCED = { sync: "synced" };
const pages = [doc("A1", "Roadmap", "t1"), doc("A2", "Notes", "t1"), doc("B1", "Diary", null)];
// Only the roadmap has a body; the others are empty pages.
const bodies: Record<string, string> = { A1: "Ship it", A2: "  \n", B1: "" };

// `collections`: which pages are collections, with their views.
function setup(
  top: ChildEntry[] = pages,
  {
    activeDocId,
    collections = {},
    documentMenu = NONE,
    expanded = null,
    linkClicks = "app",
    access = {},
  }: {
    // The space of a page and the level of who drags it; others: full access to a page in "t1".
    access?: Record<string, object>;
    activeDocId?: string;
    documentMenu?: readonly Contributed<"documentMenu">[];
    // Who handles modified clicks on links: the desktop app's way by default.
    linkClicks?: "app" | "browser";
    collections?: Record<string, { id: string; name: string; type: "table" | "board" }[]>;
    // What `app.storage` remembers as expanded; null: nothing yet.
    expanded?: string[] | null;
  } = {},
) {
  const activeTab = activeDocId ? { id: "tab", path: `/d/${activeDocId}` } : null;
  const confirms: ConfirmOptions[] = [];
  let answer = true;
  const queried: Record<string, unknown>[] = [];
  const executed: { id: string; input: unknown }[] = [];
  const transactions: { label: string; ops: { id: string; input: unknown }[] }[] = [];
  const opened: { id: string; mode: unknown }[] = [];
  const commands: { id: string; args: unknown }[] = [];
  const toasts: ToastOptions[] = [];
  const handles = new Map<string, unknown>();
  const backend = {
    info: { mode: "synced", workspaceId: "ws", persistent: true },
    status: { get: () => SYNCED, subscribe: () => () => {} },
    execute: async (id: string, input: unknown) => {
      executed.push({ id, input });
      return {};
    },
    transaction: async (label: string, fn: (ops: unknown) => Promise<unknown>) => {
      const ops: { id: string; input: unknown }[] = [];
      transactions.push({ label, ops });
      const record = (ns: string) =>
        new Proxy(
          {},
          {
            get: (_, m) => async (input: unknown) =>
              void ops.push({ id: `${ns}.${String(m)}`, input }),
          },
        );
      return fn(new Proxy({}, { get: (_, ns) => record(String(ns)) }));
    },
    query: async (name: string, params: { id?: string }) => {
      const page = top.find((p) => p.id === params.id);
      if (name === "doc.get" && page)
        return [{ document: page, body: { markdown: bodies[page.id] ?? "", version: 1 } }];
      if (name === "doc.access" && page)
        return [
          {
            teamspaceId: page.teamspaceId ?? null,
            privateOwnerId: page.teamspaceId ? null : "me",
            level: "full",
            ...access[page.id],
          },
        ];
      if (name === "workspace.teamspaces")
        return [
          { id: "t0", name: "General", isDefault: true },
          { id: "t1", name: "Design", isDefault: false },
        ];
      return [];
    },
    live: (name: string, params: Record<string, unknown>) => {
      const key = JSON.stringify([name, params]);
      const known = handles.get(key);
      if (known) return known;
      if (name === "doc.children") queried.push(params);
      const data =
        name === "doc.children" && params.parentId === null
          ? top.filter(
              (p) => params.teamspaceId === undefined || p.teamspaceId === params.teamspaceId,
            )
          : name === "database.list"
            ? Object.keys(collections).map((id) => ({ id, config: {} }))
            : name === "database.get"
              ? [{ views: collections[params.id as string] ?? [] }]
              : [];
      const state: LiveState<unknown> = { data, isLoading: false, error: undefined };
      const handle = { key, getSnapshot: () => state, subscribe: () => () => {} };
      handles.set(key, handle);
      return handle;
    },
  } as unknown as Backend;
  const published: DocumentSelection[] = [];
  const selectionListeners = new Set<() => void>();
  const selectionChanged = () => {
    for (const listener of [...selectionListeners]) listener();
  };
  const documentSelection: AppApi["documentSelection"] = {
    get: () => published.at(-1) ?? null,
    subscribe(listener) {
      selectionListeners.add(listener);
      return () => selectionListeners.delete(listener);
    },
    publish(selection) {
      published.push(selection);
      selectionChanged();
      return () => {
        const index = published.indexOf(selection);
        if (index !== -1) published.splice(index, 1);
        selectionChanged();
      };
    },
  };
  const host = {
    app: {
      backend,
      services: {
        account: { state: { get: () => ({ status: "signed-in", user: { id: "me" } }) } },
      },
      storage: { get: () => expanded, set() {} },
      notify: (toast: ToastOptions) => void toasts.push(toast),
      confirm: async (options: ConfirmOptions) => {
        confirms.push(options);
        return answer;
      },
      formatKeybinding: () => "⌘Z",
      historyScope: () => "default",
      openDoc: (id: string, options?: { mode?: unknown }) =>
        opened.push({ id, mode: options?.mode }),
      modeFor: (gesture: { metaKey?: boolean; button?: number }) =>
        gesture.button === 1 || gesture.metaKey ? "tab" : "replace",
      href: (path: string) => `https://app.test${path}`,
      linkClicks,
      activeTab: () => activeTab,
      runCommand: async (id: string, args: unknown) => void commands.push({ id, args }),
      subscribeActiveTab: () => () => {},
      documentSelection,
    },
    contributions: {
      list: (kind: string) => (kind === "documentMenu" ? documentMenu : NONE),
      subscribe: () => () => {},
    },
    tabs: { get: () => null, subscribe: () => () => {}, setState() {} },
  } as unknown as HostBridge;
  const setAnswer = (next: boolean) => void (answer = next);
  return {
    backend,
    host,
    queried,
    executed,
    transactions,
    opened,
    commands,
    confirms,
    toasts,
    setAnswer,
  };
}

// Bun's DOM has no DataTransfer: a minimal one that keeps types like a browser does.
function dataTransfer() {
  const data: Record<string, string> = {};
  return {
    types: [] as string[],
    effectAllowed: "all",
    dropEffect: "none",
    setData(type: string, value: string) {
      if (!(type in data)) this.types.push(type);
      data[type] = value;
    },
    getData: (type: string) => data[type] ?? "",
    clearData() {
      for (const type of Object.keys(data)) delete data[type];
      this.types.length = 0;
    },
    setDragImage() {},
  };
}

function drag(from: HTMLElement, to: HTMLElement) {
  const transfer = dataTransfer();
  fireEvent.dragStart(from, { dataTransfer: transfer });
  fireEvent.dragOver(to, { dataTransfer: transfer, clientY: 0 });
  fireEvent.drop(to, { dataTransfer: transfer, clientY: 0 });
}

// Delete looks at the documents (and may ask) before it acts: let those promises settle.
const pressDelete = (tree: HTMLElement) =>
  act(async () => {
    fireEvent.keyDown(tree, { key: "Delete" });
    await new Promise((r) => setTimeout(r, 0));
  });

const row = (tree: string, title: string) =>
  within(screen.getByRole("tree", { name: tree })).getByRole("treeitem", {
    name: new RegExp(title),
  });

// A row's link (its title, stretched over the row), which takes the row's clicks.
const link = (tree: string, title: string) =>
  within(row(tree, title)).getByRole("link", { name: new RegExp(title) });

describe("document tree over one space", () => {
  test("filters the top level; drops from another tree go to its handler", async () => {
    const { backend, host, queried, executed } = setup();
    const foreign = mock(async () => {});
    render(
      <BackendProvider backend={backend}>
        <HostProvider host={host}>
          <DocumentTree
            label="General"
            scroll="parent"
            dragKey="t1"
            space={{ teamspaceId: "t1" }}
            onForeignDrop={foreign}
          />
          <DocumentTree
            label="Private"
            scroll="parent"
            dragKey="private"
            space={{ teamspaceId: null, privateOwnerId: "me" }}
          />
        </HostProvider>
      </BackendProvider>,
    );
    await act(async () => {});
    expect(queried).toContainEqual({ workspaceId: "ws", parentId: null, teamspaceId: "t1" });
    expect(queried).toContainEqual({
      workspaceId: "ws",
      parentId: null,
      teamspaceId: null,
      privateOwnerId: "me",
    });
    expect(
      within(screen.getByRole("tree", { name: "General" }))
        .getAllByRole("treeitem")
        .map((el) => el.dataset.docId),
    ).toEqual(["A1", "A2"]);

    // Within a tree: an ordinary move, inside the target.
    await act(async () => drag(row("General", "Notes"), row("General", "Roadmap")));
    expect(executed.at(-1)).toEqual({ id: "doc.move", input: { id: "A2", parentId: "A1" } });

    // From the other tree: the handler, with the placement.
    await act(async () => drag(row("Private", "Diary"), row("General", "Roadmap")));
    expect(foreign).toHaveBeenCalledWith("B1", { parentId: "A1" });
    expect(executed.filter((e) => e.id === "doc.move")).toHaveLength(1);

    // Into a tree without a handler: refused (no move, no handler).
    await act(async () => drag(row("General", "Roadmap"), row("Private", "Diary")));
    expect(executed.filter((e) => e.id === "doc.move")).toHaveLength(1);
    expect(foreign).toHaveBeenCalledTimes(1);
  });
});

describe("a move that changes who sees a page", () => {
  const trees = async (options: Parameters<typeof setup>[1] = {}) => {
    const made = setup(pages, options);
    const foreign = mock(async () => {});
    render(
      <BackendProvider backend={made.backend}>
        <HostProvider host={made.host}>
          <DocumentTree
            label="Design"
            scroll="parent"
            dragKey="t1"
            space={{ teamspaceId: "t1" }}
            onForeignDrop={foreign}
          />
          <DocumentTree
            label="Private"
            scroll="parent"
            dragKey="private"
            space={{ teamspaceId: null }}
            onForeignDrop={foreign}
          />
        </HostProvider>
      </BackendProvider>,
    );
    await act(async () => {});
    return { ...made, foreign };
  };

  test("asks first, in the phone's words, and goes only on yes", async () => {
    const { confirms, foreign, setAnswer } = await trees();
    setAnswer(false);
    await act(async () => drag(row("Private", "Diary"), row("Design", "Roadmap")));
    expect(confirms).toEqual([
      {
        message: "Everyone in Design will see this page",
        detail: "The pages inside it move with it.",
        confirmLabel: "Move",
      },
    ]);
    expect(foreign).not.toHaveBeenCalled();

    setAnswer(true);
    await act(async () => drag(row("Design", "Roadmap"), row("Private", "Diary")));
    expect(confirms.at(-1)?.message).toBe("Only you will see this page");
    expect(foreign).toHaveBeenCalledTimes(1);
  });

  test("asks nothing among the same people", async () => {
    const { confirms, executed } = await trees();
    await act(async () => drag(row("Design", "Notes"), row("Design", "Roadmap")));
    expect(confirms).toEqual([]);
    expect(executed.at(-1)?.id).toBe("doc.move");
  });

  test("says why it cannot be done, without asking", async () => {
    const { confirms, foreign, toasts } = await trees({ access: { B1: { level: "edit" } } });
    await act(async () => drag(row("Private", "Diary"), row("Design", "Roadmap")));
    expect(confirms).toEqual([]);
    expect(foreign).not.toHaveBeenCalled();
    expect(toasts.at(-1)).toMatchObject({
      title: "Could not move",
      description: expect.stringContaining("takes full access to the page"),
    });
  });
});

describe("multiple selection", () => {
  test("Shift+click selects; delete and drag act on the selection as one step", async () => {
    const { backend, host, executed, transactions, opened, confirms } = setup();
    render(
      <BackendProvider backend={backend}>
        <HostProvider host={host}>
          <DocumentTree label="Docs" scroll="parent" />
        </HostProvider>
      </BackendProvider>,
    );
    await act(async () => {});
    const tree = screen.getByRole("tree", { name: "Docs" });
    const selectedIds = () =>
      within(tree)
        .getAllByRole("treeitem")
        .filter((el) => el.getAttribute("aria-selected") === "true")
        .map((el) => el.dataset.docId);

    // A plain click opens; Mod+click opens a tab (in the desktop app) and selects nothing.
    fireEvent.click(link("Docs", "Roadmap"));
    fireEvent.click(link("Docs", "Diary"), { metaKey: true });
    expect(opened).toEqual([
      { id: "A1", mode: "replace" },
      { id: "B1", mode: "tab" },
    ]);
    expect(selectedIds()).toEqual([]);

    // Shift+click selects from the last plainly clicked row.
    fireEvent.click(link("Docs", "Notes"), { shiftKey: true });
    expect(selectedIds()).toEqual(["A1", "A2"]);
    expect(opened).toHaveLength(2);

    // Delete takes the selection, in one transaction, after asking (the roadmap has a body).
    await pressDelete(tree);
    expect(confirms.map((c) => c.message)).toEqual(["Move 2 documents to the trash?"]);
    expect(transactions.at(-1)).toEqual({
      label: "Move 2 documents to trash",
      ops: [
        { id: "doc.delete", input: { id: "A1" } },
        { id: "doc.delete", input: { id: "A2" } },
      ],
    });
    expect(executed.filter((e) => e.id === "doc.delete")).toHaveLength(0);
    expect(selectedIds()).toEqual([]);

    // Dragging one of a selection moves all of it.
    fireEvent.click(link("Docs", "Notes"));
    fireEvent.click(link("Docs", "Diary"), { shiftKey: true });
    expect(selectedIds()).toEqual(["A2", "B1"]);
    await act(async () => drag(row("Docs", "Diary"), row("Docs", "Roadmap")));
    expect(transactions.at(-1)).toEqual({
      label: "Move 2 documents",
      ops: [
        { id: "doc.move", input: { id: "A2", parentId: "A1" } },
        { id: "doc.move", input: { id: "B1", parentId: "A1" } },
      ],
    });

    // A selected row dropped onto another selected row goes nowhere.
    const before = transactions.length;
    await act(async () => drag(row("Docs", "Diary"), row("Docs", "Notes")));
    expect(transactions).toHaveLength(before);

    // Mod+A selects every row, Escape clears it, a plain arrow drops it.
    fireEvent.keyDown(tree, { key: "a", metaKey: true });
    expect(selectedIds()).toEqual(["A1", "A2", "B1"]);
    fireEvent.keyDown(tree, { key: "Escape" });
    expect(selectedIds()).toEqual([]);
    fireEvent.keyDown(tree, { key: "ArrowDown", shiftKey: true });
    expect(selectedIds().length).toBeGreaterThan(0);
    fireEvent.keyDown(tree, { key: "ArrowDown" });
    expect(selectedIds()).toEqual([]);
  });

  test("a selection of several is offered to the palette, which can trash it", async () => {
    const { backend, host, transactions } = setup();
    render(
      <BackendProvider backend={backend}>
        <HostProvider host={host}>
          <DocumentTree label="Docs" scroll="parent" />
        </HostProvider>
      </BackendProvider>,
    );
    await act(async () => {});
    const tree = screen.getByRole("tree", { name: "Docs" });

    const current = () => host.app.documentSelection.get();
    const ids = () => current()?.docs.map((d) => d.id);

    // One selected row is not a selection the palette acts on.
    fireEvent.click(link("Docs", "Roadmap"));
    fireEvent.click(link("Docs", "Roadmap"), { shiftKey: true });
    expect(current()).toBeNull();
    fireEvent.click(link("Docs", "Diary"), { shiftKey: true });
    expect(ids()).toEqual(["A1", "A2", "B1"]);
    expect(current()?.top.map((d) => d.id)).toEqual(["A1", "A2", "B1"]);

    const selection = current()!;
    const trash = selectionActions(selection, [], host.app).find((a) => a.id === "delete");
    await act(async () => {
      await trash?.run();
    });
    expect(transactions.at(-1)).toEqual({
      label: "Move 3 documents to trash",
      ops: [
        { id: "doc.delete", input: { id: "A1" } },
        { id: "doc.delete", input: { id: "A2" } },
        { id: "doc.delete", input: { id: "B1" } },
      ],
    });
    expect(current()).toBeNull();

    fireEvent.keyDown(tree, { key: "a", metaKey: true });
    expect(ids()).toEqual(["A1", "A2", "B1"]);
    fireEvent.keyDown(tree, { key: "Escape" });
    expect(current()).toBeNull();
  });

  test("the menu on a row of a selection is the selection's; on another row, that row's", async () => {
    const ran: string[][] = [];
    const documentMenu = [
      {
        pluginId: "p",
        id: "star",
        label: "Star",
        order: 5,
        run() {},
        many: {
          label: (docs) => `Star ${docs.length} documents`,
          run: (docs) => void ran.push(docs.map((d) => d.id)),
        },
      },
      { pluginId: "p", id: "copy", label: "Copy link", run() {} },
    ] satisfies Contributed<"documentMenu">[];
    const { backend, host, opened } = setup(pages, { documentMenu });
    render(
      <BackendProvider backend={backend}>
        <HostProvider host={host}>
          <DocumentTree label="Docs" scroll="parent" />
        </HostProvider>
      </BackendProvider>,
    );
    await act(async () => {});
    const items = () => screen.getAllByRole("menuitem").map((i) => i.textContent);

    fireEvent.click(link("Docs", "Roadmap"));
    fireEvent.click(link("Docs", "Notes"), { shiftKey: true });
    opened.length = 0;

    fireEvent.contextMenu(row("Docs", "Notes"));
    await waitFor(() =>
      expect(items()).toEqual([
        "Open 2 in new tabs",
        "Star 2 documents",
        "Move 2 documents to trash",
      ]),
    );
    await act(async () =>
      fireEvent.click(screen.getByRole("menuitem", { name: "Star 2 documents" })),
    );
    expect(ran).toEqual([["A1", "A2"]]);

    fireEvent.contextMenu(row("Docs", "Roadmap"));
    await act(async () =>
      fireEvent.click(await screen.findByRole("menuitem", { name: "Open 2 in new tabs" })),
    );
    expect(opened).toEqual([
      { id: "A1", mode: "tab" },
      { id: "A2", mode: "background" },
    ]);

    fireEvent.contextMenu(row("Docs", "Diary"));
    await waitFor(() =>
      expect(items()).toEqual([
        "Open in new tab",
        "Open to the right",
        "New document inside",
        "Rename",
        "Copy link",
        "Star",
        "Move to trash",
      ]),
    );
    expect(host.app.documentSelection.get()).toBeNull();
  });
});

describe("rows are links", () => {
  test("on the web a plain click opens in the app and modified clicks are the browser's", async () => {
    const { backend, host, opened } = setup(pages, { linkClicks: "browser" });
    render(
      <BackendProvider backend={backend}>
        <HostProvider host={host}>
          <DocumentTree label="Docs" scroll="parent" />
        </HostProvider>
      </BackendProvider>,
    );
    await act(async () => {});
    const roadmap = link("Docs", "Roadmap");
    expect(roadmap.getAttribute("href")).toBe("https://app.test/d/A1");
    // fireEvent returns false when the default (following the link) was prevented.
    expect(fireEvent.click(roadmap)).toBe(false);
    expect(fireEvent.click(roadmap, { metaKey: true })).toBe(true);
    expect(fireEvent.click(roadmap, { ctrlKey: true })).toBe(true);
    expect(
      fireEvent(
        roadmap,
        new MouseEvent("auxclick", { button: 1, bubbles: true, cancelable: true }),
      ),
    ).toBe(true);
    expect(opened).toEqual([{ id: "A1", mode: "replace" }]);
    // Shift+click is still the tree's: it selects instead of opening a window.
    expect(fireEvent.click(link("Docs", "Diary"), { shiftKey: true })).toBe(false);
    expect(opened).toHaveLength(1);
  });

  test("in the desktop app every click is the app's", async () => {
    const { backend, host, opened } = setup();
    render(
      <BackendProvider backend={backend}>
        <HostProvider host={host}>
          <DocumentTree label="Docs" scroll="parent" />
        </HostProvider>
      </BackendProvider>,
    );
    await act(async () => {});
    const roadmap = link("Docs", "Roadmap");
    expect(fireEvent.click(roadmap, { metaKey: true })).toBe(false);
    expect(
      fireEvent(
        roadmap,
        new MouseEvent("auxclick", { button: 1, bubbles: true, cancelable: true }),
      ),
    ).toBe(false);
    expect(opened).toEqual([
      { id: "A1", mode: "tab" },
      { id: "A1", mode: "tab" },
    ]);
  });
});

describe("move to trash", () => {
  test("an empty page goes at once; one with a body asks first, and No keeps it", async () => {
    const { backend, host, executed, confirms, setAnswer } = setup();
    render(
      <BackendProvider backend={backend}>
        <HostProvider host={host}>
          <DocumentTree label="Docs" scroll="parent" />
        </HostProvider>
      </BackendProvider>,
    );
    await act(async () => {});
    const tree = screen.getByRole("tree", { name: "Docs" });
    const deleted = () => executed.filter((e) => e.id === "doc.delete").map((e) => e.input);

    fireEvent.click(link("Docs", "Diary"));
    await pressDelete(tree);
    expect(confirms).toEqual([]);
    expect(deleted()).toEqual([{ id: "B1" }]);

    // Whitespace is not content.
    fireEvent.click(link("Docs", "Notes"));
    await pressDelete(tree);
    expect(confirms).toEqual([]);
    expect(deleted()).toEqual([{ id: "B1" }, { id: "A2" }]);

    setAnswer(false);
    fireEvent.click(link("Docs", "Roadmap"));
    await pressDelete(tree);
    expect(confirms).toHaveLength(1);
    expect(confirms[0]?.destructive).toBe(true);
    expect(deleted()).toHaveLength(2);

    setAnswer(true);
    await pressDelete(tree);
    expect(deleted()).toEqual([{ id: "B1" }, { id: "A2" }, { id: "A1" }]);
  });

  test("the toast's Undo restores what it moved to the trash", async () => {
    const { backend, host, transactions, toasts } = setup();
    render(
      <BackendProvider backend={backend}>
        <HostProvider host={host}>
          <DocumentTree label="Docs" scroll="parent" />
        </HostProvider>
      </BackendProvider>,
    );
    await act(async () => {});
    const tree = screen.getByRole("tree", { name: "Docs" });

    fireEvent.click(link("Docs", "Diary"));
    await pressDelete(tree);
    const toast = toasts.at(-1);
    expect(toast?.action).toBeDefined();
    await act(async () => toast?.action?.onPress());
    expect(transactions.at(-1)).toEqual({
      label: "Restore document",
      ops: [{ id: "doc.restore", input: { id: "B1" } }],
    });
  });
});

// The hover tests switch to fake timers after the first render, which reads its rows on a real one.
const wait = (ms: number) =>
  act(async () => {
    jest.advanceTimersByTime(ms);
  });

// The hover card's warm-up and cooldown are module state: run them out before the next test.
function realTimers() {
  cleanup();
  act(() => {
    jest.runOnlyPendingTimers();
  });
  jest.useRealTimers();
}

// A mouse that comes onto `el` at (x, y) and on a pixel. The card counts a move only where the
// position changes, and React Aria ignores the enter itself after a key press (keyboard modality).
function enter(el: Element, x: number, y: number) {
  fireEvent.pointerEnter(el, { pointerType: "mouse", clientX: x, clientY: y });
  fireEvent.pointerMove(el, { pointerType: "mouse", clientX: x + 1, clientY: y });
}

// happy-dom has no layout, and React Aria closes a card once the pointer is outside its row's box.
function placed(title: string, top: number) {
  const el = row("Docs", title);
  el.getBoundingClientRect = () => new DOMRect(0, top, 200, 28);
  return el;
}

function renderTree(options?: { activeDocId?: string }) {
  const { backend, host } = setup(pages, options);
  render(
    <BackendProvider backend={backend}>
      <HostProvider host={host}>
        <DocumentTree label="Docs" scroll="parent" />
      </HostProvider>
    </BackendProvider>,
  );
}

describe("hover card", () => {
  afterEach(realTimers);

  test("opens after a rest, switches at once while open, and a press puts it away", async () => {
    const { backend, host } = setup();
    render(
      <BackendProvider backend={backend}>
        <HostProvider host={host}>
          <DocumentTree label="Docs" scroll="parent" />
        </HostProvider>
      </BackendProvider>,
    );
    await act(async () => {});
    jest.useFakeTimers();
    const card = () => screen.queryByTestId("doc-hover-card");
    // happy-dom has no layout: give the row and the card a place, row left and card right of it.
    const place = (el: Element, rect: DOMRect) => {
      el.getBoundingClientRect = () => rect;
    };
    const pointerAt = (x: number, y: number) =>
      fireEvent.pointerMove(document.body, { pointerType: "mouse", clientX: x, clientY: y });

    // A real pointer moves before it enters; React Aria only counts hover from a pointer.
    const roadmap = row("Docs", "Roadmap");
    place(roadmap, new DOMRect(0, 0, 200, 28));
    pointerAt(300, 14);
    enter(roadmap, 190, 14);
    await wait(1100);
    expect(card()).toBeNull();
    await wait(500);
    expect(card()?.textContent).toContain("Roadmap");

    // The pointer can leave the row for the card, and the card stays while it is there.
    place(card()!, new DOMRect(220, 0, 300, 200));
    fireEvent.pointerLeave(roadmap, { pointerType: "mouse" });
    pointerAt(210, 14);
    pointerAt(360, 120);
    await wait(400);
    expect(card()?.textContent).toContain("Roadmap");
    // Off both, it closes after a moment.
    pointerAt(100, 600);
    await wait(250);
    expect(card()).toBeNull();

    // Row to row soon after: the next card without the wait.
    enter(row("Docs", "Notes"), 100, 46);
    await wait(100);
    expect(card()?.textContent).toContain("Notes");

    // A click (or drag) closes it, and it stays away until the pointer leaves the row.
    fireEvent.pointerDown(row("Docs", "Notes"));
    await wait(10);
    expect(card()).toBeNull();
    fireEvent.pointerMove(row("Docs", "Notes"), {
      pointerType: "mouse",
      clientX: 120,
      clientY: 46,
    });
    await wait(1600);
    expect(card()).toBeNull();

    // Touch never opens it.
    fireEvent.pointerLeave(row("Docs", "Notes"), { pointerType: "mouse" });
    await wait(500);
    fireEvent.pointerEnter(row("Docs", "Diary"), { pointerType: "touch" });
    await wait(1600);
    expect(card()).toBeNull();
  });
});

describe("hover card and tooltips", () => {
  afterEach(realTimers);

  test("a tooltip does not warm the card up, and a row's buttons hold it back", async () => {
    const { backend, host } = setup();
    render(
      <BackendProvider backend={backend}>
        <HostProvider host={host}>
          <DocumentTree label="Docs" scroll="parent" />
        </HostProvider>
      </BackendProvider>,
    );
    await act(async () => {});
    const card = () => screen.queryByTestId("doc-hover-card");
    const roadmap = row("Docs", "Roadmap");
    const add = within(roadmap).getByRole("button", { name: /New document inside/, hidden: true });

    // A tooltip is open (keyboard focus shows it at once)…
    fireEvent.keyDown(document.body, { key: "Tab" });
    act(() => add.focus());
    fireEvent.keyUp(document.body, { key: "Tab" });
    await screen.findByRole("tooltip");
    jest.useFakeTimers();
    // …and the card of a row entered right then still waits out its rest, leaving the tooltip.
    const notes = row("Docs", "Notes");
    enter(notes, 150, 46);
    await wait(400);
    expect(card()).toBeNull();
    expect(screen.queryByRole("tooltip")).not.toBeNull();
    await wait(1300);
    expect(card()?.textContent).toContain("Notes");
    expect(screen.queryByRole("tooltip")).not.toBeNull();
    // happy-dom has no layout: give the row and the card a place, then move off both.
    notes.getBoundingClientRect = () => new DOMRect(0, 0, 200, 28);
    card()!.getBoundingClientRect = () => new DOMRect(220, 0, 300, 200);
    fireEvent.pointerLeave(notes, { pointerType: "mouse" });
    fireEvent.pointerMove(document.body, { pointerType: "mouse", clientX: 100, clientY: 600 });
    await wait(800);
    expect(card()).toBeNull();

    // On one of the row's buttons: no card, however long.
    const actions = add.parentElement!;
    enter(roadmap, 20, 14);
    await wait(300);
    fireEvent.pointerEnter(actions, { pointerType: "mouse" });
    await wait(1700);
    expect(card()).toBeNull();
    // Back on the row, the rest starts over.
    fireEvent.pointerLeave(actions, { pointerType: "mouse", relatedTarget: roadmap });
    await wait(1100);
    expect(card()).toBeNull();
    await wait(600);
    expect(card()?.textContent).toContain("Roadmap");
  });
});

describe("hover card only when meant", () => {
  afterEach(realTimers);
  const card = () => screen.queryByTestId("doc-hover-card");

  test("a row that comes under a still pointer waits for it to move", async () => {
    renderTree();
    await act(async () => {});
    jest.useFakeTimers();
    const roadmap = placed("Roadmap", 0);
    // The pointer rests at (50, 14); the row arrives under it (a scroll, a folder opening).
    fireEvent.pointerMove(document.body, { pointerType: "mouse", clientX: 50, clientY: 14 });
    fireEvent.pointerEnter(roadmap, { pointerType: "mouse", clientX: 50, clientY: 14 });
    fireEvent.pointerMove(roadmap, { pointerType: "mouse", clientX: 50, clientY: 14 });
    await wait(1600);
    expect(card()).toBeNull();
    // Once it moves, the usual rest.
    fireEvent.pointerMove(roadmap, { pointerType: "mouse", clientX: 52, clientY: 14 });
    await wait(1100);
    expect(card()).toBeNull();
    await wait(500);
    expect(card()?.textContent).toContain("Roadmap");
  });

  test("a key press puts it away until the pointer moves again", async () => {
    renderTree();
    await act(async () => {});
    jest.useFakeTimers();
    const roadmap = placed("Roadmap", 0);
    fireEvent.pointerMove(document.body, { pointerType: "mouse", clientX: 300, clientY: 14 });
    enter(roadmap, 60, 14);
    await wait(1600);
    expect(card()?.textContent).toContain("Roadmap");

    // A modifier (as in Mod+click) leaves it; typing puts it away and keeps it away.
    fireEvent.keyDown(document.body, { key: "Meta" });
    await wait(10);
    expect(card()).not.toBeNull();
    fireEvent.keyDown(document.body, { key: "a" });
    await wait(300);
    expect(card()).toBeNull();
    fireEvent.pointerMove(roadmap, { pointerType: "mouse", clientX: 61, clientY: 14 });
    await wait(1600);
    expect(card()).toBeNull();

    // A real move starts the rest over, without the open card's head start.
    fireEvent.pointerMove(roadmap, { pointerType: "mouse", clientX: 63, clientY: 14 });
    await wait(1100);
    expect(card()).toBeNull();
    await wait(500);
    expect(card()?.textContent).toContain("Roadmap");
  });

  test("no card for the open document", async () => {
    renderTree({ activeDocId: "A1" });
    await act(async () => {});
    jest.useFakeTimers();
    fireEvent.pointerMove(document.body, { pointerType: "mouse", clientX: 300, clientY: 14 });
    enter(placed("Roadmap", 0), 70, 14);
    await wait(1600);
    expect(card()).toBeNull();
    fireEvent.pointerLeave(row("Docs", "Roadmap"), { pointerType: "mouse" });
    enter(placed("Notes", 32), 70, 46);
    await wait(1600);
    expect(card()?.textContent).toContain("Notes");
  });
});

describe("rows (as in v1)", () => {
  test("the icon of a page with pages inside is the toggle; dragged rows are marked", async () => {
    const folder = { ...doc("F1", "Projects", null), childCount: 2 };
    const { backend, host, queried } = setup([folder, doc("P1", "Plain", null)]);
    render(
      <BackendProvider backend={backend}>
        <HostProvider host={host}>
          <DocumentTree label="Docs" scroll="parent" />
        </HostProvider>
      </BackendProvider>,
    );
    await act(async () => {});

    // A page without pages inside has its icon and no toggle.
    const plain = row("Docs", "Plain");
    expect(within(plain).queryByRole("button", { name: "Expand" })).toBeNull();
    expect(plain.querySelector("[data-doc-icon]")).not.toBeNull();

    // With pages inside, the icon sits in the toggle (the caret takes its place on hover).
    const toggle = within(row("Docs", "Projects")).getByRole("button", { name: "Expand" });
    expect(toggle.querySelector("[data-doc-icon]")).not.toBeNull();
    await act(async () => fireEvent.click(toggle));
    expect(queried).toContainEqual({ workspaceId: "ws", parentId: "F1" });
    expect(row("Docs", "Projects").getAttribute("aria-expanded")).toBe("true");
    within(row("Docs", "Projects")).getByRole("button", { name: "Collapse" });

    // The dragged row dims until the drag ends.
    const transfer = dataTransfer();
    fireEvent.dragStart(row("Docs", "Plain"), { dataTransfer: transfer });
    expect(row("Docs", "Plain").dataset.dragging).toBe("true");
    fireEvent.dragEnd(row("Docs", "Plain"), { dataTransfer: transfer });
    expect(row("Docs", "Plain").dataset.dragging).toBeUndefined();
  });

  test("Getting started starts open until the tree remembers what is open", async () => {
    const welcome = { ...doc(gettingStartedId("ws"), "Getting started", null), childCount: 3 };
    const fresh = setup([welcome]);
    render(
      <BackendProvider backend={fresh.backend}>
        <HostProvider host={fresh.host}>
          <DocumentTree label="Docs" scroll="parent" />
        </HostProvider>
      </BackendProvider>,
    );
    await act(async () => {});
    expect(row("Docs", "Getting started").getAttribute("aria-expanded")).toBe("true");
    expect(fresh.queried).toContainEqual({ workspaceId: "ws", parentId: welcome.id });
    cleanup();

    const closed = setup([welcome], { expanded: [] });
    render(
      <BackendProvider backend={closed.backend}>
        <HostProvider host={closed.host}>
          <DocumentTree label="Docs" scroll="parent" />
        </HostProvider>
      </BackendProvider>,
    );
    await act(async () => {});
    expect(row("Docs", "Getting started").getAttribute("aria-expanded")).toBe("false");
  });
});

describe("collections in the tree", () => {
  test("a collection opens to its views, never its pages; a view opens the collection on it", async () => {
    const tasks = { ...doc("C1", "Tasks", null), childCount: 40 };
    const { backend, host, queried, commands } = setup([tasks, doc("B1", "Diary", null)], {
      collections: {
        C1: [
          { id: "v1", name: "All tasks", type: "table" },
          { id: "v2", name: "By status", type: "board" },
        ],
      },
    });
    render(
      <BackendProvider backend={backend}>
        <HostProvider host={host}>
          <DocumentTree label="Documents" scroll="parent" />
        </HostProvider>
      </BackendProvider>,
    );
    await act(async () => {});
    const collection = row("Documents", "Tasks");
    expect(collection.getAttribute("aria-expanded")).toBe("false");

    await act(async () => {
      fireEvent.click(within(collection).getByRole("button", { name: "Expand" }));
    });
    const tree = screen.getByRole("tree", { name: "Documents" });
    const views = within(tree).getAllByTestId("tree-view-row");
    expect(views.map((v) => v.textContent)).toEqual(["All tasks", "By status"]);
    expect(views[0]?.getAttribute("aria-level")).toBe("2");
    // The pages inside were never asked for.
    expect(queried.some((q) => q.parentId === "C1")).toBe(false);

    await act(async () => {
      fireEvent.click(within(views[1]!).getByRole("link"));
    });
    expect(commands).toEqual([
      { id: "databases.openView", args: { databaseId: "C1", viewId: "v2", mode: "replace" } },
    ]);
  });
});

describe("ending a drag or a rename", () => {
  function show() {
    const folder = { ...doc("F1", "Projects", null), childCount: 2 };
    const setupResult = setup([folder, doc("P1", "Plain", null)]);
    render(
      <BackendProvider backend={setupResult.backend}>
        <HostProvider host={setupResult.host}>
          <DocumentTree label="Docs" scroll="parent" />
        </HostProvider>
      </BackendProvider>,
    );
    return setupResult;
  }

  test("a cancelled drag does not open the folder it rested on later", async () => {
    jest.useFakeTimers();
    try {
      const { queried } = show();
      await act(async () => {});
      const transfer = dataTransfer();
      fireEvent.dragStart(row("Docs", "Plain"), { dataTransfer: transfer });
      fireEvent.dragOver(row("Docs", "Projects"), { dataTransfer: transfer, clientY: 0 });
      fireEvent.dragEnd(row("Docs", "Plain"), { dataTransfer: transfer });
      act(() => {
        jest.advanceTimersByTime(1000);
      });
      await act(async () => {});
      expect(queried).not.toContainEqual({ workspaceId: "ws", parentId: "F1" });
      expect(row("Docs", "Projects").getAttribute("aria-expanded")).toBe("false");
    } finally {
      cleanup();
      jest.useRealTimers();
    }
  });

  test("Enter and the blur after it rename once", async () => {
    const { executed } = show();
    await act(async () => {});
    const tree = screen.getByRole("tree", { name: "Docs" });
    fireEvent.click(link("Docs", "Plain"));
    await act(async () => void fireEvent.keyDown(tree, { key: "F2" }));
    const input = screen.getByRole("textbox", { name: "Document title" });
    fireEvent.change(input, { target: { value: "Renamed" } });
    await act(async () => {
      fireEvent.keyDown(input, { key: "Enter" });
      fireEvent.blur(input);
    });
    expect(executed.filter((e) => e.id === "doc.rename")).toHaveLength(1);
  });
});
