import { expect, test } from "bun:test";

import type { Backend } from "@lydie/plugin-api";

import { resolveTarget } from "./resolve.ts";

test("a target finds a page by its title, and one titled with .base only by all of it", async () => {
  const pages = [
    { id: "01a26062-a101-7606-b936-81084d0632e1", title: "Tasks.base", parentId: null },
    { id: "01a26062-a101-7606-b936-81084d0632e2", title: "Tasks", parentId: null },
  ];
  const backend = {
    info: { mode: "local", workspaceId: "ws" },
    query: async (name: string, { id }: { id?: string }) =>
      name === "doc.search" ? pages : pages.filter((page) => page.id === id),
  } as unknown as Backend;
  expect(await resolveTarget(backend, "Tasks", null)).toBe(pages[1]!.id);
  // An embedded collection is written with it, as Obsidian does.
  expect(await resolveTarget(backend, "Tasks.base", null)).toBe(pages[1]!.id);
});
