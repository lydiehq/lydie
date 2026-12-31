import { describe, expect, test } from "bun:test";

import type { Backend, ChildEntry, LiveHandle, LiveState } from "@lydie/plugin-api";

import { collapseAllTrees, createTreeModel } from "./tree-model.ts";

function entry(id: string, parentId: string | null, childCount = 0): ChildEntry {
  return {
    id,
    workspaceId: "ws",
    parentId,
    title: id,
    sortKey: id,
    properties: {},
    createdAt: "",
    updatedAt: "",
    deletedAt: null,
    childCount,
  } as ChildEntry;
}

// A backend whose `doc.children` levels are set by hand; records which levels are watched.
// `databases`: the collections (by id) and their views.
function fakeBackend(
  levels: Record<string, ChildEntry[]>,
  databases: Record<string, { id: string; name: string; type: "table" | "board" }[]> = {},
) {
  const watched = new Set<string>();
  const params: Record<string, unknown>[] = [];
  const handles = new Map<string, { state: LiveState<unknown>; listeners: Set<() => void> }>();
  const all = Object.values(levels).flat();
  const list = () => Object.keys(databases).map((id) => ({ id, config: {}, createdAt: "" }));
  const backend = {
    info: { userId: "ada" },
    query: async (name: string, { id }: { id: string }) => {
      if (name === "database.list") return list();
      const above: ChildEntry[] = [];
      const parentOf = (child: string) =>
        all.find((d) => d.id === all.find((c) => c.id === child)?.parentId);
      for (let doc = parentOf(id); doc; doc = parentOf(doc.id)) above.unshift(doc);
      return above;
    },
    live(name: string, query: { parentId?: string | null; id?: string }) {
      let key: string;
      let data: unknown[];
      if (name === "database.list") {
        key = "databases";
        data = list();
      } else if (name === "database.get") {
        key = `views:${query.id}`;
        data = [{ views: databases[query.id!] ?? [] }];
      } else {
        params.push(query);
        key = query.parentId ?? "root";
        data = levels[key] ?? [];
      }
      let h = handles.get(key);
      if (!h) {
        h = { state: { data, isLoading: false, error: undefined }, listeners: new Set() };
        handles.set(key, h);
      }
      const handle = h;
      return {
        key,
        getSnapshot: () => handle.state,
        subscribe(listener: () => void) {
          handle.listeners.add(listener);
          watched.add(key);
          return () => {
            handle.listeners.delete(listener);
            if (handle.listeners.size === 0) watched.delete(key);
          };
        },
      } satisfies LiveHandle<unknown>;
    },
  } as unknown as Backend;
  const set = (key: string, data: unknown[]) => {
    const h = handles.get(key)!;
    h.state = { ...h.state, data };
    for (const listener of h.listeners) listener();
  };
  // Folders only: the collections query is always watched.
  const folders = () => [...watched].filter((k) => k !== "databases").sort();
  return { backend, watched, folders, set, params };
}

const tick = () => new Promise((r) => setTimeout(r, 0));

