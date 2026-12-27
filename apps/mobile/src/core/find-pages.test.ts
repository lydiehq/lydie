import { afterEach, expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { openNodeStore } from "@lydie/store/node";

import { assembleCore } from "./core-host";
import type { Core } from "./core-host";
import { findPages, pagesToJumpTo, placeLine, screensBack } from "./find-pages";
import type { FoundPage } from "./find-pages";
import { until } from "./hosted-test-utils";
import { openLocalWorkspace } from "./local-workspace";

const cleanups: (() => Promise<void> | void)[] = [];
afterEach(async () => {
  for (const clean of cleanups.splice(0).reverse()) await clean();
});

async function localCore(): Promise<Core> {
  const dir = mkdtempSync(join(tmpdir(), "lydie-mobile-"));
  cleanups.push(() => rmSync(dir, { recursive: true, force: true }));
  const store = await openNodeStore({ path: join(dir, "workspace.sqlite") });
  const core = await assembleCore(await openLocalWorkspace(store), null);
  cleanups.push(() => core.close());
  return core;
}

const line = (page: FoundPage) => `${page.title} [${page.place ? placeLine(page.place) : "?"}]`;

test("a page found says where it is and has its icon", async () => {
  const core = await localCore();
  const { workspaceId, runtime } = core;
  const { database } = await runtime.ops.database.create({ workspaceId, title: "Projects" });
  const row = await runtime.ops.database.createRow({ databaseId: database.id, title: "Website" });
  await runtime.ops.doc.create({
    workspaceId,
    title: "Zebra crossing",
    parentId: row.id,
    properties: { icon: "🦓" },
  });
  await runtime.ops.doc.create({ workspaceId, title: "Zebra" });
  const found: (readonly FoundPage[])[] = [];
  await findPages(core, "zebra", (pages) => found.push(pages));
  expect(found[0]!.map(line).sort()).toEqual(["Zebra []", "Zebra crossing [Projects / Website]"]);
  expect(found[0]!.find((p) => p.title === "Zebra crossing")?.properties.icon).toBe("🦓");

  // A page the server found and the phone does not have, and one whose top is in another's space.
  const hosted = { search: async () => [{ id: "far", title: "Zebra far", snippet: "", score: 1 }] };
  const there = {
    ...core,
    hosted: hosted as unknown as Core["hosted"],
    tree: { ...core.tree, sectionOf: () => "Private" },
  };
  found.length = 0;
  await findPages(there, "zebra", (pages) => found.push(pages));
  expect(found).toHaveLength(2);
  expect(found[1]!.map(line).sort()).toEqual([
    "Zebra [Private]",
    "Zebra crossing [Projects / Website]",
    "Zebra far [?]",
  ]);
});

test("a failure to read the pages is the caller's to hear, also while the server still searches", async () => {
  const core = await localCore();
  const unhandled: unknown[] = [];
  const note = (error: unknown) => unhandled.push(error);
  process.on("unhandledRejection", note);
  cleanups.push(() => void process.off("unhandledRejection", note));
  let answer = (_: never[]) => {};
  const failing = {
    ...core,
    hosted: {
      search: () => new Promise((resolve) => (answer = resolve)),
    } as unknown as Core["hosted"],
    store: Object.assign(Object.create(core.store) as Core["store"], {
      query: () => Promise.reject(new Error("database is locked")),
    }),
  };
  const found = findPages(failing, "getting", () => {}).then(
    () => null,
    (error: unknown) => String(error),
  );
  // Long enough for a rejection nobody took to be reported.
  await new Promise((resolve) => setTimeout(resolve, 50));
  answer([]);
  expect(await found).toContain("database is locked");
  expect(unhandled).toEqual([]);
});

test("before anything is typed: what was opened, then what changed, never the trash", async () => {
  const core = await localCore();
  const { workspaceId, runtime } = core;
  const make = async (title: string) => (await runtime.ops.doc.create({ workspaceId, title })).id;
  const [a, b, c] = [await make("A"), await make("B"), await make("C")];
  core.tree.visited(a!);
  core.tree.visited(b!);
  await runtime.ops.doc.delete({ id: b! });
  const pages = await pagesToJumpTo(core);
  expect(pages.map((p) => p.id).slice(0, 2)).toEqual([a!, c!]);
  expect(pages.map((p) => p.title)).not.toContain("B");
  expect(await pagesToJumpTo(core, 1)).toHaveLength(1);
});

test("what was opened is remembered per workspace", async () => {
  const core = await localCore();
  core.tree.visited("p1");
  core.tree.visited("p2");
  const saved = async () =>
    JSON.stringify(await core.store.layouts.load(`mobile-opened:${core.workspaceId}`));
  await until(async () => (await saved())?.includes("p2"), "what was opened to be kept");
  const again = await assembleCore(core, null);
  expect(again.tree.opened().map((o) => o.id)).toEqual(["p2", "p1"]);
  again.tree.close();
  const other = await assembleCore({ ...core, workspaceId: "other" }, null);
  expect(other.tree.opened()).toEqual([]);
  other.tree.close();
});

test("a breadcrumb goes back to the page when it is open below, the nearest one", () => {
  const routes = [
    { name: "index" },
    { name: "cloud/[id]", params: { id: "a" } },
    { name: "cloud/[id]", params: { id: "b", new: "1" } },
    { name: "cloud/[id]", params: { id: "a" } },
    { name: "page-menu", params: { page: "a" } },
  ];
  expect(screensBack(routes, "a")).toBe(1);
  expect(screensBack(routes, "b")).toBe(2);
  expect(screensBack(routes, "c")).toBeNull();
});
