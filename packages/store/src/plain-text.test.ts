// A search index made before it had words (derived version 7), opened by this version.
import { afterEach, describe, expect, test } from "bun:test";

import { createRuntime } from "@lydie/runtime";

import { openNodeStore } from "./node.ts";
import type { Store } from "./store.ts";
import { closeTestStores, openTestStore } from "./test-utils.ts";

const WS = "ws1";
const reopened: Store[] = [];
afterEach(async () => {
  for (const store of reopened.splice(0)) await store.close();
  await closeTestStores();
});

const runtimeOf = (store: Store) =>
  createRuntime({ ...store.ports, actor: { type: "user", id: "u1" } });
const plain = (markdown: string) => markdown.replace(/[#*[\]]+ ?/g, "").trim();

const find = async (store: Store, query: string) =>
  (await store.search(WS, query)).map(({ title, snippet }) => [title, snippet]);
const marked = async (store: Store) =>
  Number(
    (await store.db.get<{ n: number }>("SELECT count(*) AS n FROM search_map WHERE plain = 0")).n,
  );

// The index as version 7 left it.
async function asVersion7({ db }: Store) {
  const triggers = await db.getAll<{ name: string }>(
    "SELECT name FROM sqlite_master WHERE type = 'trigger' AND name LIKE 'lydie\\_search\\_%' ESCAPE '\\'",
  );
  for (const { name } of triggers) await db.execute(`DROP TRIGGER ${name}`);
  await db.execute("DROP INDEX search_map_marked");
  await db.execute("ALTER TABLE search_map DROP COLUMN plain");
  await db.execute("DROP TABLE search_words");
  await db.execute(
    `UPDATE search_fts SET body = coalesce((SELECT markdown FROM document_bodies b
       JOIN search_map m ON m.doc_id = b.id WHERE m.rowid = search_fts.rowid), '')`,
  );
  await db.execute("UPDATE lydie_meta SET value = '7' WHERE key = 'derived_version'");
}

async function old(pages: number, textLength = 0) {
  const { store, path } = await openTestStore();
  const { ops } = runtimeOf(store);
  const ids: string[] = [];
  for (let n = 0; n < pages; n++) {
    const markdown = `## Part ${n}\n\nAbout **tiles** ${"word ".repeat(textLength / 5)}\n`;
    ids.push((await ops.doc.create({ workspaceId: WS, title: `Page ${n}`, markdown })).id);
  }
  await asVersion7(store);
  await store.close();
  const reopen = async () => {
    const opened = await openNodeStore({ path, maintenanceDelayMs: 0 });
    reopened.push(opened);
    return opened;
  };
  return { store: await reopen(), reopen, ids };
}

describe("an index of Markdown", () => {
  test("opens as it is, finds everything, and has its words afterwards", async () => {
    const { store } = await old(3);
    expect(await marked(store)).toBe(3);
    expect(await find(store, "part 1")).toEqual([
      ["Page 1", "## <mark>Part</mark> <mark>1</mark>\n\nAbout **tiles** \n"],
    ]);
    expect(await store.indexPlainText(plain)).toBe(3);
    expect(await marked(store)).toBe(0);
    expect(await find(store, "part 1")).toEqual([
      ["Page 1", "<mark>Part</mark> <mark>1</mark>\n\nAbout tiles"],
    ]);
    expect(await find(store, "tiles")).toHaveLength(3);
  });

  test("a page saved or renamed before its turn keeps what it was given", async () => {
    const { store, ids } = await old(3);
    const { ops } = runtimeOf(store);
    await ops.doc.updateBody({ id: ids[0]!, markdown: "**New** words\n" });
    await ops.doc.rename({ id: ids[1]!, title: "Renamed" });
    expect(await marked(store)).toBe(2);
    let isFirst = true;
    await store.indexPlainText((markdown) => {
      // Another save, after this batch was read.
      if (isFirst) void ops.doc.updateBody({ id: ids[2]!, markdown: "Saved *meanwhile*\n" });
      isFirst = false;
      return plain(markdown);
    });
    expect(await find(store, "words")).toEqual([["Page 0", "New <mark>words</mark>"]]);
    expect(await find(store, "renamed")).toEqual([["Renamed", "<mark>Renamed</mark>"]]);
    expect(await find(store, "meanwhile")).toEqual([["Page 2", "Saved <mark>meanwhile</mark>"]]);
    expect((await find(store, "tiles")).map(([title]) => title)).toEqual(["Renamed"]);
  });

  test("closed in the middle it goes on at the next open", async () => {
    // One page a batch.
    const { store, reopen } = await old(5, 20_000);
    let read = 0;
    const working = store.indexPlainText((markdown) => {
      if (++read === 2) void store.close();
      return plain(markdown);
    });
    expect(await working).toBe(2);
    const next = await reopen();
    expect(await marked(next)).toBe(3);
    expect(await next.indexPlainText(plain)).toBe(3);
    expect(await find(next, "part 0")).toHaveLength(1);
  });
});