describe("tree model", () => {
  test("watches only the top level and expanded folders; rows keep identity", async () => {
    const a1 = entry("a1", "a");
    const { backend, watched, folders, set } = fakeBackend({
      root: [entry("a", null, 2), entry("b", null)],
      a: [a1, entry("a2", "a")],
    });
    const expanded: string[][] = [];
    const model = createTreeModel(backend, "ws", [], (ids) => expanded.push([...ids]));
    const off = model.subscribe(() => {});
    await tick();
    expect(model.rows().map((r) => r.id)).toEqual(["a", "b"]);
    expect(folders()).toEqual(["root"]);

    model.setExpanded("a", true);
    await tick();
    expect(model.rows().map((r) => [r.id, r.depth])).toEqual([
      ["a", 0],
      ["a1", 1],
      ["a2", 1],
      ["b", 0],
    ]);
    expect(folders()).toEqual(["a", "root"]);
    expect(expanded.at(-1)).toEqual(["a"]);

    // A change in one folder keeps the other rows as the same objects.
    const before = model.rows();
    set("a", [a1, { ...entry("a2", "a"), title: "renamed" }]);
    await tick();
    const after = model.rows();
    expect(after[0]).toBe(before[0]!);
    expect(after[1]).toBe(before[1]!);
    expect(after[2]).not.toBe(before[2]!);

    model.setExpanded("a", false);
    await tick();
    expect(folders()).toEqual(["root"]);
    off();
    expect(watched.size).toBe(0);
  });

  test("collapse all closes every folder of the trees on screen", async () => {
    const { backend, folders } = fakeBackend({
      root: [entry("a", null, 1), entry("b", null)],
      a: [entry("a1", "a", 1)],
      a1: [entry("a2", "a1")],
    });
    const expanded: string[][] = [];
    const model = createTreeModel(backend, "ws", ["a", "a1"], (ids) => expanded.push([...ids]));
    // Not on screen: left alone.
    const other = createTreeModel(backend, "ws", ["a"], () => {});
    const off = model.subscribe(() => {});
    await tick();
    expect(model.rows().map((r) => r.id)).toEqual(["a", "a1", "a2", "b"]);

    collapseAllTrees();
    await tick();
    expect(model.rows().map((r) => r.id)).toEqual(["a", "b"]);
    expect(folders()).toEqual(["root"]);
    expect(expanded.at(-1)).toEqual([]);
    expect(other.expandedIds()).toEqual(["a"]);
    off();
  });

  test("one space: its filter on the top level only, and a root filter that can change", async () => {
    const { backend, params } = fakeBackend({
      root: [entry("a", null, 1), entry("b", null), entry("c", null)],
      a: [entry("a1", "a")],
    });
    const model = createTreeModel(backend, "ws", ["a"], () => {}, {
      space: { teamspaceId: "t1" },
      rootFilter: (doc) => doc.id !== "b",
    });
    const off = model.subscribe(() => {});
    await tick();
    expect(params).toEqual([
      { workspaceId: "ws", parentId: null, teamspaceId: "t1" },
      { workspaceId: "ws", parentId: "a" },
    ]);
    expect(model.rows().map((r) => r.id)).toEqual(["a", "a1", "c"]);
    model.setRootFilter((doc) => doc.id === "b");
    await tick();
    expect(model.rows().map((r) => r.id)).toEqual(["b"]);
    model.setRootFilter(null);
    await tick();
    expect(model.rows().map((r) => r.id)).toEqual(["a", "a1", "b", "c"]);
    off();
  });

  test("reveal opens the folders above a document in this tree, and nothing for others", async () => {
    const { backend } = fakeBackend({
      root: [entry("a", null, 1), entry("other", null, 1)],
      a: [entry("a1", "a", 1)],
      a1: [entry("deep", "a1")],
      other: [entry("o1", "other")],
    });
    const model = createTreeModel(backend, "ws", [], () => {}, {
      rootFilter: (doc) => doc.id !== "other",
    });
    const off = model.subscribe(() => {});
    await tick();

    expect(await model.reveal("deep")).toBe("deep");
    await tick();
    expect(model.rows().map((r) => r.id)).toEqual(["a", "a1", "deep"]);

    // Under a top-level page this tree filters out: not here, nothing opened.
    expect(await model.reveal("o1")).toBe(null);
    expect(await model.reveal("missing")).toBe(null);
    expect(model.expandedIds()).toEqual(["a", "a1"]);
    off();
  });

  test("an expanded collection lists its views, not its pages", async () => {
    const { backend, folders, set } = fakeBackend(
      {
        root: [entry("tasks", null, 2), entry("b", null)],
        tasks: [entry("t1", "tasks"), entry("t2", "tasks")],
      },
      { tasks: [{ id: "v1", name: "All", type: "table" }] },
    );
    const model = createTreeModel(backend, "ws", ["tasks"], () => {});
    const off = model.subscribe(() => {});
    await tick();
    expect(model.rows().map((r) => [r.id, r.depth])).toEqual([
      ["tasks", 0],
      ["view:v1", 1],
      ["b", 0],
    ]);
    // Its pages are never read.
    expect(folders()).toEqual(["root", "views:tasks"]);

    // A new view shows; the rows before it keep identity.
    const before = model.rows();
    set("views:tasks", [
      {
        views: [
          { id: "v1", name: "All", type: "table" },
          { id: "v2", name: "Board", type: "board" },
        ],
      },
    ]);
    await tick();
    expect(model.rows().map((r) => r.id)).toEqual(["tasks", "view:v1", "view:v2", "b"]);
    expect(model.rows()[1]).toBe(before[1]!);

    // Turned back into a page: its pages show again.
    set("databases", []);
    await tick();
    expect(model.rows().map((r) => r.id)).toEqual(["tasks", "t1", "t2", "b"]);
    expect(folders()).toEqual(["root", "tasks"]);
    off();
  });

  test("a collection with no pages can still open to its views", async () => {
    const { backend } = fakeBackend(
      { root: [entry("tasks", null, 0)] },
      { tasks: [{ id: "v1", name: "All", type: "table" }] },
    );
    const model = createTreeModel(backend, "ws", [], () => {});
    const off = model.subscribe(() => {});
    await tick();
    expect(model.rows()[0]).toMatchObject({ id: "tasks", expandable: true, collection: true });
    model.setExpanded("tasks", true);
    await tick();
    expect(model.rows().map((r) => r.id)).toEqual(["tasks", "view:v1"]);
    off();
  });

  test("a collection a plugin owns is left out where the plugin is on, unless shown", async () => {
    const { backend, set } = fakeBackend(
      { root: [entry("tasks", null, 0), entry("notes", null)] },
      { tasks: [{ id: "v1", name: "All", type: "table" }] },
    );
    const owned = (hidden?: boolean, space: object = { privateOwnerId: "ada" }) => [
      {
        id: "tasks",
        createdAt: "",
        config: { owner: { plugin: "tasks", key: "tasks", hidden } },
        ...space,
      },
    ];
    const rowsOf = async (pluginOn: (id: string) => boolean, data: unknown[]) => {
      const model = createTreeModel(backend, "ws", [], () => {}, { pluginOn });
      const off = model.subscribe(() => {});
      set("databases", data);
      await tick();
      const ids = model.rows().map((r) => r.id);
      off();
      return ids;
    };
    expect(await rowsOf((id) => id === "tasks", owned())).toEqual(["notes"]);
    expect(await rowsOf((id) => id === "tasks", owned(false))).toEqual(["tasks", "notes"]);
    expect(await rowsOf(() => false, owned())).toEqual(["tasks", "notes"]);
    expect(await rowsOf((id) => id === "tasks", [{ id: "tasks", config: {} }])).toEqual([
      "tasks",
      "notes",
    ]);
    // Not the one the plugin's page shows: a colleague's, and one that everyone in a teamspace has.
    for (const space of [{ privateOwnerId: "ben" }, { teamspaceId: "general" }])
      expect(await rowsOf((id) => id === "tasks", owned(true, space))).toEqual(["tasks", "notes"]);
  });

  test("reveal stops at the outermost collection a page is in", async () => {
    const { backend } = fakeBackend(
      {
        root: [entry("p", null, 1)],
        p: [entry("tasks", "p", 1)],
        tasks: [entry("t1", "tasks", 1)],
        t1: [entry("sub", "t1")],
      },
      { tasks: [{ id: "v1", name: "All", type: "table" }] },
    );
    const model = createTreeModel(backend, "ws", [], () => {});
    const off = model.subscribe(() => {});
    await tick();
    expect(await model.reveal("sub")).toBe("tasks");
    await tick();
    expect(model.expandedIds()).toEqual(["p"]);
    expect(model.rows().map((r) => r.id)).toEqual(["p", "tasks"]);
    off();
  });
});
