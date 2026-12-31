import { describe, expect, test } from "bun:test";

import type { DatabaseProperty } from "@lydie/contract";
import type { ChildEntry, DatabaseViewItem, LiveState } from "@lydie/plugin-api";
import type { DatabaseViewParams, DocWithBody } from "@lydie/plugin-api/core";

import { createLiveRegistry } from "./live-registry.ts";
import type { LiveSource } from "./live-registry.ts";
import { createOverlays, overlaySource, patcherFor, viewPatcher } from "./optimistic.ts";
import type { Patcher } from "./optimistic.ts";

const none = { properties: () => null };
const NEW = "01954000-0000-0000-0000-000000000000";

describe("optimistic doc.children", () => {
  test("a space's top level shows only pages created into that space", () => {
    const create = (teamspaceId: string | null | undefined) => ({
      id: NEW,
      workspaceId: "ws",
      title: "New",
      ...(teamspaceId !== undefined ? { teamspaceId } : {}),
    });
    const team = patcherFor(
      "doc.children",
      { workspaceId: "ws", parentId: null, teamspaceId: "t1" },
      none,
    )!;
    const mine = patcherFor(
      "doc.children",
      { workspaceId: "ws", parentId: null, teamspaceId: null, privateOwnerId: "me" },
      none,
    )!;
    const all = patcherFor("doc.children", { workspaceId: "ws", parentId: null }, none)!;
    expect(team([], "doc.create", create("t1"))).toHaveLength(1);
    expect(team([], "doc.create", create(null))).toBeNull();
    expect(mine([], "doc.create", create(null))).toHaveLength(1);
    expect(mine([], "doc.create", create(undefined))).toHaveLength(1);
    expect(mine([], "doc.create", create("t1"))).toBeNull();
    const row = all([], "doc.create", create("t1")) as ChildEntry[];
    expect(row[0]!.teamspaceId).toBe("t1");
  });
});

describe("optimistic database.get", () => {
  test("a moved option is in its place before the operation commits", () => {
    const option = (id: string) => ({ id, name: id, color: "gray" });
    const options = ["a", "b", "c"].map(option);
    const patch = patcherFor("database.get", { id: "db" }, none)!;
    const rows = [{ database: {}, properties: [{ id: "p", config: { options } }], views: [] }];
    const move = (propertyId: string) => ({ propertyId, optionId: "c", index: 0 });
    const [moved] = patch(rows, "database.moveOption", move("p")) as typeof rows;
    expect(moved!.properties[0]!.config.options.map((o) => o.id)).toEqual(["c", "a", "b"]);
    expect(patch(rows, "database.moveOption", move("other"))).toBeNull();
  });
});

