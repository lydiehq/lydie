import { afterEach, expect, jest, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { openNodeStore } from "@lydie/store/node";

import { until } from "../test/until.ts";
import { assembleCore } from "./core-host.ts";
import type { Core } from "./core-host.ts";
import { openLocalWorkspace } from "./local-workspace.ts";
import { createVisits, prefetchInside } from "./visits.ts";

const cleanups: (() => unknown)[] = [];
afterEach(async () => {
  jest.useRealTimers();
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup();
});

test("a page counts as opened once it has stood for 700 ms, and one passed through does not", () => {
  jest.useFakeTimers();
  const visited: string[] = [];
  const visits = createVisits({ tree: { visited: (id) => void visited.push(id) } });
  visits.shown("passed");
  jest.advanceTimersByTime(699);
  visits.shown("stayed");
  jest.advanceTimersByTime(400);
  // Said again, as a sheet over it closes: the time goes on.
  visits.shown("stayed");
  expect(visited).toEqual([]);
  jest.advanceTimersByTime(300);
  expect(visited).toEqual(["stayed"]);
  visits.shown(null);
  visits.shown("stayed");
  jest.advanceTimersByTime(700);
  expect(visited).toEqual(["stayed", "stayed"]);
});

test("an open page has the first twenty pages in it fetched, and a collection none of its rows", async () => {
  const dir = mkdtempSync(join(tmpdir(), "lydie-visits-"));
  cleanups.push(() => rmSync(dir, { recursive: true, force: true }));
  const store = await openNodeStore({ path: join(dir, "workspace.sqlite") });
  const core = await assembleCore(await openLocalWorkspace(store), null);
  cleanups.push(() => core.close());
  const { workspaceId, runtime, live } = core;
  const asked: (readonly string[])[] = [];
  const hosted = { prefetch: (ids: readonly string[]) => void asked.push(ids) } as Core["hosted"];
  const make = async (title: string, parentId: string | null) =>
    (await runtime.ops.doc.create({ workspaceId, title, parentId })).id;
  const page = await make("A page", null);
  const inside: string[] = [];
  for (let n = 0; n < 22; n++) inside.push(await make(`Page ${n}`, page));

  const off = prefetchInside({ hosted, live, workspaceId }, page);
  await until(() => asked.length > 0, "the pages in it");
  expect(asked[0]).toEqual(inside.slice(0, 20));
  off();

  asked.length = 0;
  const database = await runtime.ops.database.create({ workspaceId, title: "Books" });
  const books = database.database.id;
  await make("A row", books);
  cleanups.push(prefetchInside({ hosted, live, workspaceId }, books));
  await until(() => live.definition(books).getSnapshot().data.length > 0, "the collection");
  await new Promise((resolve) => setTimeout(resolve, 50));
  expect(asked).toEqual([]);
});
