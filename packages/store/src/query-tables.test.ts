// A live query re-runs only for the tables it declares: one left out goes stale without an error.
import { afterEach, expect, test } from "bun:test";

import { queries } from "./queries.ts";
import type { StoreQuery } from "./queries.ts";
import { closeTestStores, openTestStore } from "./test-utils.ts";

afterEach(closeTestStores);

// One entry per SQL variant.
const CASES: Record<
  keyof typeof queries,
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
  getDoc: [queries.getDoc("d"), queries.getDoc("d", { includeBody: false })],
  ancestors: [queries.ancestors("d")],
  recent: [queries.recent("ws")],
  pagesWithValue: [queries.pagesWithValue("ws", "tags", "x")],
  backlinks: [queries.backlinks("d")],
  blockBacklinks: [queries.blockBacklinks("d", "b")],
  outgoingLinks: [queries.outgoingLinks("d")],
  unresolvedLinks: [queries.unresolvedLinks("ws")],
  unlinkedMentions: [
    queries.unlinkedMentions("ws", "d", ["Some page"]),
    queries.unlinkedMentions("ws", "d", []),
  ],
  search: [queries.search("ws", "zebra"), queries.search("ws", "LYD-12"), queries.search("ws", "")],
  attachments: [queries.attachments("ws")],
  threads: [queries.threads("d")],
  favorites: [queries.favorites("ws")],
  databases: [queries.databases("ws")],
  database: [queries.database("d")],
  databaseProperties: [queries.databaseProperties("d")],
  databaseViews: [queries.databaseViews("d")],
  workspace: [queries.workspace("ws")],
  workspaceMembers: [queries.workspaceMembers("ws")],
  teamspaces: [queries.teamspaces("ws")],
  teamspaceMembers: [queries.teamspaceMembers("t")],
  teamspaceMemberships: [queries.teamspaceMemberships("ws", "u")],
  grants: [queries.grants("d")],
  myAccess: [queries.myAccess("d")],
  publicPages: [queries.publicPages("ws")],
  publicAccess: [queries.publicAccess("d")],
  databaseTemplates: [queries.databaseTemplates("d")],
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
    }
    expect(undeclared).toEqual([]);
  },
);