describe("a saved change stays on screen", () => {
  const row = (id: string, title: string) => ({ id, title, sortKey: id }) as ChildEntry;
  function open(...rows: ChildEntry[]) {
    const overlays = createOverlays();
    let emit: (state: LiveState<ChildEntry>) => void = () => {};
    const source: LiveSource<ChildEntry> = (e) => {
      emit = e;
      return () => {};
    };
    const patcher = patcherFor("doc.children", { workspaceId: "ws", parentId: null }, none)!;
    const handle = createLiveRegistry().get("q", () =>
      overlaySource(source, patcher as Patcher<ChildEntry>, overlays),
    );
    handle.subscribe(() => {});
    const deliver = (...data: ChildEntry[]) => emit({ data, isLoading: false, error: undefined });
    deliver(...rows);
    return { overlays, deliver, titles: () => handle.getSnapshot().data.map((r) => r.title) };
  }

  test("a new page, through a result read before it was saved (LYD-772)", () => {
    const { overlays, deliver, titles } = open(row("a", "A"));
    overlays.begin("doc.create", { id: "b", workspaceId: "ws", title: "B" })(true);
    deliver(row("a", "A!"));
    expect(titles()).toEqual(["A!", "B"]);
    deliver(row("a", "A!"), row("b", "B"));
    expect(titles()).toEqual(["A!", "B"]);
    // Shown by the source once, it goes when the source says so.
    deliver(row("a", "A!"));
    expect(titles()).toEqual(["A!"]);
  });

  test("a rename and a deletion, the same way", () => {
    const { overlays, deliver, titles } = open(row("a", "A"), row("b", "B"));
    overlays.begin("doc.rename", { id: "a", title: "New" })(true);
    overlays.begin("doc.delete", { id: "b" })(true);
    deliver(row("a", "A"), row("b", "B"));
    expect(titles()).toEqual(["New"]);
  });

  test("the last of two renames wins when one result carries both", () => {
    const { overlays, deliver, titles } = open(row("a", "A"));
    overlays.begin("doc.rename", { id: "a", title: "One" })(true);
    overlays.begin("doc.rename", { id: "a", title: "Two" })(true);
    deliver(row("a", "Two"));
    expect(titles()).toEqual(["Two"]);
  });

  test("a new page and the title typed into it at once", () => {
    const { overlays, deliver, titles } = open(row("a", "A"));
    overlays.begin("doc.create", { id: "b", workspaceId: "ws", title: "" })(true);
    overlays.begin("doc.rename", { id: "b", title: "B" })(true);
    deliver(row("a", "A!"));
    expect(titles()).toEqual(["A!", "B"]);
    deliver(row("a", "A!"), row("b", ""));
    expect(titles()).toEqual(["A!", "B"]);
    deliver(row("a", "A!"), row("b", "B"));
    deliver(row("a", "A!"), row("b", "By someone else"));
    expect(titles()).toEqual(["A!", "By someone else"]);
  });

  test("a new page that is deleted at once stays away", () => {
    const { overlays, deliver, titles } = open(row("a", "A"));
    overlays.begin("doc.create", { id: "b", workspaceId: "ws", title: "B" })(true);
    overlays.begin("doc.delete", { id: "b" })(true);
    deliver(row("a", "A"));
    expect(titles()).toEqual(["A"]);
  });

  test("a move, until a result has the page in its new place", () => {
    const { overlays, deliver, titles } = open(row("a", "A"), row("b", "B"), row("c", "C"));
    overlays.begin("doc.move", { id: "c", parentId: null, beforeId: "a" })(true);
    deliver(row("a", "A!"), row("b", "B"), row("c", "C"));
    expect(titles()).toEqual(["C", "A!", "B"]);
    // Someone put another page in between: the source decides.
    const moved = { ...row("c", "C"), sortKey: "Z" };
    deliver(moved, row("0", "New"), row("a", "A!"), row("b", "B"));
    expect(titles()).toEqual(["C", "New", "A!", "B"]);
  });

  test("a new page moved at once, through the result that has it where it was made", () => {
    const { overlays, deliver, titles } = open(row("a", "A"));
    overlays.begin("doc.create", { id: "b", workspaceId: "ws", title: "B" })(true);
    overlays.begin("doc.move", { id: "b", parentId: null, beforeId: "a" })(true);
    deliver(row("a", "A"), row("b", "B"));
    expect(titles()).toEqual(["B", "A"]);
  });

  test("a move out of the list", () => {
    const { overlays, deliver, titles } = open(row("a", "A"), row("b", "B"));
    overlays.begin("doc.move", { id: "b", parentId: "a" })(true);
    deliver(row("a", "A!"), row("b", "B"));
    expect(titles()).toEqual(["A!"]);
  });

  test("not once it is undone", () => {
    const { overlays, deliver, titles } = open(row("a", "A"));
    overlays.begin("doc.create", { id: "b", workspaceId: "ws", title: "B" })(true);
    overlays.dropSettled();
    deliver(row("a", "A"));
    expect(titles()).toEqual(["A"]);
  });
});

