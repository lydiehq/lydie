// An in-memory PublishingHost, for the engine's tests. Every value goes in and out as a copy, as
// it would through storage. Not optimised.
import type { AnyConnector, AssetRef, ConnectorContext, Credentials } from "@lydie/connectors-sdk";
import { merge3 } from "@lydie/markdown";
import { type Clock, type Ids, uuid } from "@lydie/runtime";

import type { ConnectionContextInput, PublishingHost } from "./host";
import {
  canMoveItem,
  canMoveRun,
  type Connection,
  type ItemState,
  openItemStates,
  type Publication,
  type PublicationItem,
  type Run,
  type RunStatus,
  type ScopeDoc,
} from "./rows";

export type MemoryDocument = {
  id: string;
  workspaceId: string;
  parentId: string | null;
  title: string;
  properties: Record<string, unknown>;
  markdown: string;
  sortKey: string;
  createdAt: string;
  updatedAt: string;
  updatedBy: string | null;
  deletedAt: string | null;
  // Who may read it; absent: everyone.
  readers?: string[];
};

export type MemoryHostState = {
  runs: Map<string, Run>;
  // Deleted publications are removed.
  publications: Map<string, Publication>;
  connections: Map<string, Connection & { credentials: Credentials }>;
  documents: Map<string, MemoryDocument>;
  items: Map<string, PublicationItem>;
  users: Map<string, { id: string; name: string; email: string }>;
  // Ready, live attachments; documentId null is a workspace file.
  attachments: Map<string, AssetRef & { workspaceId: string; documentId: string | null }>;
  // Bytes by SHA-256.
  blobs: Map<string, Uint8Array>;
  // `${connectionId}:${sha256}` → the upload.
  uploads: Map<string, { id: string | null; url: string }>;
  // Requests to execute a run later (runs.retry).
  queue: Array<{ runId: string; runAt: string }>;
  // One entry per finished run (the activity record).
  finished: Array<{ runId: string; status: RunStatus; summary: Record<string, number> | null }>;
};

export type MemoryHostOptions = {
  connectors: readonly AnyConnector[];
  clock?: Clock;
  ids?: Ids;
  random?: () => number;
  policy?: Partial<PublishingHost["policy"]>;
  // The connectors' fetch. Without it, requests fail: the memory host has no network.
  fetch?: typeof fetch;
  // With it, attachments are linked as `${linkBase}/${attachmentId}` (assets "link").
  linkBase?: string;
};

export type MemoryHost = PublishingHost & { state: MemoryHostState };

const copy = <T>(value: T): T => structuredClone(value);

const binary = (a: string, b: string) => (a < b ? -1 : a > b ? 1 : 0);

const noNetwork = (async () => {
  throw new Error("The memory host has no network");
}) as unknown as typeof fetch;

