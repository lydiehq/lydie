import { expect, test } from "bun:test";

import type { ChildEntry } from "../../entities.ts";
import type { PageReads } from "./reads.ts";
import { createPageTree } from "./tree.ts";

// Levels that answer when they are told to, each on its own, as live queries do.
function planted(expanded: string[], me: string | null = null) {
  const open = new Map<string, { data: unknown[]; listener: () => void }>();
  const keyOf = (name: string, ask: { parentId?: string | null; space?: object }) =>
    name === "children" ? (ask.parentId ?? JSON.stringify(ask.space ?? "top")) : name;
  const slot = (key: string) => {
    let found = open.get(key);
    if (!found) open.set(key, (found = { data: [], listener: () => {} }));
    return found;
  };
  const say = (key: string, data: unknown[]) => {
    const found = slot(key);
    found.data = data;
    found.listener();
  };
  const page = (id: string, inside = 1) =>
    ({
      id,
      title: id,
      properties: {},
      parentId: null,
      childCount: inside,
    }) as unknown as ChildEntry;
  const reads = {
    live(name: string, ask: { parentId?: string | null; space?: object }) {
      const found = slot(keyOf(name, ask));
      return {
        get state() {
          return { data: found.data, isLoading: false, error: undefined };
        },
        subscribe(listener: () => void) {
          found.listener = listener;
          return () => {
            found.listener = () => {};
          };
        },
        close() {},
      };
    },
  } as unknown as Pick<PageReads, "live">;
  const start = () => {
    const tree = createPageTree(reads, { expanded, favorites: false });
    if (me) tree.signedInAs(me);
    return () =>
      tree
        .getSnapshot()
        .items.flatMap((item) =>
          item.kind === "page"
            ? [`${"  ".repeat(item.row.depth)}${item.row.id}`]
            : item.kind === "section"
              ? [`# ${item.section.title}`]
              : [],
        );
  };
  return { page, say, start };
}
const TOP = '"top"';

test("a page that moved in is drawn where it went, before the level it left has answered", () => {
  const { page, say, start } = planted(["trip"]);
  say(TOP, [page("trip"), page("tent", 0)]);
  say("trip", [page("socks", 0)]);
  const shows = start();
  expect(shows()).toEqual(["trip", "  socks", "tent"]);
  say("trip", [page("socks", 0), page("tent", 0)]);
  expect(shows()).toEqual(["trip", "  socks", "  tent"]);
  say(TOP, [page("trip")]);
  expect(shows()).toEqual(["trip", "  socks", "  tent"]);
});

test("and one that moved out, whose old level is drawn first", () => {
  const { page, say, start } = planted(["trip"]);
  say(TOP, [page("trip")]);
  say("trip", [page("tent", 0)]);
  const shows = start();
  say(TOP, [page("trip"), page("tent", 0)]);
  expect(shows()).toEqual(["trip", "tent"]);
  say("trip", []);
  expect(shows()).toEqual(["trip", "tent"]);
});

test("what is in a page goes with it, once", () => {
  const { page, say, start } = planted(["trip", "tent"]);
  say(TOP, [page("trip"), page("tent")]);
  say("tent", [page("poles", 0)]);
  const shows = start();
  say("trip", [page("tent")]);
  expect(shows()).toEqual(["trip", "  tent", "    poles"]);
});

test("two pages that changed places come to an end", () => {
  const { page, say, start } = planted(["trip", "tent"]);
  say(TOP, [page("trip")]);
  say("trip", [page("tent")]);
  const shows = start();
  expect(shows()).toEqual(["trip", "  tent"]);
  say("tent", [page("trip")]);
  expect(shows()).toEqual(["trip", "  tent"]);
  say(TOP, [page("tent")]);
  say("trip", []);
  expect(shows()).toEqual(["tent", "  trip"]);
});

test("a page that went to another section is in that one only", () => {
  const { page, say, start } = planted([], "u1");
  const [own, team] = [{ privateOf: "u1" }, { teamspaceId: "t1" }].map((s) => JSON.stringify(s));
  say("teamspaces", [{ id: "t1", name: "Design", isDefault: false }]);
  say("memberships", [{ teamspaceId: "t1" }]);
  say(own!, [page("trip", 0), page("tent", 0)]);
  const shows = start();
  say(team!, [page("tent", 0)]);
  const [first, tent, ...rest] = shows();
  expect([first?.startsWith("# "), tent, ...rest]).toEqual([true, "tent", "# Private", "trip"]);
});
