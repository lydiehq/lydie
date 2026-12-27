import { expect, test } from "bun:test";

import type { SyncStatus } from "@lydie/sync";

import { homeNotice, homeTab, newPageSpace } from "./home";
import type { TreeItem } from "./page-tree";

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
