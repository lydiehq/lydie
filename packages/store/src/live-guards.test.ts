// Guards (StoreQuery.guard): a write to one document re-runs only the live queries whose
// documents changed; the guards of the others are read together, in one statement.
import { afterEach, expect, spyOn, test } from "bun:test";

import { createRuntime } from "@lydie/runtime";

import { queries } from "./queries.ts";
import type { Store } from "./store.ts";
import { closeTestStores, nextLive, openTestStore, waitFor } from "./test-utils.ts";

afterEach(closeTestStores);

const WS = "ws";

// Records the statements live queries run, with their parameters, and the guard reads.
function track(store: Store) {
  const ran: string[] = [];
  let guardReads = 0;
  let running = 0;
  const getAll = store.db.getAll.bind(store.db);
  const get = store.db.get.bind(store.db);
  spyOn(store.db, "getAll").mockImplementation((async (sql: string, params?: unknown[]) => {
    ran.push(JSON.stringify([sql, params]));
    running++;
    return getAll(sql, params).finally(() => running--);
  }) as typeof store.db.getAll);
  spyOn(store.db, "get").mockImplementation((async (sql: string, params?: unknown[]) => {
    if (sql.includes(" AS g0")) guardReads++;
    running++;
    return get(sql, params).finally(() => running--);
  }) as typeof store.db.get);
  return {
    // What ran since the last call, once every read has finished (a guard read starts its re-run
    // before the next task).
    async take() {
      do await new Promise((resolve) => setTimeout(resolve, 0));
      while (running > 0);
      const taken = { ran: ran.splice(0), guardReads };
      guardReads = 0;
      return taken;
    },
  };
}

test("a body save re-runs only the live queries of the documents it changed", async () => {
  const { store } = await openTestStore();
  let now = Date.parse("2026-01-01T10:00:00Z");
  const runtime = createRuntime({
    ...store.ports,
    actor: { type: "user", id: "u1" },
    clock: { now: () => new Date(now) },
  });
  const folder = await runtime.ops.doc.create({ workspaceId: WS, title: "Folder" });
  const target = await runtime.ops.doc.create({ workspaceId: WS, title: "Target" });
  const note = await runtime.ops.doc.create({
    workspaceId: WS,
    parentId: folder.id,
    title: "Note",
    markdown: "See [[Target]]",
  });
  const other = await runtime.ops.doc.create({ workspaceId: WS, title: "Other", markdown: "a" });

  const open = {
    other: queries.getDoc(other.id),
    note: queries.getDoc(note.id),
    target: queries.getDoc(target.id, { includeBody: false }),
    children: queries.children(WS, folder.id),
    tree: queries.listTree(WS, { expanded: [folder.id] }),
    outgoingLinks: queries.outgoingLinks(note.id),
    backlinks: queries.backlinks(target.id),
    access: queries.myAccess(note.id),
  };
  const otherLive = store.live(open.other);
  const noteLive = store.live(open.note);
  const { other: _other, note: _note, ...rest } = open;
  const lives = [otherLive, noteLive, ...Object.values(rest).map((q) => store.live(q as never))];
  for (const live of lives) await nextLive(live, () => true);
  const reads = track(store);
  // Saves a body and returns the open queries that ran for it. Every query a commit touches starts
  // in the same task, so once the saved document shows its new body the others have started too.
  const save = async (id: string, live: typeof otherLive, markdown: string) => {
    await runtime.ops.doc.updateBody({ id, markdown });
    await nextLive(live, (rows) => rows[0]?.body?.markdown === markdown);
    const { ran, guardReads } = await reads.take();
    const names = Object.entries(open).flatMap(([name, q]) =>
      ran.filter((x) => x === JSON.stringify([q.sql, q.parameters])).map(() => name),
    );
    return { names, guardReads };
  };

  // The first guarded change after a full run runs each query once more (no mark yet). A save a
  // minute after the last one also marks the document edited, which changes `documents`.
  now += 60_000;
  expect((await save(other.id, otherLive, "b")).names).toEqual(Object.keys(open));

  // Within the minute only the body changes.
  now += 1000;
  expect(await save(other.id, otherLive, "c")).toEqual({ names: ["other"], guardReads: 1 });

  // The next edited mark reaches every query that reads `documents`; only the tree lists Other.
  now += 60_000;
  expect(await save(other.id, otherLive, "d")).toEqual({ names: ["other", "tree"], guardReads: 1 });

  // The note's own save reaches its open query, and not Other's.
  const { names } = await save(note.id, noteLive, "See [[Target]] again");
  expect(names).toContain("note");
  expect(names).not.toContain("other");
  for (const live of lives) await live.close();
});

