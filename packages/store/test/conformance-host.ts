// The SQLite store as a host of @lydie/runtime's conformance suite.
import type { Host, OpenHost, Row, State, Table } from "@lydie/runtime/conformance";
import type { CommonPowerSyncDatabase } from "@powersync/common";

import {
  toActivity,
  toAppliedOperation,
  toAttachment,
  toBlock,
  toDatabase,
  toDocument,
  toFavorite,
  toHistoryRow,
  toLinkRow,
  toProperty,
  toThreadRow,
  toView,
} from "../src/rows.ts";
import { PLAIN_TABLES } from "../src/schema.ts";
import type { StoreMode } from "../src/schema.ts";
import type { Store } from "../src/store.ts";

type Mapped = (row: Row) => object;

const toWorkspaceRow: Mapped = ({ id, name, slug, image, created_at, updated_at }) => ({
  id,
  name,
  slug,
  image,
  createdAt: created_at,
  updatedAt: updated_at,
});

const toBody: Mapped = ({ id, workspace_id, markdown, version, updated_at }) => ({
  id,
  workspaceId: workspace_id,
  markdown,
  version,
  updatedAt: updated_at,
});

const toVersion: Mapped = ({ meta, markdown }) => ({
  ...(JSON.parse(meta as string) as object),
  markdown,
});

const TABLES: [name: Table, table: string, map: Mapped][] = [
  ["workspaces", "workspaces", toWorkspaceRow],
  ["bodies", "document_bodies", toBody],
  ["versions", "document_versions", toVersion],
  ["documents", "documents", toDocument],
  ["links", "links", toLinkRow],
  ["blocks", "blocks", toBlock],
  ["attachments", "attachments", toAttachment],
  ["threads", "threads", toThreadRow],
  ["favorites", "favorites", toFavorite],
  ["databases", "databases", toDatabase],
  ["properties", "database_properties", toProperty],
  ["views", "database_views", toView],
  ["history", "op_history", toHistoryRow],
  ["activity", "activity", toActivity],
  ["uploads", "operation_log", toAppliedOperation],
];

// All tables in one statement: a round trip a table is most of what a step costs.
async function everythingSql(db: CommonPowerSyncDatabase): Promise<string> {
  const selects: string[] = [];
  for (const [, table] of TABLES) {
    const columns = await db.getAll<{ name: string }>("SELECT name FROM pragma_table_info(?)", [
      table,
    ]);
    const pairs = columns.map(({ name }) => `'${name}', "${name}"`).join(", ");
    selects.push(`(SELECT json_group_array(json_object(${pairs})) FROM ${table}) AS "${table}"`);
  }
  return `SELECT ${selects.join(", ")}`;
}

export async function sqliteHost(store: Store): Promise<Host> {
  const { db } = store;
  const everything = await everythingSql(db);
  return {
    ...store.ports,
    versions: store.versions,
    async dump() {
      const row = await db.get<Record<string, string>>(everything);
      const state: State = {};
      for (const [name, table, map] of TABLES)
        state[name] = (JSON.parse(row[table]!) as Row[]).map(map) as Row[];
      return state;
    },
    async addWorkspace(row) {
      await db.execute(
        "INSERT INTO workspaces (id, name, slug, image, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?)",
        [row.id, row.name, row.slug ?? null, row.image ?? null, row.createdAt, row.updatedAt],
      );
    },
  };
}

// The store as it was when it was made, so that one serves many recordings.
export async function clear(db: CommonPowerSyncDatabase): Promise<void> {
  await db.writeTransaction(async (tx) => {
    for (const { name } of db.schema.tables) await tx.execute(`DELETE FROM ${name}`);
    for (const table of PLAIN_TABLES) await tx.execute(`DELETE FROM ${table}`);
  });
}

// Hosts for case after case on one store of each mode.
export async function reusedStores(open: (mode: StoreMode) => Promise<Store>): Promise<OpenHost> {
  const make = async (mode: StoreMode) => {
    const store = await open(mode);
    return { store, host: await sqliteHost(store) };
  };
  const held = { local: await make("local"), hosted: await make("synced") };
  return async (mode) => {
    const { store, host } = held[mode];
    await clear(store.db);
    return host;
  };
}

// What the store keeps beside the rows (uploads to make, title keys, the search index) for the
// documents and attachments it holds; the differences, in words.
export async function strayDerived(db: CommonPowerSyncDatabase): Promise<string[]> {
  const differ = async (what: string, sql: string) => {
    const rows = await db.getAll<Row>(sql);
    return rows.length ? [`${what}: ${JSON.stringify(rows.slice(0, 3))}`] : [];
  };
  const against = (table: string, key: string, of: string) =>
    `SELECT ${key} AS id FROM ${table} EXCEPT SELECT id FROM ${of}`;
  const missing = (table: string, key: string, of: string) =>
    `SELECT id FROM ${of} EXCEPT SELECT ${key} FROM ${table}`;
  return [
    ...(await differ(
      "upload of no attachment",
      against("attachment_uploads", "id", "attachments"),
    )),
    ...(await differ(
      "attachment without upload",
      missing("attachment_uploads", "id", "attachments"),
    )),
    ...(await differ("title key of no document", against("doc_keys", "doc_id", "documents"))),
    ...(await differ("document without title key", missing("doc_keys", "doc_id", "documents"))),
    ...(await differ("values of no document", against("doc_props", "id", "documents"))),
    ...(await differ("document without values", missing("doc_props", "id", "documents"))),
    ...(await differ("search entry of no document", against("search_map", "doc_id", "documents"))),
    ...(await differ("document not in search", missing("search_map", "doc_id", "documents"))),
    ...(await differ(
      "values out of date",
      `SELECT d.id FROM documents d JOIN doc_props p ON p.id = d.id
       WHERE p.title IS NOT d.title OR p.parent_id IS NOT d.parent_id
          OR p.sort_key IS NOT d.sort_key OR p.deleted_at IS NOT d.deleted_at
          OR json(p.props) IS NOT json(d.properties)`,
    )),
  ];
}
