import { expect, test } from "bun:test";

import type { HomePage, HomeSection } from "@lydie/contract/screens";
import type { SyncStatus } from "@lydie/sync";

import { homeItems, homeNotice, homeTab, newPageSpace } from "./home";
import type { TreeItem } from "./page-tree";
import { rowIn, stepMove } from "./tree-drag";

test("Home speaks of sync only when something is up", () => {
  const status = (state: SyncStatus["state"], rejected = 0) =>
    homeNotice({ state, rejected, pendingOperations: 2 } as SyncStatus);
  expect(["synced", "syncing", "connecting"].map((s) => status(s as "synced"))).toEqual([
    null,
    null,
    null,
  ]);
  expect(status("offline")).toBe("Offline, 2 changes waiting");
  expect(status("auth-expired")).toBe("Sign in again to sync");
  expect(status("synced", 1)).toBe("1 change could not be saved");
});

test("a new page goes to the private section, or as on the web to everyone's teamspace", () => {
  const section = (key: string, teamspaceId: string | null, isDefault?: boolean): TreeItem => ({
    kind: "section",
    key,
    section: {
      key,
      title: key,
      collapsed: false,
      teamspaceId,
      ...(isDefault ? { isDefault } : {}),
    },
  });
  const items = [section("t2", "t2"), section("t1", "t1", true), section("private", null)];
  expect(newPageSpace(items)).toBeNull();
  expect(newPageSpace(items, "workspace")).toBe("t1");
  expect(newPageSpace(items.slice(2), "workspace")).toBeNull();
});

test("the search tab has an address only while there are tabs", () => {
  expect(homeTab("search", true)).toBe("search");
  expect(homeTab("nope", true)).toBe("home");
  expect(homeTab(undefined, true)).toBe("home");
  expect(homeTab("search", false)).toBe("home");
});

test("a drag finds each page's parent in what Home shows, and a favorite is not its place", () => {
  const page = (id: string, depth = 0, expanded: boolean | null = null): HomePage => ({
    kind: "page",
    id,
    title: id,
    icon: null,
    page: "page",
    depth,
    expanded,
    sheet: false,
  });
  const section = (id: string, kind: HomeSection["kind"], entries: HomeSection["entries"]) => ({
    id,
    kind,
    title: id,
    collapsed: false,
    canAdd: true,
    canArrange: true,
    message: null,
    entries,
  });
  const items = homeItems([
    section("favorites", "favorites", [page("b")]),
    section("t1", "pages", [
      page("a", 0, true),
      page("b", 1, true),
      page("c", 2),
      { kind: "more", id: "more:a", depth: 1 },
      page("d"),
    ]),
  ]);
  const at = (id: string) => {
    const found = rowIn(items, id);
    return found && [found.section, found.row.page.parentId];
  };
  expect(["a", "b", "c", "d"].map(at)).toEqual([
    ["t1", null],
    ["t1", "a"],
    ["t1", "b"],
    ["t1", null],
  ]);
  expect(new Set(items.map((item) => item.key)).size).toBe(items.length);
  expect(stepMove(items, "d", -1)).toEqual({ parentId: null, beforeId: "a" });
});
