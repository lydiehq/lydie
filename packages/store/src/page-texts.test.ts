import { afterEach, expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { openNodeStore } from "./node.ts";
import { createPageTexts } from "./page-texts.ts";

const cleanups: (() => unknown)[] = [];
afterEach(async () => {
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup();
});

test("page texts: only live pages of the workspace, the last text of each, and no more than fit", async () => {
  const dir = mkdtempSync(join(tmpdir(), "lydie-texts-"));
  cleanups.push(() => rmSync(dir, { recursive: true, force: true }));
  const store = await openNodeStore({ path: join(dir, "a.sqlite"), mode: "synced" });
  cleanups.push(() => store.close());
  const page = (id: string, workspace: string, deletedAt: string | null = null) =>
    store.db.execute(
      "INSERT INTO documents (id, workspace_id, title, sort_key, deleted_at) VALUES (?, ?, ?, 'a', ?)",
      [id, workspace, id, deletedAt],
    );
  await page("a", "w1");
  await page("b", "w1");
  await page("elsewhere", "w2");
  await page("trashed", "w1", "2026-01-01T00:00:00.000Z");
  const texts = createPageTexts(store.db, { maxPages: 5 });
  // No page has this id any more: access to it ended.
  for (const id of ["a", "b", "elsewhere", "trashed", "gone"]) await texts.put(id, "about Café");
  const ids = async (query: string) => (await texts.search("w1", query)).map((hit) => hit.id);
  expect(await ids("cafe")).toEqual(["a", "b"]);
  expect(await ids("abo caf")).toEqual(["a", "b"]);
  expect(await ids("  ")).toEqual([]);

  await texts.put("a", "tea instead");
  expect(await ids("cafe")).toEqual(["b"]);
  expect(await ids("tea")).toEqual(["a"]);
  await page("c", "w1");
  await texts.put("c", "about Café");
  // "b" was the one stored longest ago.
  expect((await texts.indexed()).toSorted()).toEqual(["a", "c", "elsewhere", "gone", "trashed"]);
  await texts.remove("a");
  expect(await ids("tea")).toEqual([]);
});
