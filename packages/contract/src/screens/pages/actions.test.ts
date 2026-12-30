import { expect, test } from "bun:test";

import { createPage, newPageInSection, newPageSpace } from "./actions.ts";
import type { TreeItem } from "./tree.ts";

function making(first: string | null, hosted = false) {
  const written: unknown[] = [];
  const asked: unknown[] = [];
  const ports = {
    workspaceId: "w1",
    hosted,
    newId: () => "new",
    reads: {
      once: async (...ask: unknown[]) => {
        asked.push(ask);
        return first ? [{ id: first }] : [];
      },
    },
    writer: { execute: async (...write: unknown[]) => void written.push(write) },
    tree: { place() {} },
  } as unknown as Parameters<typeof createPage>[0] & Parameters<typeof newPageInSection>[0];
  return { ports, written, asked };
}

test("a page made inside another goes before those already there", async () => {
  const { ports, written, asked } = making("a");
  await createPage(ports, "parent").created;
  expect(asked).toEqual([["children", { parentId: "parent", limit: 1 }]]);
  expect(written).toMatchObject([["doc.create", { id: "new", parentId: "parent", beforeId: "a" }]]);
});

test("a page made at the top goes first, and in a hosted workspace is the person's own", async () => {
  const { ports, written } = making("a", true);
  await newPageInSection(ports, null, "Trip");
  expect(written).toMatchObject([
    ["doc.create", { title: "Trip", parentId: null, beforeId: "a", teamspaceId: null }],
  ]);
});

test("the first page of all goes beside nothing", async () => {
  const { ports, written } = making(null);
  await createPage(ports).created;
  expect(written[0]).toEqual([
    "doc.create",
    { workspaceId: "w1", id: "new", parentId: null, title: "Untitled" },
  ]);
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
