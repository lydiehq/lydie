import { afterEach, expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { uuid } from "@lydie/runtime";
import { queries } from "@lydie/store";
import { openNodeStore } from "@lydie/store/node";

import { assembleCore } from "./core-host";
import type { Core } from "./core-host";
import { createPhone } from "./hosted-test-utils";
import { openLocalWorkspace } from "./local-workspace";
import {
  duplicateRow,
  isFavorite,
  movePage,
  moveQuestion,
  moveToSection,
  newPageInside,
  pageActions,
  pageLink,
  restorePage,
  setFavorite,
  trashPage,
} from "./page-actions";
import type { PageSituation } from "./page-actions";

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

const NOWHERE = "http://127.0.0.1:9";

async function hostedCore(): Promise<Core> {
  const phone = createPhone(NOWHERE);
  cleanups.push(() => phone.dispose());
  await phone.kv.set(
    `lydie.session:${NOWHERE}`,
    JSON.stringify({ token: "token", user: { id: "u1", email: "maya@example.com", name: "Maya" } }),
  );
  const session = phone.launch();
  await session.load();
  const hosted = await phone.openWorkspace(session, uuid());
  return assembleCore(hosted, hosted);
}

const page = async (core: Core, title: string, parentId: string | null = null) =>
  (await core.runtime.ops.doc.create({ workspaceId: core.workspaceId, title, parentId })).id;
const inside = async (core: Core, parentId: string | null) =>
  (await core.store.query(queries.children(core.workspaceId, parentId))).map((c) => c.title);
const refusal = (run: Promise<unknown>) =>
  run.then(
    () => null,
    (error: Error) => error.message,
  );

const ids = (situation: Partial<PageSituation>) =>
  pageActions({
    kind: "page",
    hosted: false,
    level: undefined,
    favorite: false,
    link: false,
    ...situation,
  })
    .map((action) => action.id)
    .join(" ");

test("a menu offers what the page is, where it lives and this person's access allow", () => {
  expect(ids({})).toBe("open new-inside rename favorite move trash");
  expect(ids({ kind: "collection" })).toBe("open new-inside rename favorite move trash");
  expect(ids({ kind: "row" })).toBe("open new-inside rename duplicate favorite move trash");
  expect(ids({ kind: "record" })).toBe("open rename duplicate favorite trash");

  const hosted = { hosted: true, link: true };
  // A copy of a hosted page would lack its text; a record has none to lack.
  expect(ids({ ...hosted, kind: "row", level: "edit" })).toBe(
    "open new-inside rename favorite move copy-link trash",
  );
  expect(ids({ ...hosted, kind: "record", level: "full" })).toBe(
    "open rename duplicate favorite copy-link trash",
  );
  expect(ids({ ...hosted, level: "view" })).toBe("open favorite copy-link");
  expect(ids({ ...hosted, level: "comment" })).toBe("open favorite copy-link");
  // Not read yet: nothing the person may turn out not to be allowed.
  expect(ids({ ...hosted, level: undefined })).toBe("open favorite copy-link");
  // Made here a moment ago: the server has not given it a level.
  expect(ids({ ...hosted, level: null })).toContain("trash");
});

test("a page moves, but not into itself or what is in it", async () => {
  const core = await localCore();
  const trip = await page(core, "Trip");
  const day = await page(core, "Day", trip);
  const lunch = await page(core, "Lunch", day);
  const other = await page(core, "Other");
  expect(await refusal(movePage(core, trip, lunch))).toContain("own subtree");
  expect(await refusal(movePage(core, trip, trip))).toContain("own subtree");
  expect(await inside(core, day)).toEqual(["Lunch"]);

  await movePage(core, day, other);
  expect(await inside(core, trip)).toEqual([]);
  expect(await inside(core, other)).toEqual(["Day"]);
  expect(await inside(core, day)).toEqual(["Lunch"]);
  await movePage(core, lunch, null);
  expect((await inside(core, null)).at(-1)).toBe("Lunch");
});

test("undoing a trash brings the page back to its place with what was in it", async () => {
  const core = await localCore();
  const parent = await page(core, "Parent");
  await page(core, "First", parent);
  const middle = await page(core, "Middle", parent);
  await page(core, "Last", parent);
  const kept = await page(core, "Kept", middle);
  const gone = await page(core, "Gone before", middle);
  await page(core, "Deep", kept);
  await trashPage(core, gone);
  // What went together is told by the time it went.
  const before = Date.now();
  while (Date.now() === before) await new Promise((resolve) => setTimeout(resolve, 1));

  await trashPage(core, middle);
  expect(await inside(core, parent)).toEqual(["First", "Last"]);
  expect((await core.store.getDoc(kept))?.document.deletedAt).not.toBeNull();

  await restorePage(core, middle);
  expect(await inside(core, parent)).toEqual(["First", "Middle", "Last"]);
  expect(await inside(core, middle)).toEqual(["Kept"]);
  expect(await inside(core, kept)).toEqual(["Deep"]);
});

test("a page made inside a collection is one of its rows, with the next id", async () => {
  const core = await localCore();
  const { ops } = core.runtime;
  const { database } = await ops.database.create({ workspaceId: core.workspaceId, title: "Bugs" });
  await ops.database.addProperty({ databaseId: database.id, name: "ID", type: "uniqueId" });
  const { id: row } = await newPageInside(core, database.id);
  expect((await core.store.getDoc(row))?.document).toMatchObject({
    parentId: database.id,
    properties: { ID: 1 },
  });

  await ops.doc.updateBody({ id: row, markdown: "Steps\n" });
  await duplicateRow(core, row);
  const rows = await core.store.query(queries.children(core.workspaceId, database.id));
  expect(rows.map((r) => r.properties.ID)).toEqual([1, 2]);
  expect((await core.store.getDoc(rows[1]!.id))?.body?.markdown).toBe("Steps\n");
});

test("a hosted row from a template has its values, and says that its text is missing", async () => {
  for (const core of [await localCore(), await hostedCore()]) {
    const { ops } = core.runtime;
    const { database } = await ops.database.create({
      workspaceId: core.workspaceId,
      title: "Bugs",
    });
    const points = await ops.database.addProperty({
      databaseId: database.id,
      name: "Points",
      type: "number",
    });
    expect((await newPageInside(core, database.id)).withoutText).toBe(false);
    const template = await ops.database.createRow({
      databaseId: database.id,
      title: "Template",
      values: { [points.id]: 8 },
    });
    await ops.database.update({
      id: database.id,
      templateIds: [template.id],
      defaultTemplateId: template.id,
    });
    const { id, withoutText } = await newPageInside(core, database.id);
    expect(withoutText).toBe(core.hosted !== null);
    expect((await core.store.getDoc(id))?.document.properties.Points).toBe(8);
  }
});

test("a favorite is added and removed", async () => {
  const core = await localCore();
  const id = await page(core, "Trip");
  const starred = async () =>
    isFavorite(await core.store.query(queries.favorites(core.workspaceId)), id);
  await setFavorite(core, id, true);
  expect(await starred()).toBe(true);
  await setFavorite(core, id, false);
  expect(await starred()).toBe(false);
});

test("a hosted page moves only where the server would let it", async () => {
  const core = await hostedCore();
  const { db } = core.store;
  const trip = await page(core, "Trip");
  const team = await page(core, "Team page");
  const own = await page(core, "Own page");
  // As sync brings them: what each page's space is, and this person's level there.
  const access = async (id: string, teamspaceId: string | null, scope: string, level: string) => {
    await db.execute("UPDATE documents SET teamspace_id = ?, scope_id = ? WHERE id = ?", [
      teamspaceId,
      scope,
      id,
    ]);
    await db.execute("DELETE FROM access_scope_members WHERE scope_id = ?", [scope]);
    await db.execute(
      "INSERT INTO access_scope_members (id, workspace_id, scope_id, level) VALUES (?, ?, ?, ?)",
      [uuid(), core.workspaceId, scope, level],
    );
  };
  await access(trip, null, "s1", "edit");
  await access(own, null, "s2", "view");
  await access(team, "t1", "s3", "edit");
  const sent = async () =>
    (await core.store.oplog.list()).filter((entry) => entry.operation === "doc.move").length;

  expect(await refusal(movePage(core, trip, own))).toContain("not add to it");
  expect(await refusal(movePage(core, trip, team))).toContain("full access");
  expect(await sent()).toBe(0);
  await access(trip, null, "s1", "full");
  await movePage(core, trip, team);
  expect(await inside(core, team)).toEqual(["Trip"]);
  expect(await sent()).toBe(1);
});

test("a link is the page's address in the web app, or nothing without one", () => {
  const id = "0193a5e2-7c3b-7000-8000-000000000001";
  const trip = { id, title: "Road trip" };
  expect(pageLink("https://notes.example", { id: "w1", slug: "acme" }, trip)).toBe(
    "https://notes.example/w/acme/d/road-trip-0193a5e27c3b70008000000000000001",
  );
  expect(pageLink("https://notes.example", { id: "w1", slug: null }, trip)).toContain("/w/w1/d/");
  expect(pageLink(null, { id: "w1", slug: "acme" }, trip)).toBeNull();
});

test("a page goes between two others, and the notes keep that order", async () => {
  const core = await localCore();
  const parent = await page(core, "Parent");
  const [a, b] = [await page(core, "A", parent), await page(core, "B", parent)];
  const c = await page(core, "C");
  await movePage(core, c, parent, { beforeId: b });
  expect(await inside(core, parent)).toEqual(["A", "C", "B"]);
  await movePage(core, a, parent, { afterId: b });
  expect(await inside(core, parent)).toEqual(["C", "B", "A"]);
});

test("to another section: the server is asked, the tree shows it at once, a refusal takes it back", async () => {
  const core = await hostedCore();
  const { db } = core.store;
  const { workspaceId } = core;
  await db.execute(
    "INSERT INTO teamspaces (id, workspace_id, name, is_default) VALUES ('t1', ?, 'Design', 0)",
    [workspaceId],
  );
  await db.execute(
    "INSERT INTO teamspace_members (id, workspace_id, teamspace_id, user_id) VALUES ('m1', ?, 't1', 'u1')",
    [workspaceId],
  );
  const make = async (title: string, teamspaceId: string | null, level: string) => {
    const id = await page(core, title);
    await db.execute(
      "UPDATE documents SET teamspace_id = ?, private_owner_id = ?, scope_id = ? WHERE id = ?",
      [teamspaceId, teamspaceId ? null : "u1", id, id],
    );
    await db.execute(
      "INSERT INTO access_scope_members (id, workspace_id, scope_id, level) VALUES (?, ?, ?, ?)",
      [uuid(), workspaceId, id, level],
    );
    return id;
  };
  const one = await make("One", "t1", "full");
  const two = await make("Two", "t1", "full");
  const diary = await make("Diary", null, "full");
  const edits = await make("Edits", null, "edit");
  core.tree.signedInAs("u1");
  const line = () => {
    const { items } = core.tree.getSnapshot();
    return items
      .flatMap((i) =>
        i.kind === "section"
          ? [`# ${i.section.title}`]
          : i.kind === "page"
            ? [i.row.page.title]
            : [],
      )
      .join(" ")
      .replace(/.*(?=# Design)/, "");
  };
  const until = async (wanted: string) => {
    const deadline = Date.now() + 30_000;
    while (line() !== wanted && Date.now() < deadline) await new Promise((r) => setTimeout(r, 5));
    expect(line()).toBe(wanted);
  };
  const before = "# Design One Two # Private Diary Edits";
  await until(before);

  expect(await moveQuestion(core, "u1", diary, { teamspaceId: "t1" })).toMatchObject({
    message: "Everyone in Design will see this page",
  });
  expect(await moveQuestion(core, "u1", two, { parentId: diary })).toMatchObject({
    message: "Only you will see this page",
  });
  expect(await moveQuestion(core, "u1", two, { parentId: one })).toBeNull();

  const calls: [string, unknown][] = [];
  const api = {
    post: (async (path: string, body: unknown) => {
      calls.push([path, body]);
    }) as never,
  };
  await moveToSection(core, api, diary, "t1", { beforeId: two });
  const [[path, body]] = calls as [[string, { teamspaceId: string; sortKey: string }]];
  expect(path).toBe(`/v1/documents/${diary}/space`);
  const keys = await Promise.all(
    [one, two].map(async (id) => (await core.store.getDoc(id))!.document.sortKey),
  );
  expect(body.teamspaceId).toBe("t1");
  expect(keys[0]! < body.sortKey && body.sortKey < keys[1]!).toBe(true);
  await until("# Design One Diary Two # Private Edits");
  // Sync brings it: it stands where the server put it.
  await db.execute(
    "UPDATE documents SET teamspace_id = 't1', private_owner_id = NULL, sort_key = ? WHERE id = ?",
    [body.sortKey, diary],
  );
  await until("# Design One Diary Two # Private Edits");

  // One that is on its way stands after the page it was put after.
  const third = await make("Third", null, "full");
  await until("# Design One Diary Two # Private Edits Third");
  await moveToSection(core, api, third, "t1", { afterId: one });
  await until("# Design One Third Diary Two # Private Edits");
  await db.execute(
    "UPDATE documents SET teamspace_id = 't1', private_owner_id = NULL, sort_key = 'zzzz' WHERE id = ?",
    [third],
  );
  await until("# Design One Diary Two Third # Private Edits");

  const refuses = { post: (() => Promise.reject(new Error("Offline"))) as never };
  expect(await refusal(moveToSection(core, refuses, one, null))).toBe("Offline");
  await until("# Design One Diary Two Third # Private Edits");
  expect(await refusal(moveToSection(core, api, edits, "t1"))).toContain("full access");
  expect(calls).toHaveLength(2);
});
