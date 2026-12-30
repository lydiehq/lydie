import { afterEach, describe, expect, it } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { createRuntime, createSnapshotVersions } from "@lydie/runtime";
import { PowerSyncDatabase } from "@powersync/node";
import Database from "better-sqlite3";

import { migrate, MIGRATIONS, SCHEMA_VERSION, StoreVersionError } from "./migrations.ts";
import type { Migration } from "./migrations.ts";
import { openNodeStore, readSchemaVersion } from "./node.ts";
import { createSchema } from "./schema.ts";
import type { Store } from "./store.ts";
import { rejection } from "./test-utils.ts";

const dirs: string[] = [];
const stores: Store[] = [];

afterEach(async () => {
  for (const store of stores.splice(0)) await store.close();
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

function tempPath(): string {
  const dir = mkdtempSync(join(tmpdir(), "lydie-migrate-"));
  dirs.push(dir);
  return join(dir, "workspace.sqlite");
}

async function open(path: string): Promise<Store> {
  const store = await openNodeStore({ path });
  stores.push(store);
  return store;
}

describe("migrations", () => {
  it("are numbered 1..n", () => {
    expect(MIGRATIONS.map((m) => m.version)).toEqual(
      Array.from({ length: SCHEMA_VERSION }, (_, i) => i + 1),
    );
  });

  it("upgrade a database as the first release (version 10) left it", async () => {
    const path = tempPath();
    const first = await open(path);
    const runtime = createRuntime({ ...first.ports, actor: { type: "user", id: "u1" } });
    const alpha = await runtime.ops.doc.create({
      workspaceId: "ws1",
      title: "Alpha",
      markdown: "See [[Beta]] and [Beta](Beta.md)",
    });
    const beta = await runtime.ops.doc.create({
      workspaceId: "ws1",
      parentId: alpha.id,
      title: "Beta",
      properties: { status: "done" },
    });
    // What versions 11 to 13 added that a version 10 database lacks.
    await first.db.execute("DROP TABLE document_versions");
    await first.db.execute("UPDATE lydie_meta SET value = '10' WHERE key = 'schema_version'");
    await stores.pop()!.close();
    expect(readSchemaVersion(path)).toBe(10);

    const store = await open(path);
    expect(readSchemaVersion(path)).toBe(SCHEMA_VERSION);
    const tree = await store.listTree("ws1");
    expect(tree.map((e) => [e.title, e.depth])).toEqual([
      ["Alpha", 0],
      ["Beta", 1],
    ]);
    expect(tree[1]?.properties).toEqual({ status: "done" });
    expect((await store.backlinks(beta.id)).map((b) => [b.kind, b.syntax])).toEqual([
      ["link", "wikilink"],
      ["link", "markdown"],
    ]);
    expect((await store.search("ws1", "beta")).length).toBeGreaterThan(0);
    // Version 12: snapshots of bodies, for a workspace without a folder.
    const snapshots = createSnapshotVersions(store.versions);
    await snapshots.record({
      documentId: alpha.id,
      workspaceId: "ws1",
      before: null,
      after: "now",
      actor: "u1",
      at: "2026-11-30T10:00:00.000Z",
    });
    expect((await snapshots.list(alpha.id, 10)).map((v) => v.kind)).toEqual(["auto"]);
  });

  it("make the links of relations what the rows say (version 14)", async () => {
    const path = tempPath();
    const store = await open(path);
    const { ops } = createRuntime({ ...store.ports, actor: { type: "user", id: "u1" } });
    const [people, tasks] = [
      await ops.database.create({ workspaceId: "ws1", title: "People" }),
      await ops.database.create({ workspaceId: "ws1", title: "Tasks" }),
    ];
    const owner = await ops.database.addProperty({
      databaseId: tasks.database.id,
      name: "Owner",
      type: "relation",
      key: 'the "owner"',
      config: { relation: { databaseId: people.database.id } },
    });
    const ada = await ops.database.createRow({ databaseId: people.database.id, title: "Ada" });
    const rows = [];
    for (const title of ["Renamed", "Nowhere", "Lost", "Right"])
      rows.push(
        await ops.database.createRow({
          databaseId: tasks.database.id,
          title,
          values: { [owner.id]: [ada.id] },
        }),
      );
    const out = await ops.doc.create({
      workspaceId: "ws1",
      title: "Moved out",
      properties: { 'the "owner"': [ada.id] },
      markdown: "[[Ada]]",
    });
    const links = () =>
      store.db.getAll<{ id: string }>(
        `SELECT source_id, source_property, target_id, target_ref, target_key, kind, syntax, workspace_id
         FROM links ORDER BY source_id, source_property`,
      );
    const right = await links();
    const [renamed, nowhere, lost] = rows.map((row) => row.id);
    // As the versions before it left them.
    await store.db.execute("UPDATE links SET source_property = 'old' WHERE source_id = ?", [
      renamed,
    ]);
    await store.db.execute("UPDATE links SET target_id = NULL WHERE source_id = ?", [nowhere]);
    await store.db.execute("DELETE FROM links WHERE source_id = ?", [lost]);
    await store.db.execute(
      `INSERT INTO links (id, workspace_id, source_id, target_id, target_ref, target_key, kind, syntax, source_property)
       SELECT 'stale', workspace_id, ?, target_id, target_ref, target_key, kind, syntax, source_property
       FROM links WHERE source_id = ?`,
      [out.id, rows[3]!.id],
    );
    expect(await links()).not.toEqual(right);

    await store.db.execute("UPDATE lydie_meta SET value = '13' WHERE key = 'schema_version'");
    expect(await migrate(store.db)).toEqual({ from: 13, to: SCHEMA_VERSION });
    expect(await links()).toEqual(right);
    const ids = await store.db.getAll("SELECT id FROM links ORDER BY id");
    await store.db.execute("UPDATE lydie_meta SET value = '13' WHERE key = 'schema_version'");
    await migrate(store.db);
    expect(await store.db.getAll("SELECT id FROM links ORDER BY id")).toEqual(ids);
  });

  it("give rows with one unique id their own (version 14), but not where files say them", async () => {
    for (const folder of [false, true]) {
      const path = tempPath();
      const store = await open(path);
      const { ops } = createRuntime({ ...store.ports, actor: { type: "user", id: "u1" } });
      const { database } = await ops.database.create({ workspaceId: "ws1", title: "Tasks" });
      const add = (name: string, key: string) =>
        ops.database.addProperty({ databaseId: database.id, name, type: "uniqueId", key });
      const odd = await add("Number", 'the "no"');
      const plain = await add("Other", "other");
      const rows = [];
      for (const title of ["A", "B", "C"])
        rows.push(await ops.database.createRow({ databaseId: database.id, title }));
      // As the versions before it numbered them; the other key's duplicates are not its doing.
      await ops.database.setValues({
        databaseId: database.id,
        rowIds: rows.map((row) => row.id),
        set: { [odd.id]: 1, [plain.id]: 1 },
      });
      if (folder)
        await store.db.execute(
          "INSERT INTO file_index (id, workspace_id, path) VALUES (?, 'ws1', 'Tasks/A.md')",
          [rows[0]!.id],
        );
      for (const _ of [1, 2]) {
        await store.db.execute("UPDATE lydie_meta SET value = '13' WHERE key = 'schema_version'");
        await migrate(store.db);
        const values = await Promise.all(
          rows.map(async (row) => (await ops.doc.get({ id: row.id })).document.properties),
        );
        const numbers = folder ? [1, 1, 1] : [1, 2, 3];
        expect(values).toEqual(numbers.map((n) => ({ 'the "no"': n, other: 1 })));
      }
      // Stored as whole numbers, so that the next row counts on from them.
      if (!folder) {
        const next = await ops.database.createRow({ databaseId: database.id, title: "D" });
        expect(next.properties['the "no"']).toBe(4);
      }
    }
  });

  it("are a no-op on an up-to-date database", async () => {
    const path = tempPath();
    const store = await open(path);
    expect(await migrate(store.db)).toEqual({ from: SCHEMA_VERSION, to: SCHEMA_VERSION });
  });

  it("let an up-to-date database open without writing to it (a full disk still opens)", async () => {
    const path = tempPath();
    await open(path);
    await stores.pop()!.close();
    // data_version changes for this connection whenever another one commits a change.
    const observer = new Database(path);
    const version = () => observer.prepare("PRAGMA data_version").get();
    const before = version();
    await open(path);
    expect(version()).toEqual(before);
    observer.close();
  });

  it("are idempotent: running each one twice is harmless", async () => {
    const path = tempPath();
    const store = await open(path);
    const runtime = createRuntime({ ...store.ports, actor: { type: "user", id: "u1" } });
    const alpha = await runtime.ops.doc.create({ workspaceId: "ws1", title: "Alpha" });
    await runtime.ops.doc.create({
      workspaceId: "ws1",
      title: "Beta",
      markdown: "[[Alpha]] ![[Alpha]]",
    });
    const ctx = {
      mode: "local" as const,
      internal: (t: string) => store.db.schema.tables.find((x) => x.name === t)!.internalName,
    };
    await store.db.writeTransaction(async (tx) => {
      for (const m of MIGRATIONS) await m.up(tx, ctx);
    });
    expect((await store.backlinks(alpha.id)).length).toBe(2);
  });

  it("roll back completely when one fails", async () => {
    const path = tempPath();
    const store = await open(path);
    const next = SCHEMA_VERSION + 1;
    const failing: Migration[] = [
      ...MIGRATIONS,
      {
        version: next,
        name: "creates a table, then fails",
        async up(tx) {
          await tx.execute("CREATE TABLE half_done (x)");
          throw new Error("boom");
        },
      },
    ];
    expect(String(await rejection(migrate(store.db, failing)))).toContain("boom");
    expect(
      await store.db.getOptional("SELECT 1 FROM sqlite_master WHERE name = 'half_done'"),
    ).toBeNull();
    expect(readSchemaVersion(path)).toBe(SCHEMA_VERSION);
  });

  it("refuse a database written by a newer version, before PowerSync touches it", async () => {
    const path = tempPath();
    const store = await open(path);
    await store.db.execute("CREATE TABLE future_device_table (x)");
    await store.db.execute("UPDATE lydie_meta SET value = '999' WHERE key = 'schema_version'");
    await stores.pop()!.close();

    const error = await rejection(openNodeStore({ path }));
    expect(error).toBeInstanceOf(StoreVersionError);
    expect(error).toMatchObject({ code: "newer_database", found: 999, supported: SCHEMA_VERSION });
    const raw = new Database(path, { readonly: true });
    expect(
      raw
        .prepare("SELECT count(*) AS n FROM sqlite_master WHERE name = 'future_device_table'")
        .get(),
    ).toEqual({ n: 1 });
    raw.close();

    // The in-transaction check catches it too (e.g. on the web, if the version marker was lost).
    const db = new PowerSyncDatabase({
      schema: createSchema("local"),
      database: { dbFilename: "workspace.sqlite", dbLocation: join(path, "..") },
    });
    try {
      await db.init();
      expect(await rejection(migrate(db))).toBeInstanceOf(StoreVersionError);
    } finally {
      await db.close();
    }
  });
});