test("guarded queries still see every change to their documents", async () => {
  const { store, runtime } = await openTestStore();
  const folder = await runtime.ops.doc.create({ workspaceId: WS, title: "Folder" });
  const child = await runtime.ops.doc.create({
    workspaceId: WS,
    parentId: folder.id,
    title: "Child",
  });
  const target = await runtime.ops.doc.create({ workspaceId: WS, title: "Target" });
  const source = await runtime.ops.doc.create({
    workspaceId: WS,
    title: "Source",
    markdown: "[[Target]]",
  });
  const top = store.live(queries.children(WS, null));
  const inFolder = store.live(queries.children(WS, folder.id));
  const links = store.live(queries.outgoingLinks(source.id));
  const doc = store.live(queries.getDoc(child.id, { includeBody: false }));
  await nextLive(top, (rows) => rows.length === 3);
  await nextLive(links, (rows) => rows[0]?.target?.title === "Target");

  // A grandchild changes the folder's count (its children's counter).
  await runtime.ops.doc.create({ workspaceId: WS, parentId: child.id, title: "Grandchild" });
  await nextLive(inFolder, (rows) => rows[0]?.childCount === 1);
  await runtime.ops.doc.create({ workspaceId: WS, parentId: folder.id, title: "Second" });
  await nextLive(top, (rows) => rows.find((r) => r.id === folder.id)?.childCount === 2);
  // Twice in a row: the second change is guarded, with the mark of the first.
  await runtime.ops.doc.rename({ id: child.id, title: "Renamed" });
  await nextLive(doc, (rows) => rows[0]?.document.title === "Renamed");
  await runtime.ops.doc.rename({ id: child.id, title: "Again" });
  await nextLive(doc, (rows) => rows[0]?.document.title === "Again");
  await nextLive(inFolder, (rows) => rows.some((r) => r.title === "Again"));
  // A target trashed and restored (its link keeps the target id).
  await runtime.ops.doc.delete({ id: target.id });
  await nextLive(links, (rows) => rows[0]?.target === null);
  await runtime.ops.doc.restore({ id: target.id });
  await nextLive(links, (rows) => rows[0]?.target?.title === "Target");
  await runtime.ops.doc.rename({ id: target.id, title: "Moved on" });
  await nextLive(links, (rows) => rows[0]?.target?.title === "Moved on");
  for (const live of [top, inFolder, links, doc]) await live.close();
});

// Moving X under Y takes X's own counter (two children made) out of the sum and puts one more on
// the parent and one on Y in: a guard that adds them all up does not move.
test("a page moved into its sibling leaves the level it was on", async () => {
  const { store, runtime } = await openTestStore();
  const page = (title: string, parentId: string | null) =>
    runtime.ops.doc.create({ workspaceId: WS, title, parentId });
  const parent = await page("Parent", null);
  const x = await page("X", parent.id);
  const y = await page("Y", parent.id);
  await page("One", x.id);
  await page("Two", x.id);
  const levels = [
    store.live(queries.children(WS, parent.id)),
    store.live(queries.firstChildren(WS, parent.id, { limit: 10 })),
  ];
  for (const level of levels) await nextLive(level, (rows) => rows.length === 2);
  // They compare with the counters of the write before.
  const reads = track(store);
  await page("Elsewhere", null);
  while ((await reads.take()).guardReads === 0);
  await runtime.ops.doc.move({ id: x.id, parentId: y.id });
  for (const level of levels) {
    const rows = await waitFor(
      () => level.state.data,
      (data) => data.length === 1,
    );
    expect(rows.map((row) => [row.title, row.childCount])).toEqual([["Y", 1]]);
    await level.close();
  }
});
