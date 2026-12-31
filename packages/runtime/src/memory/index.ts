// In-memory implementations of every port, for tests and for code that needs a runtime without a
// database. Not optimised; fine for a few thousand documents.
import { actorRef, linkKey, ownValue, splitUniqueId, UNIQUE_ID_SCORE } from "@lydie/contract";
import type {
  Activity,
  AppliedOperation,
  Attachment,
  Backlink,
  Block,
  Database,
  DatabaseProperty,
  DatabaseView,
  Document,
  DocumentBody,
  Favorite,
  LydieEvent,
  PageStanding,
  SearchHit,
  TreeEntry,
  UnlinkedMention,
} from "@lydie/contract";

import { asciiLower } from "../database/view.ts";
import type {
  Blob,
  Db,
  DbTx,
  Events,
  HistoryRow,
  LinkRow,
  PersonName,
  Search,
  ThreadRow,
  Versions,
  WorkspaceRecord,
} from "../ports.ts";
import { isShortSearch, queryTrigrams, SIMILAR_TITLE, titleSimilarity } from "../trigrams.ts";
import { createSnapshotVersions } from "../versions.ts";
import type { VersionRecord, VersionStore } from "../versions.ts";

export type MemoryState = {
  docs: Map<string, Document>;
  // Where the server says hosted pages stand; nothing writes it here.
  spaces: Map<string, PageStanding>;
  bodies: Map<string, DocumentBody & { workspaceId: string; updatedAt: string }>;
  // The words of the bodies saved with them.
  texts: Map<string, string>;
  links: Map<string, LinkRow>;
  blocks: Map<string, Block[]>;
  attachments: Map<string, Attachment>;
  threads: Map<string, ThreadRow>;
  workspaces: Map<string, WorkspaceRecord>;
  // By document id.
  favorites: Map<string, Favorite>;
  databases: Map<string, Database>;
  properties: Map<string, DatabaseProperty>;
  views: Map<string, DatabaseView>;
  // Names of the workspaces' people, by workspace id.
  people: Map<string, PersonName[]>;
  oplog: AppliedOperation[];
  history: HistoryRow[];
  activity: Activity[];
  // Saved bodies by document id, oldest first.
  versions: Map<string, { record: VersionRecord; markdown: string }[]>;
};

export type MemoryEvents = Events & {
  readonly published: LydieEvent[];
  subscribe(listener: (event: LydieEvent) => void): () => void;
};

export type MemoryBlob = Blob & { readonly size: number };

export type MemoryPorts = {
  db: Db;
  search: Search;
  blob: MemoryBlob;
  events: MemoryEvents;
  // Snapshot version history kept in memory.
  versions: Versions;
  versionStore: VersionStore;
  state: MemoryState;
};

const bySortKey = (a: Document, b: Document) =>
  a.sortKey < b.sortKey ? -1 : a.sortKey > b.sortKey ? 1 : a.id < b.id ? -1 : a.id > b.id ? 1 : 0;

const binary = (a: string, b: string) => (a < b ? -1 : a > b ? 1 : 0);

const newestActivity = (a: Activity, b: Activity) =>
  binary(b.lastAt, a.lastAt) || binary(b.id, a.id);

function emptyState(): MemoryState {
  return {
    docs: new Map(),
    spaces: new Map(),
    bodies: new Map(),
    texts: new Map(),
    links: new Map(),
    blocks: new Map(),
    attachments: new Map(),
    threads: new Map(),
    workspaces: new Map(),
    favorites: new Map(),
    databases: new Map(),
    properties: new Map(),
    views: new Map(),
    people: new Map(),
    oplog: [],
    history: [],
    activity: [],
    versions: new Map(),
  };
}

