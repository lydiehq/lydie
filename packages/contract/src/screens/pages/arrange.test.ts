import { expect, test } from "bun:test";

import { audienceChange, stepMove } from "./arrange.ts";
import type { ArrangeItem } from "./arrange.ts";

const page = (id: string, depth = 0, parentId: string | null = null): ArrangeItem => ({
  kind: "page",
  key: id,
  row: { id, depth, page: { parentId } },
});
const section = (key: string, teamspaceId?: string | null): ArrangeItem => ({
  kind: "section",
  key: `section:${key}`,
  section: { key, ...(teamspaceId === undefined ? {} : { teamspaceId }) },
});
const items: ArrangeItem[] = [
  section("favorites"),
  { ...page("b"), key: "favorite:b" },
  section("t1", "t1"),
  page("a"),
  page("a1", 1, "a"),
  page("a2", 1, "a"),
  page("deep", 2, "a2"),
  page("b"),
  section("private", null),
  { kind: "empty", key: "empty:private" },
  section("shared"),
  page("s"),
  page("under", 1, "s"),
];

test("up and down go past the pages beside it, over what is in them", () => {
  expect(stepMove(items, "b", -1)).toEqual({ parentId: null, beforeId: "a" });
  expect(stepMove(items, "a", 1)).toEqual({ parentId: null, afterId: "b" });
  expect(stepMove(items, "a2", -1)).toEqual({ parentId: "a", beforeId: "a1" });
  expect(stepMove(items, "a2", 1)).toBeNull();
  // The next one stands in another section.
  expect(stepMove(items, "b", 1)).toBeNull();
  expect(stepMove(items, "s", 1)).toBeNull();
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