for (const inProcess of [true, false]) {
  describe(`a collection's values stay on screen (${inProcess ? "local" : "remote"})`, () => {
    const item = (id: string, properties: Record<string, unknown>) =>
      ({ kind: "row", key: id, row: { id, title: id, properties } }) as unknown as DatabaseViewItem;
    function open(...items: DatabaseViewItem[]) {
      const overlays = createOverlays({ inProcess });
      let emit: (state: LiveState<DatabaseViewItem>) => void = () => {};
      const source: LiveSource<DatabaseViewItem> = (e) => {
        emit = e;
        return () => {};
      };
      const properties = [
        { id: "p1", key: "count", type: "number" },
        { id: "p2", key: "note", type: "text" },
      ] as DatabaseProperty[];
      const patcher = viewPatcher({ databaseId: "db" } as DatabaseViewParams, {
        properties: () => properties,
      });
      const handle = createLiveRegistry().get("q", () => overlaySource(source, patcher, overlays));
      handle.subscribe(() => {});
      const deliver = (...data: DatabaseViewItem[]) =>
        emit({ data, isLoading: false, error: undefined });
      deliver(...items);
      const edit = (rowId: string, set: Record<string, unknown>) =>
        overlays.begin("database.setValues", { databaseId: "db", rowIds: [rowId], set });
      const values = () =>
        handle.getSnapshot().data.map((i) => (i.kind === "row" ? i.row.properties : null));
      return { deliver, edit, values };
    }

    test("through a result of another edit, read before it was saved", () => {
      const { deliver, edit, values } = open(item("a", { count: 1 }), item("b", {}));
      edit("a", { p1: 2 })(true);
      deliver(item("a", { count: 1 }), item("b", { note: "x" }));
      expect(values()).toEqual([{ count: 2 }, { note: "x" }]);
      deliver(item("a", { count: 2 }), item("b", { note: "x" }));
      deliver(item("a", { count: 9 }), item("b", { note: "x" }));
      expect(values()).toEqual([{ count: 9 }, { note: "x" }]);
    });

    test("a cleared value does not come back", () => {
      const { deliver, edit, values } = open(item("a", { count: 1, note: "x" }));
      edit("a", { p1: null })(true);
      deliver(item("a", { count: 1, note: "y" }));
      expect(values()).toEqual([{ note: "y" }]);
    });

    test("what was stored shows when it is not what was typed", () => {
      const { deliver, edit, values } = open(item("a", { count: 1 }));
      const saved = edit("a", { p1: "2.0" });
      deliver(item("a", { count: 2 }));
      expect(values()).toEqual([{ count: 2 }]);
      saved(true);
      expect(values()).toEqual([{ count: 2 }]);
    });

    test("the second of two quick edits does not give way to the first", () => {
      const { deliver, edit, values } = open(item("a", { count: 1 }));
      edit("a", { p1: 2 })(true);
      edit("a", { p1: 3 })(true);
      deliver(item("a", { count: 2 }));
      expect(values()).toEqual([{ count: 3 }]);
      deliver(item("a", { count: 3 }));
      expect(values()).toEqual([{ count: 3 }]);
    });

    test("a failed edit goes back at once", () => {
      const { deliver, edit, values } = open(item("a", { count: 1 }));
      const settle = edit("a", { p1: 2 });
      deliver(item("a", { count: 1, note: "x" }));
      expect(values()).toEqual([{ count: 2, note: "x" }]);
      settle(false);
      expect(values()).toEqual([{ count: 1, note: "x" }]);
    });
  });
}

test("a page's own values stay on screen the same way", () => {
  const overlays = createOverlays({ inProcess: true });
  const page = (properties: object, title = "A") =>
    ({ document: { id: "a", title, properties, deletedAt: null } }) as unknown as DocWithBody;
  let emit: (state: LiveState<DocWithBody>) => void = () => {};
  const patcher = patcherFor("doc.get", { id: "a" }, none)! as Patcher<DocWithBody>;
  const handle = createLiveRegistry().get("q", () =>
    overlaySource<DocWithBody>((e) => ((emit = e), () => {}), patcher, overlays),
  );
  handle.subscribe(() => {});
  const deliver = (row: DocWithBody) => emit({ data: [row], isLoading: false, error: undefined });
  deliver(page({ Status: "Todo" }));
  overlays.begin("doc.setProperties", { id: "a", set: { Status: "Done" } })(true);
  deliver(page({ Status: "Todo" }, "Renamed"));
  expect(handle.getSnapshot().data[0]!.document).toMatchObject({
    title: "Renamed",
    properties: { Status: "Done" },
  });
});

describe("overlays in a batching registry", () => {
  test("a patch notifies at once; the source's own emissions wait for the batch (LYD-319)", () => {
    type Row = { id: string; title: string };
    const batches: (() => void)[] = [];
    const registry = createLiveRegistry({ schedule: (flush) => batches.push(flush) });
    const overlays = createOverlays();
    let emitReal: (state: LiveState<Row>) => void = () => {};
    const source: LiveSource<Row> = (emit) => {
      emitReal = emit;
      return () => {};
    };
    const rename: Patcher<Row> = (rows, op, input) =>
      op === "doc.rename"
        ? rows.map((r) => ({ ...r, title: (input as { title: string }).title }))
        : null;
    const handle = registry.get("q", () => overlaySource(source, rename, overlays));
    let notified = 0;
    handle.subscribe(() => notified++);
    const title = () => handle.getSnapshot().data[0]?.title;

    emitReal({ data: [{ id: "a", title: "Old" }], isLoading: false, error: undefined });
    expect(notified).toBe(0);
    batches.shift()!();
    expect(notified).toBe(1);

    const settle = overlays.begin("doc.rename", { id: "a", title: "New" });
    expect(notified).toBe(2);
    expect(title()).toBe("New");

    settle(true);
    emitReal({ data: [{ id: "a", title: "New" }], isLoading: false, error: undefined });
    expect(notified).toBe(2);
    batches.shift()!();
    expect(notified).toBe(3);
    expect(batches).toHaveLength(0);
  });
});