export function createMemoryHost(options: MemoryHostOptions): MemoryHost {
  const clock = options.clock ?? { now: () => new Date() };
  const ids = options.ids ?? { uuid };
  const now = () => clock.now().toISOString();
  const state: MemoryHostState = {
    runs: new Map(),
    publications: new Map(),
    connections: new Map(),
    documents: new Map(),
    items: new Map(),
    users: new Map(),
    attachments: new Map(),
    blobs: new Map(),
    uploads: new Map(),
    queue: [],
    finished: [],
  };
  const connectors = new Map(options.connectors.map((c) => [c.id, c]));
  const live = () => [...state.documents.values()].filter((d) => d.deletedAt === null);
  const readable = (doc: MemoryDocument, userId: string) =>
    doc.readers === undefined || doc.readers.includes(userId);
  const document = (id: string) => {
    const doc = state.documents.get(id);
    if (!doc || doc.deletedAt !== null) throw new Error(`Document ${id} not found`);
    return doc;
  };
  const item = (id: string) => {
    const row = state.items.get(id);
    if (!row) throw new Error(`Item ${id} not found`);
    return row;
  };
  const newItem = (row: Partial<PublicationItem> & Pick<PublicationItem, "id">) => {
    const at = now();
    return {
      publicationId: "",
      workspaceId: "",
      documentId: "",
      state: "draft",
      externalId: null,
      externalUrl: null,
      lastPublishedHash: null,
      lastPublishedAt: null,
      lastRemoteHash: null,
      lastPublishedContent: null,
      lastRewrites: null,
      pendingSince: null,
      pendingHash: null,
      divergence: null,
      lastError: null,
      createdAt: at,
      updatedAt: at,
      ...row,
    } satisfies PublicationItem;
  };
  let sortKey = 0;
  const nextSortKey = () => String(++sortKey).padStart(8, "0");
  const leased = (run: Run, to?: RunStatus) => {
    const stored = state.runs.get(run.id);
    if (!stored || stored.status !== "running" || stored.attempt !== run.attempt) return null;
    if (to && !canMoveRun(stored.status, to)) return null;
    return stored;
  };
  // The credentials each handed-out connection was read with.
  const readWith = new WeakMap<Connection, string>();

  const host: MemoryHost = {
    state,

    runs: {
      async claim(runId) {
        const run = state.runs.get(runId);
        if (!run || !canMoveRun(run.status, "running")) return null;
        if (run.status === "queued" && Date.parse(run.runAt) > clock.now().getTime()) return null;
        const publication = state.publications.get(run.publicationId);
        if (!publication) {
          state.runs.set(runId, { ...run, status: "cancelled", finishedAt: now() });
          return null;
        }
        const claimed: Run = {
          ...run,
          status: "running",
          attempt: run.attempt + 1,
          startedAt: run.startedAt ?? now(),
          error: null,
        };
        state.runs.set(runId, claimed);
        return { run: copy(claimed), publication: copy(publication) };
      },
      async saveSteps(run, steps) {
        const stored = leased(run);
        if (!stored) return false;
        state.runs.set(run.id, { ...stored, steps: copy([...steps]) });
        return true;
      },
      async finish({ run, publication, status, summary, error, steps, at, readAt }) {
        const stored = leased(run, status);
        if (!stored) return false;
        state.runs.set(run.id, {
          ...stored,
          status,
          summary: copy(summary),
          error: copy(error),
          steps: copy([...steps]),
          finishedAt: at,
        });
        const pub = state.publications.get(publication.id);
        if (pub) state.publications.set(pub.id, { ...pub, lastRunAt: readAt ?? at });
        state.finished.push({ runId: run.id, status, summary: copy(summary) });
        return true;
      },
      async retry({ run, retryAt, steps, error }) {
        const stored = leased(run, "queued");
        if (!stored) return false;
        state.runs.set(run.id, {
          ...stored,
          status: "queued",
          runAt: retryAt,
          steps: copy([...steps]),
          error: copy(error),
        });
        state.queue.push({ runId: run.id, runAt: retryAt });
        return true;
      },
    },

    connector: (id) => connectors.get(id) ?? null,

    connections: {
      async get(id) {
        const row = state.connections.get(id);
        if (!row) return null;
        const { credentials, ...connection } = row;
        const handed = copy(connection);
        readWith.set(handed, JSON.stringify(credentials));
        return handed;
      },
      async credentials(connection) {
        const row = state.connections.get(connection.id);
        if (!row) throw new Error(`Connection ${connection.id} is gone`);
        return copy(row.credentials);
      },
      async setStatus(connection, status) {
        const row = state.connections.get(connection.id);
        if (!row) return;
        const read = readWith.get(connection);
        if (read !== undefined && read !== JSON.stringify(row.credentials)) return;
        state.connections.set(connection.id, {
          ...row,
          status: status.status,
          lastError: status.status === "error" ? status.lastError : null,
        });
      },
      context(input: ConnectionContextInput): ConnectorContext {
        return {
          settings: input.connection.settings,
          credentials: input.credentials,
          fetch: options.fetch ?? noNetwork,
          allowLocal: true,
          assertUrl: async () => {},
          author: input.author,
          log: (step, detail) => input.log(step, detail),
          signal: input.signal ?? new AbortController().signal,
          host: {},
        };
      },
    },

    async actor(run, publication) {
      const user = state.users.get(run.requestedBy);
      if (!user) return null;
      return {
        userId: user.id,
        name: user.name,
        email: user.email,
        actorRef: `system:publication.${publication.id}`,
      };
    },

    documents: {
      async trashed(ids) {
        return new Set(ids.filter((id) => state.documents.get(id)?.deletedAt !== null));
      },
      // Readability is checked per document after the walk, as the port says.
      async scope(publication, userId) {
        const root = state.documents.get(publication.documentId);
        if (!root || root.deletedAt !== null) return [];
        const tree: Array<{ doc: MemoryDocument; depth: number; pathIds: string[] }> = [
          { doc: root, depth: 0, pathIds: [] },
        ];
        if (publication.includeSubpages) {
          for (let i = 0; i < tree.length; i++) {
            const parent = tree[i]!;
            if (parent.depth >= 50) continue;
            for (const doc of live()) {
              if (doc.parentId === parent.doc.id) {
                tree.push({
                  doc,
                  depth: parent.depth + 1,
                  pathIds: [...parent.pathIds, parent.doc.id],
                });
              }
            }
          }
        }
        return tree
          .filter((t) => readable(t.doc, userId))
          .sort(
            (a, b) =>
              a.depth - b.depth ||
              binary(a.doc.sortKey, b.doc.sortKey) ||
              binary(a.doc.id, b.doc.id),
          )
          .map(({ doc, pathIds }): ScopeDoc => ({
            id: doc.id,
            title: doc.title,
            properties: copy(doc.properties),
            createdAt: doc.createdAt,
            updatedAt: doc.updatedAt,
            pathIds,
          }));
      },
      async bodies(idList) {
        const out = new Map<string, string>();
        for (const id of idList) {
          const doc = state.documents.get(id);
          if (doc && doc.deletedAt === null) out.set(id, doc.markdown);
        }
        return out;
      },
      async childTitles(parentId) {
        return live()
          .filter((d) => d.parentId === parentId)
          .map((d) => d.title);
      },
      async linkTargets(workspaceId) {
        return live()
          .filter((d) => d.workspaceId === workspaceId)
          .sort((a, b) => binary(a.createdAt, b.createdAt) || binary(a.id, b.id))
          .map((d) => ({ id: d.id, title: d.title }));
      },
      async titles(workspaceId, ids, userId) {
        const docs = live().filter(
          (d) => d.workspaceId === workspaceId && ids.includes(d.id) && readable(d, userId),
        );
        return new Map(docs.map((d) => [d.id, d.title]));
      },
      async create(input, as) {
        const at = now();
        const doc: MemoryDocument = {
          id: ids.uuid(),
          workspaceId: input.workspaceId,
          parentId: input.parentId,
          title: input.title,
          properties: copy(input.properties),
          markdown: input.markdown ?? "",
          sortKey: nextSortKey(),
          createdAt: at,
          updatedAt: at,
          updatedBy: as.userId,
          deletedAt: null,
        };
        state.documents.set(doc.id, doc);
        return { id: doc.id };
      },
      async setProperties(id, set, unset, as) {
        const doc = document(id);
        const properties = { ...doc.properties, ...copy(set) };
        for (const key of unset) delete properties[key];
        state.documents.set(id, { ...doc, properties, updatedAt: now(), updatedBy: as.userId });
      },
      async rename(id, title, as) {
        const doc = document(id);
        state.documents.set(id, { ...doc, title, updatedAt: now(), updatedBy: as.userId });
      },
      // Edits made since `base` are kept with a three-way merge; overlapping edits conflict.
      async mergeBody(id, write, actorRef) {
        const doc = document(id);
        if (write.markdown === doc.markdown) return { status: "unchanged", markdown: doc.markdown };
        let markdown = write.markdown;
        let merged = false;
        if (write.base !== null && write.base !== doc.markdown) {
          const result = merge3(write.base, doc.markdown, write.markdown);
          if (!result.clean) return { status: "conflict" };
          markdown = result.text;
          merged = true;
        }
        state.documents.set(id, { ...doc, markdown, updatedAt: now(), updatedBy: actorRef });
        return { status: "applied", markdown, merged };
      },
    },

    items: {
      async list(publicationId) {
        return [...state.items.values()].filter((i) => i.publicationId === publicationId).map(copy);
      },
      async ensure(publication, documentId) {
        const existing = [...state.items.values()].find(
          (i) => i.publicationId === publication.id && i.documentId === documentId,
        );
        if (existing) return copy(existing);
        const row = newItem({
          id: ids.uuid(),
          publicationId: publication.id,
          workspaceId: publication.workspaceId,
          documentId,
        });
        state.items.set(row.id, row);
        return copy(row);
      },
      async insert(row) {
        if (state.items.has(row.id)) throw new Error(`Item ${row.id} exists`);
        const taken = [...state.items.values()].some(
          (i) => i.publicationId === row.publicationId && i.documentId === row.documentId,
        );
        if (taken) throw new Error(`Document ${row.documentId} already has an item`);
        state.items.set(row.id, newItem(copy(row)));
      },
      async update(id, patch, from) {
        const row = item(id);
        if (from && !from.includes(row.state)) return false;
        if (patch.state && !canMoveItem(row.state, patch.state)) return false;
        state.items.set(id, { ...row, ...copy(patch), updatedAt: now() });
        return true;
      },
      async failOpen(publicationId, error) {
        for (const row of state.items.values()) {
          if (
            row.publicationId === publicationId &&
            (openItemStates as readonly ItemState[]).includes(row.state)
          ) {
            state.items.set(row.id, {
              ...row,
              state: "failed",
              lastError: copy(error),
              updatedAt: now(),
            });
          }
        }
      },
    },

    links: {
      async publishedUrls(connectionId, exceptPublicationId) {
        const urls = new Map<string, string>();
        for (const row of state.items.values()) {
          const publication = state.publications.get(row.publicationId);
          if (
            publication &&
            publication.connectionId === connectionId &&
            publication.id !== exceptPublicationId &&
            (row.state === "published" ||
              row.state === "updated_pending" ||
              row.state === "diverged") &&
            row.externalUrl !== null &&
            !urls.has(row.documentId)
          ) {
            urls.set(row.documentId, row.externalUrl);
          }
        }
        return urls;
      },
    },

    assets: {
      async attachments(workspaceId) {
        return [...state.attachments.values()]
          .filter((a) => a.workspaceId === workspaceId)
          .map((a) => ({
            attachmentId: a.attachmentId,
            filename: a.filename,
            contentType: a.contentType,
            sha256: a.sha256,
            size: a.size,
            documentId: a.documentId,
          }));
      },
      blob: {
        async get(sha256) {
          const bytes = state.blobs.get(sha256);
          return bytes ? bytes.slice() : null;
        },
      },
      async uploaded(connectionId, sha256) {
        const upload = state.uploads.get(`${connectionId}:${sha256}`);
        return upload ? copy(upload) : null;
      },
      async recordUpload(connectionId, sha256, uploaded) {
        const key = `${connectionId}:${sha256}`;
        if (!state.uploads.has(key)) state.uploads.set(key, copy(uploaded));
      },
      ...(options.linkBase !== undefined
        ? { linkUrl: (asset: AssetRef) => `${options.linkBase}/${asset.attachmentId}` }
        : {}),
    },

    policy: { maxAttempts: 5, retryBaseMs: 1_000, ...options.policy },
    clock,
    ids,
    ...(options.random ? { random: options.random } : {}),
  };
  return host;
}
