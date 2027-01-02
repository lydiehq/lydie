// A live query re-runs only for the tables it declares: one left out goes stale without an error.
import { afterEach, expect, test } from "bun:test";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";

import * as inbox from "./inbox.ts";
import { queries } from "./queries.ts";
import type { StoreQuery } from "./queries.ts";
import { closeTestStores, openTestStore } from "./test-utils.ts";

afterEach(closeTestStores);

// One entry per SQL variant.
const CASES: Record<
  keyof typeof queries | keyof typeof inbox,
  Pick<StoreQuery<never>, "sql" | "parameters" | "tables">[]
> = {
  listTree: [
    queries.listTree("ws"),
    queries.listTree("ws", { expanded: ["d"], teamspaceId: "t", privateOwnerId: "u" }),
  ],
  children: [
    queries.children("ws", null),
    queries.children("ws", "d", { teamspaceId: null, privateOwnerId: "u" }),
  ],
  firstChildren: [
    queries.firstChildren("ws", null, { limit: 5 }),
    queries.firstChildren("ws", "d", { limit: 5, space: { teamspaceId: "t" } }),
    queries.firstChildren("ws", null, { limit: 5, space: { privateOf: "u" } }),
    queries.firstChildren("ws", null, { limit: 5, space: { sharedWith: "u" } }),
  ],
  documentsById: [queries.documentsById(["d"])],
  paths: [queries.paths(["d"])],
  getDoc: [queries.getDoc("d"), queries.getDoc("d", { includeBody: false })],
  ancestors: [queries.ancestors("d")],
  recent: [queries.recent("ws")],
  pagesWithValue: [queries.pagesWithValue("ws", "tags", "x")],
  backlinks: [queries.backlinks("d"), queries.backlinks("d", { limit: 50, offset: 50 })],
  blockBacklinks: [queries.blockBacklinks("d", "b")],
  outgoingLinks: [queries.outgoingLinks("d")],
  unresolvedLinks: [queries.unresolvedLinks("ws")],
  unlinkedMentions: [
    queries.unlinkedMentions("ws", "d", ["Some page"]),
    queries.unlinkedMentions("ws", "d", []),
  ],
  search: [
    queries.search("ws", "zebra"),
    queries.search("ws", "LYD-12"),
    queries.search("ws", "ab"),
    queries.search("ws", ""),
  ],
  attachments: [queries.attachments("ws")],
  threads: [queries.threads("d")],
  favorites: [queries.favorites("ws")],
  databases: [queries.databases("ws")],
  database: [queries.database("d")],
  databaseProperties: [queries.databaseProperties("d")],
  databaseViews: [queries.databaseViews("d")],
  pageCopies: [queries.pageCopies("ws")],
  pendingOperations: [queries.pendingOperations()],
  bodies: [queries.bodies("ws")],
  workspace: [queries.workspace("ws")],
  workspaceMembers: [queries.workspaceMembers("ws")],
  teamspaces: [queries.teamspaces("ws")],
  teamspaceMembers: [queries.teamspaceMembers("t")],
  teamspaceMemberships: [queries.teamspaceMemberships("ws", "u")],
  grants: [queries.grants("d")],
  myAccess: [queries.myAccess("d")],
  accessOf: [queries.accessOf(["d"])],
  publicPages: [queries.publicPages("ws")],
  publicAccess: [queries.publicAccess("d")],
  databaseTemplates: [queries.databaseTemplates("d")],
  saidTo: [inbox.saidTo("ws", "u", { limit: 5 })],
  assignedTo: [inbox.assignedTo("ws", "u")],
};

// Tables written by triggers, by the tables whose changes reach them. EXPLAIN does not show
// `search_fts` (a virtual table), but no query reads it without `search_map`.
const SOURCES: Record<string, string[]> = {
  doc_props: ["documents"],
  doc_keys: ["documents"],
  search_map: ["documents", "document_bodies"],
};

test.each(["local", "synced"] as const)(
  "every query declares the tables it reads (%s)",
  async (mode) => {
    const { store } = await openTestStore(mode);
    const undeclared: string[] = [];
    const unread: string[] = [];
    for (const [name, variants] of Object.entries(CASES)) {
      const read = new Set<string>();
      for (const [i, q] of variants.entries()) {
        const tables = await store.db.resolveTables(q.sql, [...q.parameters]);
        for (const table of tables.flatMap((t) => SOURCES[t] ?? [t])) {
          read.add(table);
          if (!q.tables.includes(table)) undeclared.push(`${name}[${i}]: ${table}`);
        }
      }
      // Nothing resolved would make the check pass for any declaration.
      expect(read.size, name).toBeGreaterThan(0);
      for (const table of new Set(variants.flatMap((q) => q.tables)))
        if (!read.has(table)) unread.push(`${name}: ${table}`);
    }
    expect(undeclared).toEqual([]);
    expect(unread).toEqual([]);
  },
);

test("every function here that makes a query is checked above", () => {
  const made = readdirSync(import.meta.dir)
    .filter((file) => file.endsWith(".ts") && !file.endsWith(".test.ts"))
    .flatMap((file) => [
      ...readFileSync(join(import.meta.dir, file), "utf8").matchAll(
        /^export function (\w+)(?:<[^>]*>)?\((?:(?!^}).)*?\): StoreQuery</gms,
      ),
    ])
    .map((match) => match[1]!);
  expect(made.toSorted()).toEqual(Object.keys(CASES).toSorted());
});
