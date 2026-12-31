// Real stores for tests (Node driver, temp files), written to with the runtime.
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { ViewConfig } from "@lydie/contract";
import type {
  DatabaseConfig,
  DatabaseProperty,
  DatabaseView,
  ViewConfigInput,
} from "@lydie/contract";
import { createRuntime } from "@lydie/runtime";
import type { Runtime } from "@lydie/runtime";
import type { Store } from "@lydie/store";
import { openNodeStore } from "@lydie/store/node";

import type { AppliedOperation } from "../src/types.ts";
import { testUuid } from "./fake-core.ts";

const opened: Array<{ store: Store; dir: string }> = [];

export async function openTestStore(
  mode: "local" | "synced" = "synced",
  dir = mkdtempSync(join(tmpdir(), "lydie-sync-")),
): Promise<{ store: Store; dir: string; path: string }> {
  const path = join(dir, "db.sqlite");
  // Maintenance prunes the journal by wall-clock age, which tests' fixed ids are past (LYD-554).
  const store = await openNodeStore({ path, mode, maintenanceDelayMs: 2 ** 31 - 1 });
  opened.push({ store, dir });
  return { store, dir, path };
}

export async function closeTestStores(options: { keepDirs?: boolean } = {}) {
  for (const { store, dir } of opened.splice(0)) {
    await store.close().catch(() => {});
    if (!options.keepDirs) rmSync(dir, { recursive: true, force: true });
  }
}

type DocInput = {
  workspaceId: string;
  id?: string;
  parentId?: string | null;
  title: string;
  // Hosted: the space a top-level page goes into, as the UI passes it to doc.create.
  teamspaceId?: string | null;
};

// What the app writes with: the runtime over this store, as this person. Ids are of this moment, in order.
const runtimeOf = (store: Store, userId: string) =>
  createRuntime({ ...store.ports, actor: { type: "user", id: userId }, ids: { uuid: testUuid } });

export async function createDoc(
  store: Store,
  input: DocInput,
  userId = "user-1",
): Promise<{ id: string; entry: AppliedOperation }> {
  const { id } = await runtimeOf(store, userId).ops.doc.create(input);
  const entry = (await store.oplog.list()).findLast(
    (queued) => (queued.input as { id?: string }).id === id,
  );
  return { id, entry: entry! };
}

type DatabaseInput = {
  workspaceId: string;
  // The database's document (create it first).
  id: string;
  config?: Partial<DatabaseConfig>;
  deletedAt?: string | null;
  // In order; `deletedAt` puts one in the trash.
  properties: Array<
    Pick<DatabaseProperty, "id" | "name" | "type" | "key"> & {
      config?: DatabaseProperty["config"];
      deletedAt?: string | null;
    }
  >;
  views: Array<
    Pick<DatabaseView, "id" | "name" | "type"> & {
      config?: ViewConfigInput;
      deletedAt?: string | null;
    }
  >;
};

// Turns a document into a database with this schema and these views, written straight to the
// tables (what a local runtime leaves behind; not queued).
export async function insertDatabase(store: Store, input: DatabaseInput) {
  const at = new Date().toISOString();
  const base = {
    workspaceId: input.workspaceId,
    databaseId: input.id,
    createdAt: at,
    updatedAt: at,
  };
  const key = (i: number) => `a${String.fromCharCode(48 + i)}`;
  await store.ports.db.write(async (tx) => {
    const dbs = tx.databases!;
    await dbs.insert({
      id: input.id,
      workspaceId: input.workspaceId,
      config: {
        filter: null,
        templateIds: [],
        extra: {},
        ...input.config,
        source: input.config?.source ?? null,
      },
      createdAt: at,
      updatedAt: at,
      deletedAt: input.deletedAt ?? null,
    });
    for (const [i, p] of input.properties.entries()) {
      await dbs.insertProperty({
        ...base,
        ...p,
        config: p.config ?? {},
        sortKey: key(i),
        deletedAt: p.deletedAt ?? null,
      });
    }
    for (const [i, v] of input.views.entries()) {
      await dbs.insertView({
        ...base,
        ...v,
        config: ViewConfig.parse(v.config ?? {}),
        sortKey: key(i),
        deletedAt: v.deletedAt ?? null,
      });
    }
  });
}

export const renameDoc = (store: Store, id: string, title: string, userId = "user-1") =>
  runtimeOf(store, userId).ops.doc.rename({ id, title });

export async function crudCount(store: Store): Promise<number> {
  return (await store.db.getUploadQueueStats()).count;
}

export const moveDoc = (store: Store, id: string, parentId: string | null, userId = "user-1") =>
  runtimeOf(store, userId).ops.doc.move({ id, parentId });

export const trashDoc = (store: Store, id: string, userId = "user-1") =>
  runtimeOf(store, userId).ops.doc.delete({ id });

export const attachFile = (
  store: Store,
  input: Parameters<Runtime["ops"]["attachment"]["create"]>[0],
  userId = "user-1",
) => runtimeOf(store, userId).ops.attachment.create(input);
