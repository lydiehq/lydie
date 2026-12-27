import { expect, test } from "bun:test";

import type { TreeItem, TreeRow } from "./page-tree";
import { audienceChange, rowIn, stepMove, subtreeIn, treeDrop } from "./tree-drag";
import type { Spot } from "./tree-drag";

const page = (id: string, depth = 0, parentId: string | null = null, more = {}): TreeItem => ({
  kind: "page",
  key: id,
  row: { id, depth, page: { id, parentId }, sheet: false, expanded: false, ...more } as TreeRow,
});
const section = (key: string, teamspaceId?: string | null): TreeItem => ({
  kind: "section",
  key: `section:${key}`,
  section: {
    key,
    title: key,
    collapsed: false,
    ...(teamspaceId === undefined ? {} : { teamspaceId }),
  },
});
const favorite: TreeItem = { ...(page("b") as object), key: "favorite:b" } as TreeItem;

// 40 each, from the top.
const items: TreeItem[] = [
  section("favorites"), // 0
  favorite, // 40
  section("t1", "t1"), // 80
  page("a"), // 120
  page("a1", 1, "a"), // 160
  page("a2", 1, "a"), // 200
  page("deep", 2, "a2"), // 240
  page("b"), // 280
  { kind: "more", key: "more:t1", level: "t1", depth: 0 }, // 320
  section("private", null), // 360
  { kind: "empty", key: "empty:private", failed: false }, // 400
  section("shared"), // 440
  page("s"), // 480
  page("sheet", 1, "s", { sheet: true }), // 520
];
const spots = new Map<string, Spot>(items.map((item, i) => [item.key, { y: i * 40, height: 40 }]));
const drop = (id: string, y: number, deeper = 0) => {
  const found = treeDrop(items, spots, id, y, deeper);
  if (!found) return null;
  const { mark, ...to } = found;
  return {
    ...to,
    mark: mark.kind === "into" ? `into ${mark.id}` : `${mark.edge} ${mark.key} ${mark.depth}`,
  };
};

test("a page lands before, in or after the row under the finger", () => {
  expect(drop("b", 165)).toEqual({
    parentId: "a",
    beforeId: "a1",
    section: "t1",
    mark: "top a1 1",
  });
  expect(drop("b", 180)).toEqual({ parentId: "a1", section: "t1", mark: "into a1" });
  expect(drop("b", 195, 1)).toEqual({
    parentId: "a",
    afterId: "a1",
    section: "t1",
    mark: "bottom a1 1",
  });
  // Under a row whose pages show: the first of them.
  expect(drop("b", 155)).toEqual({
    parentId: "a",
    beforeId: "a1",
    section: "t1",
    mark: "bottom a 1",
  });
  // A sheet has no pages in it.
  expect(drop("b", 535)).toEqual({
    parentId: "s",
    beforeId: "sheet",
    section: "shared",
    mark: "top sheet 1",
  });
});

test("after the last of a level the finger's place to the side says how deep", () => {
  expect(drop("s", 275, 2)).toMatchObject({
    parentId: "a2",
    afterId: "deep",
    mark: "bottom deep 2",
  });
  expect(drop("s", 275, 1)).toMatchObject({ parentId: "a", afterId: "a2", mark: "bottom deep 1" });
  expect(drop("s", 275, 0)).toMatchObject({ parentId: null, afterId: "a", mark: "bottom deep 0" });
  expect(drop("s", 275, -3)).toMatchObject({ parentId: null, afterId: "a" });
});

test("sections take pages at their top, but not another person's", () => {
  expect(drop("b", 90)).toMatchObject({ parentId: null, beforeId: "a", section: "t1" });
  expect(drop("b", 370)).toEqual({
    parentId: null,
    section: "private",
    mark: "bottom section:private 0",
  });
  expect(drop("b", 410)).toMatchObject({ parentId: null, section: "private" });
  expect(drop("s", 330)).toEqual({
    parentId: null,
    afterId: "b",
    section: "t1",
    mark: "bottom more:t1 0",
  });
  expect(drop("b", 450)).toBeNull();
  expect(drop("b", 485)).toBeNull();
  expect(drop("b", 500)).toMatchObject({ parentId: "s", section: "shared" });
  expect(drop("b", 50)).toBeNull();
});

test("where it is, and in itself, is no place to go", () => {
  expect(drop("a", 90)).toBeNull();
  expect(drop("a", 130)).toBeNull();
  expect(drop("a", 260)).toBeNull();
  expect(drop("a", 285)).toBeNull();
  expect(drop("b", 330)).toBeNull();
  expect(drop("a2", 195, 0)).toBeNull();
  expect(drop("a1", 205)).toBeNull();
  // Out of its parent, to right under it.
  expect(drop("a2", 195, -1)).toMatchObject({ parentId: null, afterId: "a", mark: "bottom a1 0" });
});

test("a page carries what is in it, and a favorite is not the page's place", () => {
  expect([...subtreeIn(items, "a")]).toEqual(["a", "a1", "a2", "deep"]);
  expect([...subtreeIn(items, "b")]).toEqual(["b"]);
  expect(rowIn(items, "b")?.section).toBe("t1");
  expect(rowIn(items, "favorite:b")).toBeNull();
});

test("up and down go past the pages beside it, over what is in them", () => {
  expect(stepMove(items, "b", -1)).toEqual({ parentId: null, beforeId: "a" });
  expect(stepMove(items, "a", 1)).toEqual({ parentId: null, afterId: "b" });
  expect(stepMove(items, "a2", -1)).toEqual({ parentId: "a", beforeId: "a1" });
  expect(stepMove(items, "a2", 1)).toBeNull();
  // The next one stands in another section.
  expect(stepMove(items, "b", 1)).toBeNull();
  expect(stepMove(items, "s", 1)).toBeNull();
});

test("the list of the notes on this phone has no headings", () => {
  const plain = [page("a"), page("b")];
  const at = new Map(plain.map((item, i) => [item.key, { y: i * 40, height: 40 }]));
  expect(treeDrop(plain, at, "b", 5, 0)).toMatchObject({ parentId: null, beforeId: "a" });
  expect(treeDrop(plain, at, "a", 900, 0)).toMatchObject({ parentId: null, afterId: "b" });
});

test("a move asks when other people would see the page", () => {
  const mine = { teamspaceId: null, privateOwnerId: "me" };
  const unsent = { teamspaceId: null, privateOwnerId: null };
  const team = { teamspaceId: "t1", privateOwnerId: null };
  const theirs = { teamspaceId: null, privateOwnerId: "you" };
  const asks = (from: typeof mine | typeof team, to: typeof mine | typeof team) =>
    audienceChange(from as never, to as never, "me", "Design")?.message ?? null;
  expect(asks(mine, team)).toBe("Everyone in Design will see this page");
  expect(asks(team, mine)).toBe("Only you will see this page");
  expect(asks(mine, theirs as never)).toBe("The people it is shared with there will see this page");
  expect(asks(unsent as never, mine)).toBeNull();
  expect(asks(team, team)).toBeNull();
});
