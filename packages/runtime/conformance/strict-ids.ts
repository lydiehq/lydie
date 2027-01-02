import { isUuid } from "@lydie/contract";

import type { Db, DbTx } from "../src/ports.ts";

// The hosted core's ids are of Postgres's type uuid, which refuses any other text. The stores here take it
// and find nothing, so the player asks in between: each method says which of what it is given are ids. (Those of workspaces,
// people and the journal are text there too.)
type Methods<T> = {
  [M in keyof Required<T>]: Required<T>[M] extends (...args: infer A) => unknown
    ? (...args: A) => unknown[]
    : never;
};
type Checked = Omit<
  { [T in keyof Required<DbTx>]: Methods<Required<DbTx>[T]> },
  "savepoint" | "oplog" | "search" | "activity" | "workspaces" | "history" | "meta"
>;

const one = (id: string) => [id];
const none = () => [];

const IDS: Checked = {
  docs: {
    get: one,
    children: (_, parentId) => [parentId],
    childEntries: (_, parentId) => [parentId],
    descendants: one,
    ancestors: one,
    tree: (_, options) => [options?.rootId],
    findAllByLinkKeys: none,
    slotKeys: (_, parentId, anchor, excludeId) => [
      parentId,
      excludeId,
      "afterId" in anchor ? anchor.afterId : "beforeId" in anchor ? anchor.beforeId : null,
    ],
    withSortKey: (_, parentId) => [parentId],
    trashed: none,
    getMany: (ids) => [...ids],
    withPropertyValue: none,
    spaces: (ids) => [...ids],
    editable: (ids) => [...ids],
    insert: (doc) => [doc.id, doc.parentId],
    update: (id, patch) => [id, patch.parentId],
    purge: (ids) => [...ids],
    updateMany: (updates) => updates.flatMap(({ id, patch }) => [id, patch.parentId]),
    insertMany: (docs) => docs.flatMap(({ id, parentId }) => [id, parentId]),
  },
  bodies: {
    get: one,
    put: one,
    putMany: (bodies) => bodies.map(({ id }) => id),
  },
  links: {
    backlinks: one,
    backlinksPage: one,
    blockBacklinks: one,
    from: one,
    fromMany: (ids) => [...ids],
    danglingFrom: none,
    outgoing: one,
    unresolved: none,
    replaceFrom: (sourceId, links) => [sourceId, ...links.map(({ targetId }) => targetId)],
    replaceFromMany: (entries) =>
      entries.flatMap(({ sourceId, links }) => [sourceId, ...links.map((l) => l.targetId)]),
    resolveDangling: (_, __, targetId) => [targetId],
    resolveDanglingMany: (_, targets) => targets.map(({ targetId }) => targetId),
  },
  blocks: {
    list: one,
    replaceFor: one,
    replaceForMany: (entries) => entries.map(({ docId }) => docId),
  },
  attachments: {
    get: one,
    list: (_, options) => [options?.documentId],
    countBySha256: none,
    insert: ({ id, documentId }) => [id, documentId],
    update: one,
    purge: one,
  },
  threads: {
    get: one,
    list: one,
    insert: ({ id, documentId, parentId }) => [id, documentId, parentId],
    update: one,
    purgeFor: (ids) => [...ids],
  },
  favorites: {
    get: one,
    list: none,
    insert: ({ documentId }) => [documentId],
    remove: one,
    purgeFor: (ids) => [...ids],
  },
  databases: {
    get: one,
    list: none,
    properties: one,
    property: one,
    views: one,
    view: one,
    column: one,
    people: none,
    query: (q) => [q.databaseId, q.rowId],
    rewrite: ({ databaseId }) => [databaseId],
    insert: ({ id }) => [id],
    update: one,
    insertProperty: ({ id, databaseId }) => [id, databaseId],
    updateProperty: one,
    insertView: ({ id, databaseId }) => [id, databaseId],
    updateView: one,
    nextUniqueId: one,
  },
};

type Table = Record<string, unknown>;

function strict<T extends object>(tx: T): T {
  const tables = Object.entries(IDS).flatMap(([name, methods]) => {
    const table = (tx as Record<string, Table | undefined>)[name];
    if (!table) return [];
    const checked = Object.entries(methods).flatMap(([method, idsOf]) => {
      const run = table[method];
      if (typeof run !== "function") return [];
      const ask = (...args: unknown[]) => {
        for (const id of (idsOf as (...args: unknown[]) => unknown[])(...args))
          if (id !== null && id !== undefined && !isUuid(id))
            throw new Error(`${name}.${method} was given ${JSON.stringify(id)} for an id`);
        return run.apply(table, args) as unknown;
      };
      return [[method, ask]];
    });
    return [[name, { ...table, ...Object.fromEntries(checked) }]];
  });
  return { ...tx, ...Object.fromEntries(tables) };
}

export const withStrictIds = (db: Db): Db => ({
  read: (fn) => db.read((tx) => fn(strict(tx))),
  write: (fn) => db.write((tx) => fn(strict(tx))),
});