export function createMemoryPorts(): MemoryPorts {
  let state = emptyState();
  let queue: Promise<unknown> = Promise.resolve();

  const source = (doc: Document) => ({
    id: doc.id,
    title: doc.title,
    parentId: doc.parentId,
    workspaceId: doc.workspaceId,
  });
  const toBacklink = (link: LinkRow, doc: Document): Backlink => ({
    source: source(doc),
    kind: link.kind,
    syntax: link.syntax,
    targetRef: link.targetRef,
    sourceBlockId: link.sourceBlockId,
    targetHeading: link.targetHeading,
    targetBlockId: link.targetBlockId,
    sourceProperty: link.sourceProperty ?? null,
  });
  // Binary order by (title, id), like the SQLite store.
  const byTitle = (a: { source: { title: string; id: string } }, b: typeof a) =>
    binary(a.source.title, b.source.title) || binary(a.source.id, b.source.id);
  const liveChildren = (parentId: string) =>
    [...state.docs.values()].filter((d) => d.parentId === parentId && !d.deletedAt);

  const tx: DbTx = {
    docs: {
      async get(id) {
        return clone(state.docs.get(id) ?? null);
      },
      async spaces(ids) {
        return new Map(ids.map((id) => [id, clone(state.spaces.get(id) ?? {})]));
      },
      async children(workspaceId, parentId, options) {
        return [...state.docs.values()]
          .filter(
            (d) =>
              d.workspaceId === workspaceId &&
              d.parentId === parentId &&
              (options?.includeDeleted || !d.deletedAt),
          )
          .sort(bySortKey)
          .map(clone);
      },
      async childEntries(workspaceId, parentId, options) {
        return (await tx.docs.children(workspaceId, parentId, options)).map((d) => ({
          ...d,
          childCount: liveChildren(d.id).length,
          teamspaceId: null,
          privateOwnerId: null,
        }));
      },
      async descendants(id) {
        const out: Document[] = [];
        const visit = (parentId: string) => {
          for (const d of state.docs.values()) {
            if (d.parentId === parentId) {
              out.push(clone(d));
              visit(d.id);
            }
          }
        };
        visit(id);
        return out;
      },
      async ancestors(id) {
        const out: Document[] = [];
        for (let p = state.docs.get(id)?.parentId; p;) {
          const parent = state.docs.get(p);
          if (!parent) break;
          out.push(clone(parent));
          p = parent.parentId;
        }
        return out;
      },
      async tree(workspaceId, { rootId, includeDeleted }) {
        const out: TreeEntry[] = [];
        const visit = async (parentId: string | null, depth: number) => {
          for (const d of await tx.docs.children(workspaceId, parentId, { includeDeleted })) {
            out.push({ ...d, depth, teamspaceId: null, privateOwnerId: null });
            await visit(d.id, depth + 1);
          }
        };
        await visit(rootId ?? null, 0);
        return out;
      },
      async findAllByLinkKeys(workspaceId, keys) {
        const wanted = new Set(keys);
        const out = new Map<string, Document[]>();
        for (const d of [...state.docs.values()].sort(bySortKey)) {
          if (d.workspaceId !== workspaceId || d.deletedAt) continue;
          const key = linkKey(d.title);
          if (!wanted.has(key)) continue;
          out.set(key, [...(out.get(key) ?? []), clone(d)]);
        }
        return out;
      },
      async withPropertyValue(workspaceId, key, value) {
        return [...state.docs.values()]
          .filter((d) => {
            if (d.workspaceId !== workspaceId || d.deletedAt) return false;
            const current = ownValue(d.properties, key);
            return Array.isArray(current) ? current.includes(value) : current === value;
          })
          .map(clone);
      },
      async trashed(workspaceId) {
        return [...state.docs.values()]
          .filter((d) => {
            if (d.workspaceId !== workspaceId || !d.deletedAt) return false;
            const parent = d.parentId ? state.docs.get(d.parentId) : undefined;
            return parent?.deletedAt !== d.deletedAt;
          })
          .sort((a, b) => binary(b.deletedAt!, a.deletedAt!) || binary(a.id, b.id))
          .map((d) => {
            let descendantCount = 0;
            const visit = (id: string) => {
              for (const c of state.docs.values()) {
                if (c.parentId === id && c.deletedAt === d.deletedAt) {
                  descendantCount++;
                  visit(c.id);
                }
              }
            };
            visit(d.id);
            return { ...clone(d), descendantCount };
          });
      },
      async getMany(ids) {
        return ids.flatMap((id) => {
          const doc = state.docs.get(id);
          return doc ? [clone(doc)] : [];
        });
      },
      async insert(doc) {
        add(state.docs, doc);
      },
      async updateMany(updates) {
        for (const { id, patch } of updates) await tx.docs.update(id, patch);
      },
      async update(id, patch) {
        const doc = state.docs.get(id);
        if (doc) state.docs.set(id, { ...doc, ...clone(patch) });
      },
      async purge(ids) {
        for (const id of ids) {
          state.docs.delete(id);
          state.bodies.delete(id);
          state.texts.delete(id);
          state.blocks.delete(id);
          state.versions.delete(id);
        }
        const gone = new Set(ids);
        for (const id of ids) state.databases.delete(id);
        for (const [pid, p] of state.properties)
          if (gone.has(p.databaseId)) state.properties.delete(pid);
        for (const [vid, v] of state.views) if (gone.has(v.databaseId)) state.views.delete(vid);
        for (const [linkId, link] of state.links) {
          if (gone.has(link.sourceId)) state.links.delete(linkId);
          else if (link.targetId && gone.has(link.targetId)) link.targetId = null;
        }
      },
    },
    bodies: {
      async get(id) {
        const body = state.bodies.get(id);
        return body ? { markdown: body.markdown, version: body.version } : null;
      },
      async put(id, workspaceId, body, updatedAt, options) {
        state.bodies.set(id, { ...body, workspaceId, updatedAt });
        if (options?.words === undefined) state.texts.delete(id);
        else state.texts.set(id, options.words);
      },
    },
    links: {
      async backlinks(targetId) {
        const out: Backlink[] = [];
        for (const link of state.links.values()) {
          const doc = state.docs.get(link.sourceId);
          if (link.targetId !== targetId || !doc || doc.deletedAt) continue;
          out.push(toBacklink(link, doc));
        }
        return out.sort(byTitle);
      },
      async blockBacklinks(targetId, blockId) {
        return (await tx.links.backlinks(targetId)).filter((b) => b.targetBlockId === blockId);
      },
      async from(sourceId) {
        return [...state.links.values()].filter((l) => l.sourceId === sourceId).map(clone);
      },
      async fromMany(sourceIds) {
        const wanted = new Set(sourceIds);
        return [...state.links.values()].filter((l) => wanted.has(l.sourceId)).map(clone);
      },
      async danglingFrom(workspaceId, key) {
        const found = [...state.links.values()].filter(
          (l) => l.workspaceId === workspaceId && l.targetId === null && l.targetKey === key,
        );
        return [...new Set(found.map((l) => l.sourceId))].sort();
      },
      async unresolved(workspaceId) {
        return [...state.links.values()]
          .filter(
            (l) =>
              l.workspaceId === workspaceId &&
              (l.targetId === null || state.docs.get(l.targetId)?.deletedAt !== null),
          )
          .flatMap((l) => {
            const doc = state.docs.get(l.sourceId);
            if (!doc || doc.deletedAt) return [];
            return [
              {
                source: source(doc),
                kind: l.kind,
                syntax: l.syntax,
                targetRef: l.targetRef,
              },
            ];
          })
          .sort((a, b) => binary(a.targetRef, b.targetRef) || byTitle(a, b));
      },
      async replaceFrom(sourceId, links) {
        for (const [id, link] of state.links) {
          if (link.sourceId === sourceId) state.links.delete(id);
        }
        for (const link of links) state.links.set(link.id, clone(link));
      },
      async resolveDangling(workspaceId, key, targetId) {
        for (const link of state.links.values()) {
          if (
            link.workspaceId === workspaceId &&
            link.targetId === null &&
            link.targetKey === key
          ) {
            link.targetId = targetId;
          }
        }
      },
    },
    blocks: {
      async list(docId) {
        return clone(state.blocks.get(docId) ?? []);
      },
      async replaceFor(docId, _workspaceId, blocks) {
        if (blocks.length === 0) state.blocks.delete(docId);
        else {
          // A duplicated ^id keeps its first block, as in @lydie/store.
          const first = new Map([...blocks].reverse().map((block) => [block.blockId, block]));
          state.blocks.set(docId, clone(blocks.filter((b) => first.get(b.blockId) === b)));
        }
      },
    },
    attachments: {
      async get(id) {
        return clone(state.attachments.get(id) ?? null);
      },
      async list(workspaceId, options) {
        return [...state.attachments.values()]
          .filter(
            (a) =>
              a.workspaceId === workspaceId &&
              (options?.includeDeleted || !a.deletedAt) &&
              (!options?.documentId || a.documentId === options.documentId),
          )
          .sort((a, b) => binary(b.createdAt, a.createdAt) || binary(b.id, a.id))
          .map(clone);
      },
      async countBySha256(sha256) {
        return [...state.attachments.values()].filter((a) => a.sha256 === sha256).length;
      },
      async insert(attachment) {
        add(state.attachments, attachment);
      },
      async update(id, patch) {
        const row = state.attachments.get(id);
        if (row) state.attachments.set(id, { ...row, ...clone(patch) });
      },
      async purge(id) {
        state.attachments.delete(id);
      },
    },
    workspaces: {
      async get(id) {
        return clone(state.workspaces.get(id) ?? null);
      },
      async update(id, patch) {
        const row = state.workspaces.get(id);
        if (row) state.workspaces.set(id, { ...row, ...clone(patch) });
      },
    },
    threads: {
      async get(id) {
        return clone(state.threads.get(id) ?? null);
      },
      async list(documentId, options) {
        return [...state.threads.values()]
          .filter((t) => t.documentId === documentId && (options?.includeDeleted || !t.deletedAt))
          .sort((a, b) => binary(a.createdAt, b.createdAt) || binary(a.id, b.id))
          .map(clone);
      },
      async insert(row) {
        add(state.threads, row);
      },
      async update(id, patch) {
        const row = state.threads.get(id);
        if (row) state.threads.set(id, { ...row, ...clone(patch) });
      },
      async purgeFor(documentIds) {
        const gone = new Set(documentIds);
        for (const [id, row] of state.threads)
          if (gone.has(row.documentId)) state.threads.delete(id);
      },
    },
    favorites: {
      async get(documentId) {
        return clone(state.favorites.get(documentId) ?? null);
      },
      async list(workspaceId) {
        return [...state.favorites.values()]
          .filter((f) => f.workspaceId === workspaceId)
          .sort((a, b) => binary(a.id, b.id))
          .map(clone);
      },
      async insert(favorite) {
        if ([...state.favorites.values()].some((f) => f.id === favorite.id))
          throw taken(favorite.id);
        state.favorites.set(favorite.documentId, clone(favorite));
      },
      async remove(documentId) {
        state.favorites.delete(documentId);
      },
      async purgeFor(documentIds) {
        for (const id of documentIds) state.favorites.delete(id);
      },
    },
    history: {
      async list({ sessionId, afterId, includeUndone, limit }) {
        return state.history
          .filter(
            (e) =>
              (sessionId === undefined || e.sessionId === sessionId) &&
              (afterId === undefined || e.id > afterId) &&
              (includeUndone || e.undoneAt === null),
          )
          .slice(0, limit ?? Infinity)
          .map(clone);
      },
      async sessions({ workspaceId, limit }) {
        const by = new Map<string, HistoryRow[]>();
        for (const e of state.history) {
          if (!e.sessionId || (workspaceId && e.workspaceId !== workspaceId)) continue;
          by.set(e.sessionId, [...(by.get(e.sessionId) ?? []), e]);
        }
        return [...by.entries()]
          .map(([sessionId, entries]) => ({
            sessionId,
            actor: clone(entries[0]!.actor),
            workspaceId: entries[0]!.workspaceId,
            firstAt: entries[0]!.createdAt,
            lastAt: entries.at(-1)!.createdAt,
            count: entries.length,
            undoneCount: entries.filter((e) => e.undoneAt !== null).length,
          }))
          .sort((a, b) => binary(b.lastAt, a.lastAt))
          .slice(0, limit);
      },
      async append(entry) {
        state.history.push(clone(entry));
      },
      async markUndone(ids, at) {
        const set = new Set(ids);
        for (const e of state.history) if (set.has(e.id)) e.undoneAt = at;
      },
    },
    activity: {
      async list({ workspaceId, limit, after, actors, types, targetId, sessionId, search }) {
        const needle = search === undefined ? undefined : asciiLower(search);
        return state.activity
          .filter(
            (a) =>
              a.workspaceId === workspaceId &&
              (!after ||
                a.lastAt < after.lastAt ||
                (a.lastAt === after.lastAt && a.id < after.id)) &&
              (!actors || actors.includes(actorRef(a.actor))) &&
              (!types || types.includes(a.type)) &&
              (targetId === undefined || a.targetId === targetId) &&
              (sessionId === undefined || a.sessionId === sessionId) &&
              (needle === undefined || asciiLower(a.targetTitle ?? "").includes(needle)),
          )
          .sort(newestActivity)
          .slice(0, limit)
          .map(clone);
      },
      async latest({ workspaceId, actor, sessionId, type, targetId }) {
        const found = state.activity
          .filter(
            (a) =>
              a.workspaceId === workspaceId &&
              actorRef(a.actor) === actor &&
              a.sessionId === sessionId &&
              a.type === type &&
              a.targetId === targetId,
          )
          .sort(newestActivity)[0];
        return clone(found ?? null);
      },
      async latestMany(keys) {
        const rows = await Promise.all(keys.map((key) => tx.activity!.latest(key)));
        return rows.filter((r) => r !== null);
      },
      async insert(row) {
        state.activity.push(clone(row));
      },
      async insertMany(rows) {
        for (const row of rows) state.activity.push(clone(row));
      },
      async update(id, patch) {
        const row = state.activity.find((a) => a.id === id);
        if (row) Object.assign(row, clone(patch));
      },
      async updateMany(updates) {
        for (const { id, patch } of updates) await tx.activity!.update(id, patch);
      },
    },
    databases: {
      async get(id) {
        return clone(state.databases.get(id) ?? null);
      },
      async list(workspaceId, options) {
        return [...state.databases.values()]
          .filter((d) => d.workspaceId === workspaceId && (options?.includeDeleted || !d.deletedAt))
          .sort((a, b) => binary(a.id, b.id))
          .map(clone);
      },
      async properties(databaseId, options) {
        return [...state.properties.values()]
          .filter((p) => p.databaseId === databaseId && (options?.includeDeleted || !p.deletedAt))
          .sort((a, b) => binary(a.sortKey, b.sortKey) || binary(a.id, b.id))
          .map(clone);
      },
      async property(id) {
        return clone(state.properties.get(id) ?? null);
      },
      async views(databaseId, options) {
        return [...state.views.values()]
          .filter((v) => v.databaseId === databaseId && (options?.includeDeleted || !v.deletedAt))
          .sort((a, b) => binary(a.sortKey, b.sortKey) || binary(a.id, b.id))
          .map(clone);
      },
      async view(id) {
        return clone(state.views.get(id) ?? null);
      },
      async people(workspaceId) {
        return clone(state.people.get(workspaceId) ?? []);
      },
      async insert(database) {
        add(state.databases, database);
      },
      async update(id, patch) {
        const row = state.databases.get(id);
        if (row) state.databases.set(id, { ...row, ...clone(patch) });
      },
      async insertProperty(property) {
        add(state.properties, property);
      },
      async updateProperty(id, patch) {
        const row = state.properties.get(id);
        if (row) state.properties.set(id, { ...row, ...clone(patch) });
      },
      async insertView(view) {
        add(state.views, view);
      },
      async updateView(id, patch) {
        const row = state.views.get(id);
        if (row) state.views.set(id, { ...row, ...clone(patch) });
      },
      async column(databaseId, key, limit) {
        return [...state.docs.values()]
          .filter((doc) => doc.parentId === databaseId && !doc.deletedAt)
          .map((doc) => ({
            id: doc.id,
            value: JSON.stringify(ownValue(doc.properties, key) ?? ""),
          }))
          .filter(({ value }) => value !== '""' && value !== "[]")
          .sort((a, b) => (a.id < b.id ? -1 : 1))
          .slice(0, limit);
      },
      async nextUniqueId(databaseId, key) {
        let max = 0;
        for (const doc of state.docs.values()) {
          const v = doc.parentId === databaseId ? ownValue(doc.properties, key) : undefined;
          if (typeof v === "number" && Number.isSafeInteger(v) && v > max) max = v;
        }
        return max + 1;
      },
    },
    oplog: {
      async append(entry) {
        state.oplog.push(clone(entry));
      },
    },
    async savepoint(fn) {
      const snapshot = structuredClone(state);
      try {
        return await fn();
      } catch (error) {
        state = snapshot;
        throw error;
      }
    },
  };

  // Writes are serialised and roll back by restoring a snapshot.
  const db: Db = {
    read: (fn) => fn(tx),
    write(fn) {
      const run = queue.then(async () => {
        const snapshot = structuredClone(state);
        try {
          return await fn(tx);
        } catch (error) {
          state = snapshot;
          throw error;
        }
      });
      queue = run.catch(() => undefined);
      return run;
    },
  };

  const textOf = (doc: Document) =>
    state.texts.get(doc.id) ?? state.bodies.get(doc.id)?.markdown ?? "";
  function shortSearch(workspaceId: string, query: string, limit: number): SearchHit[] {
    const terms = tokens(query);
    const holds = (text: string) => {
      const words = tokens(text);
      return terms.every((term) => words.some((word) => word.startsWith(term)));
    };
    const live = [...state.docs.values()].filter(
      (doc) => doc.workspaceId === workspaceId && !doc.deletedAt,
    );
    const isExact = (doc: Document) =>
      asciiLower(trimSpaces(doc.title)) === asciiLower(query.trim());
    const titles = live
      .filter((doc) => isExact(doc) || holds(doc.title))
      .sort(
        (a, b) =>
          Number(isExact(b)) - Number(isExact(a)) ||
          binary(b.updatedAt, a.updatedAt) ||
          binary(b.id, a.id),
      );
    const texts = live
      .filter((doc) => !titles.includes(doc) && holds(`${doc.title} ${textOf(doc)}`))
      .reverse();
    return [
      ...titles.map(({ id, title }, i) => ({ id, title, snippet: title, score: i / 1e6 - 2 })),
      ...texts.map((doc, i) => ({
        id: doc.id,
        title: doc.title,
        snippet: snippet(textOf(doc), terms),
        score: i / 1e6 - 1,
      })),
    ].slice(0, limit);
  }

  const search: Search = {
    async query({ workspaceId, query, limit }) {
      const terms = tokens(query);
      if (terms.length === 0) return [];
      if (isShortSearch(query) && !splitUniqueId(query))
        return shortSearch(workspaceId, query, limit);
      const hits: SearchHit[] = [];
      for (const doc of state.docs.values()) {
        if (doc.workspaceId !== workspaceId || doc.deletedAt) continue;
        const body = textOf(doc);
        const titleWords = tokens(doc.title);
        const bodyWords = tokens(body);
        const matches = (words: string[], t: string) => words.filter((w) => w.startsWith(t)).length;
        if (!terms.every((t) => matches(titleWords, t) + matches(bodyWords, t) > 0)) continue;
        const score = -terms.reduce(
          (sum, t) => sum + 10 * matches(titleWords, t) + matches(bodyWords, t),
          0,
        );
        // A title equal to the query comes first (as @lydie/store: ASCII case, spaces trimmed).
        const exact = asciiLower(trimSpaces(doc.title)) === asciiLower(query.trim());
        hits.push({
          id: doc.id,
          title: doc.title,
          snippet: snippet(body, terms),
          score: exact ? score - 1e6 : score,
        });
      }
      // "LYD-12": the row numbered 12 by a uniqueId property with prefix LYD comes first.
      const id = splitUniqueId(query);
      if (id) {
        for (const p of state.properties.values()) {
          const prefix = p.config.prefix;
          if (p.type !== "uniqueId" || p.deletedAt || p.workspaceId !== workspaceId) continue;
          if (!prefix || prefix.toLowerCase() !== id.prefix.toLowerCase()) continue;
          if (state.databases.get(p.databaseId)?.deletedAt !== null) continue;
          for (const doc of state.docs.values()) {
            if (
              doc.parentId !== p.databaseId ||
              doc.deletedAt ||
              ownValue(doc.properties, p.key) !== id.n
            )
              continue;
            const i = hits.findIndex((h) => h.id === doc.id);
            if (i !== -1) hits.splice(i, 1);
            const snippet = `<mark>${prefix}-${id.n}</mark>`;
            hits.push({ id: doc.id, title: doc.title, snippet, score: UNIQUE_ID_SCORE });
          }
        }
      }
      if (hits.length > 0) return hits.sort((a, b) => a.score - b.score).slice(0, limit);
      // Nothing matched: titles close to the query, scored after any real match would be.
      const grams = queryTrigrams(query);
      const similar: Array<{ hit: SearchHit; length: number }> = [];
      for (const doc of state.docs.values()) {
        if (doc.workspaceId !== workspaceId || doc.deletedAt) continue;
        const similarity = titleSimilarity(grams, doc.title);
        if (similarity < SIMILAR_TITLE) continue;
        const hit = { id: doc.id, title: doc.title, snippet: doc.title, score: 1 - similarity };
        similar.push({ hit, length: [...doc.title].length });
      }
      return similar
        .sort(
          (a, b) => a.hit.score - b.hit.score || a.length - b.length || binary(a.hit.id, b.hit.id),
        )
        .slice(0, limit)
        .map((s) => s.hit);
    },
    async mentions({ workspaceId, targetId, phrases, limit }) {
      const linking = new Set(
        [...state.links.values()].filter((l) => l.targetId === targetId).map((l) => l.sourceId),
      );
      const wanted = phrases.map((p) => tokens(p)).filter((t) => t.length > 0);
      const out: UnlinkedMention[] = [];
      for (const doc of [...state.docs.values()].sort(bySortKey)) {
        if (doc.workspaceId !== workspaceId || doc.deletedAt) continue;
        if (doc.id === targetId || linking.has(doc.id)) continue;
        const words = tokens(textOf(doc));
        const hit = wanted.find((phrase) =>
          words.some((_, i) => phrase.every((w, j) => words[i + j] === w)),
        );
        if (hit) out.push({ source: source(doc), snippet: snippet(textOf(doc), hit) });
      }
      return out.sort(byTitle).slice(0, limit);
    },
  };

  const versionStore: VersionStore = {
    async list(documentId) {
      return clone((state.versions.get(documentId) ?? []).map((v) => v.record));
    },
    async read(documentId, versionId) {
      const version = state.versions.get(documentId)?.find((v) => v.record.id === versionId);
      return version?.markdown ?? null;
    },
    async save(documentId, records, contents) {
      const old = new Map(state.versions.get(documentId)?.map((v) => [v.record.id, v.markdown]));
      state.versions.set(
        documentId,
        records.flatMap((record) => {
          const markdown = contents[record.id] ?? old.get(record.id);
          return markdown === undefined ? [] : [{ record: clone(record), markdown }];
        }),
      );
    },
  };

  const blobs = new Map<string, { data: Uint8Array; modifiedAt: number }>();
  const blob: MemoryBlob = {
    async put(key, data) {
      blobs.set(key, { data: data.slice(), modifiedAt: Date.now() });
    },
    async get(key) {
      return blobs.get(key)?.data.slice() ?? null;
    },
    async delete(key) {
      blobs.delete(key);
    },
    async has(key) {
      return blobs.has(key);
    },
    async list() {
      return [...blobs].map(([key, b]) => ({ key, modifiedAt: b.modifiedAt }));
    },
    get size() {
      return blobs.size;
    },
  };

  const listeners = new Set<(event: LydieEvent) => void>();
  const published: LydieEvent[] = [];
  const events: MemoryEvents = {
    published,
    publish(batch) {
      for (const event of batch) {
        published.push(event);
        for (const listener of listeners) listener(event);
      }
    },
    subscribe(listener) {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
  };

  return {
    db,
    search,
    blob,
    events,
    versions: createSnapshotVersions(versionStore),
    versionStore,
    get state() {
      return state;
    },
  };
}

const taken = (id: string) => new Error(`There is already a row with the id ${id}`);

function add<T extends { id: string }>(rows: Map<string, T>, row: T): void {
  if (rows.has(row.id)) throw taken(row.id);
  rows.set(row.id, clone(row));
}

function clone<T>(value: T): T {
  return value === null || typeof value !== "object" ? value : structuredClone(value);
}

// SQLite's trim(), which @lydie/store's search uses.
const trimSpaces = (text: string) => text.replace(/^ +| +$/g, "");

// Without accents, as SQLite's index has words.
const folded = (text: string) => text.normalize("NFD").replace(/\p{M}/gu, "").toLowerCase();

function tokens(text: string): string[] {
  return folded(text).match(/[\p{L}\p{N}]+/gu) ?? [];
}

function snippet(body: string, terms: string[]): string {
  // As SQLite's index has it: a short text whole.
  if (tokens(body).length <= 16) return marked(body, terms);
  const lower = body.toLowerCase();
  const found = terms.map((t) => lower.indexOf(t)).filter((i) => i >= 0);
  const at = found.length ? Math.min(...found) : 0;
  const start = Math.max(0, at - 40);
  return (start > 0 ? "…" : "") + marked(body.slice(start, start + 120), terms);
}

function marked(text: string, terms: string[]): string {
  const word = `(?<![\\p{L}\\p{N}])(?:${terms.map(escape).join("|")})[\\p{L}\\p{N}]*`;
  return terms.length ? text.replace(new RegExp(word, "giu"), "<mark>$&</mark>") : text;
}

function escape(text: string): string {
  return text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}
