import { cutText, isLydieError, LydieError } from "@lydie/contract";
import type {
  Attachment,
  DatabaseDefinition,
  InputOf,
  LydieEvent,
  OperationId,
  Operations,
  OutputOf,
  SearchHit,
} from "@lydie/contract";
import type { ViewParams } from "@lydie/contract/collection";
import type {
  Backend,
  BackendInfo,
  BackendOps,
  BackendStatus,
  LiveParams,
  LiveQueryName,
  LiveRow,
  LiveState,
  OperationOptions,
} from "@lydie/plugin-api/core";
import { LOCAL_USER_ID } from "@lydie/plugin-api/core";
import { addAttachment, BLOB_GRACE_MS, scheduleBlobCollection, uuid } from "@lydie/runtime";
import type { Blob as BlobPort, Events, Runtime } from "@lydie/runtime";
import { liveDefinition, queries, queryDefinition } from "@lydie/store";
import type { LiveQuery, Store, StoreQuery } from "@lydie/store";

import { liveView, viewItems } from "./databases.ts";
import type { PropertyIndex } from "./databases.ts";
import { createLiveRegistry, liveKey, stabilize } from "./live-registry.ts";
import {
  OPTIMISTIC_OPS,
  patcherFor,
  pendingHistory,
  recordedLabel,
  viewPatcher,
} from "./optimistic.ts";
import type { PatchContext, Patcher } from "./optimistic.ts";

// Store-backed queries other than database views need no context.
const noContext: PatchContext = { properties: () => null };
import type { LiveSource } from "./live-registry.ts";

export type LocalBackendOptions = {
  store: Store;
  runtime: Runtime<Operations>;
  // `userId`: the account the runtime acts as.
  info: Omit<BackendInfo, "mode" | "userId"> &
    ({ mode?: "local" } | { mode: "synced"; userId: string });
  // Where attachment bytes live (the runtime's blob port). Without it attachments cannot be added.
  blob?: BlobPort;
  // Domain events published after commit (see `createEventHub`); re-runs queries the store cannot
  // watch by itself (the trash list). Without it they re-run after this backend's own mutations.
  events?: EventHub;
  // An address for bytes on this device, which only a page can make (`page.ts` gives it).
  objectUrl?: (data: Uint8Array, contentType: string) => string;
  lingerMs?: number;
  // Replaces the store's status, e.g. a hosted window's sync status (`@lydie/sync`'s
  // `parts.backendStatus`).
  status?: {
    get: () => BackendStatus;
    subscribe: (listener: () => void) => () => void;
    dismissRejected?: (operationIds?: readonly string[]) => void;
  };
  // Hosted mode: a URL for attachment bytes that are not on this device yet.
  resolveRemoteUrl?: (attachmentId: string) => Promise<string | null>;
  // Hosted mode: the image proxy's URL for a remote image (`Backend.attachments.remoteImageUrl`).
  resolveRemoteImage?: (url: string) => Promise<string | null>;
  // Hosted mode: full-text search on the server. A device has every page's title but only the
  // bodies of pages opened here, so `doc.search` adds the server's hits after its own.
  remoteSearch?: (
    input: { workspaceId: string; query: string; limit: number },
    signal?: AbortSignal,
  ) => Promise<readonly SearchHit[]>;
};

// The in-process backend has two extras the transport needs.
export type LocalBackend = Backend & {
  readAttachment(id: string): Promise<{ data: Uint8Array; contentType: string } | null>;
  // Where to fetch bytes that are not local (hosted mode), or null.
  remoteAttachmentUrl(id: string): Promise<string | null>;
  // Called by the transport so remote subscribers see the same history state.
  readonly runtime: Runtime<Operations>;
  // Resolves once every operation and layout save started so far has finished (the browser hands
  // its workspace to another tab only then).
  settled(): Promise<void>;
};

// Fans out the runtime's events port to listeners: pass `hub.port` as `createRuntime({ events })`.
export type EventHub = {
  port: Events;
  subscribe(listener: (events: readonly LydieEvent[]) => void): () => void;
};

export function createEventHub(next?: Events): EventHub {
  const listeners = new Set<(events: readonly LydieEvent[]) => void>();
  return {
    port: {
      async publish(events) {
        for (const listener of [...listeners]) listener(events);
        await next?.publish(events);
      },
    },
    subscribe(listener) {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
  };
}

function toExecuteOptions(options: OperationOptions | undefined) {
  if (!options) return undefined;
  const out: Record<string, unknown> = {};
  for (const key of ["scope", "coalesce", "history", "sessionId", "label", "onProgress"] as const) {
    if (options[key] !== undefined) out[key] = options[key];
  }
  return out;
}

// `ops.doc.move(input, options)` over any `execute`.
export function opsProxy(
  execute: (id: string, input: unknown, options?: OperationOptions) => Promise<unknown>,
): BackendOps {
  const namespaces = new Map<string, object>();
  return new Proxy({} as BackendOps, {
    get(_, ns) {
      if (typeof ns !== "string") return undefined;
      let proxy = namespaces.get(ns);
      if (!proxy) {
        proxy = new Proxy(
          {},
          {
            get: (_t, method) =>
              typeof method === "string"
                ? (input: unknown, options?: OperationOptions) =>
                    execute(`${ns}.${method}`, input, options)
                : undefined,
          },
        );
        namespaces.set(ns, proxy);
      }
      return proxy;
    },
  });
}

// The hosted space filter of the tree queries, only when given (`teamspaceId: null` is a filter).
const spaceOf = (p: { teamspaceId?: string | null; privateOwnerId?: string }) => ({
  ...(p.teamspaceId !== undefined ? { teamspaceId: p.teamspaceId } : {}),
  ...(p.privateOwnerId !== undefined ? { privateOwnerId: p.privateOwnerId } : {}),
});

type StoreBacked = { [N in LiveQueryName]?: (params: LiveParams<N>) => StoreQuery<LiveRow<N>> };

const storeQueries: StoreBacked = {
  "doc.children": (p) =>
    queries.children(p.workspaceId, p.parentId, {
      includeDeleted: p.includeDeleted ?? false,
      ...spaceOf(p),
    }),
  "doc.tree": (p) =>
    queries.listTree(p.workspaceId, {
      ...(p.rootId ? { rootId: p.rootId } : {}),
      ...(p.includeDeleted ? { includeDeleted: true } : {}),
      ...(p.expanded ? { expanded: p.expanded } : {}),
      ...spaceOf(p),
    }),
  "doc.firstChildren": (p) =>
    queries.firstChildren(p.workspaceId, p.parentId, {
      limit: p.limit,
      ...(p.space ? { space: p.space } : {}),
    }),
  "doc.byId": (p) => queries.documentsById(p.ids),
  "doc.paths": (p) => queries.paths(p.ids),
  "doc.get": (p) => queries.getDoc(p.id, { includeBody: p.includeBody ?? false }),
  "doc.ancestors": (p) => queries.ancestors(p.id),
  "doc.recent": (p) =>
    queries.recent(p.workspaceId, p.limit === undefined ? {} : { limit: p.limit }),
  "doc.search": (p) =>
    queries.search(p.workspaceId, p.text, p.limit === undefined ? {} : { limit: p.limit }),
  "doc.withValue": (p) => queries.pagesWithValue(p.workspaceId, p.key, p.value),
  "doc.backlinks": (p) => queries.backlinks(p.id, p.limit === undefined ? {} : { limit: p.limit }),
  // With the targets' page icons, which editors draw on wiki links (`target.icon`).
  "doc.links": (p) => queries.outgoingLinks(p.id),
  "doc.blockBacklinks": (p) => queries.blockBacklinks(p.id, p.blockId),
  "doc.unresolvedLinks": (p) => queries.unresolvedLinks(p.workspaceId),
  "doc.unlinkedMentions": (p) =>
    queries.unlinkedMentions(
      p.workspaceId,
      p.targetId,
      p.phrases,
      p.limit === undefined ? {} : { limit: p.limit },
    ),
  "attachment.list": (p) =>
    queries.attachments(p.workspaceId, {
      ...(p.documentId ? { documentId: p.documentId } : {}),
      ...(p.includeDeleted ? { includeDeleted: true } : {}),
    }),
  "thread.list": (p) => queries.threads(p.documentId),
  "favorite.list": (p) => queries.favorites(p.workspaceId),
  "database.list": (p) => queries.databases(p.workspaceId),
  "database.properties": (p) => queries.databaseProperties(p.databaseId),
  "database.templates": (p) => queries.databaseTemplates(p.databaseId),
  "workspace.get": (p) => queries.workspace(p.workspaceId),
  "workspace.members": (p) => queries.workspaceMembers(p.workspaceId),
  "workspace.teamspaces": (p) => queries.teamspaces(p.workspaceId),
  "teamspace.members": (p) => queries.teamspaceMembers(p.teamspaceId),
  "teamspace.memberships": (p) => queries.teamspaceMemberships(p.workspaceId, p.userId),
  "doc.access": (p) => queries.myAccess(p.id),
  "doc.accessOf": (p) => queries.accessOf(p.ids),
  "doc.grants": (p) => queries.grants(p.id),
  "doc.publicAccess": (p) => queries.publicAccess(p.id),
  "workspace.publicPages": (p) => queries.publicPages(p.workspaceId),
};

export function createLocalBackend(options: LocalBackendOptions): LocalBackend {
  const { store, runtime } = options;
  const info: BackendInfo =
    options.info.mode === "synced"
      ? options.info
      : { ...options.info, mode: "local", userId: LOCAL_USER_ID };
  const viewParams = (params: LiveParams<"database.view">): ViewParams => ({
    ...params,
    me: info.userId,
  });
  const registry = createLiveRegistry({
    ...(options.lingerMs !== undefined ? { lingerMs: options.lingerMs } : {}),
  });
  // Re-runs of queries that are not store-watchable: with the events of a commit, or null after
  // this backend's own mutation when there is no event hub.
  const changed = new Set<(events: readonly LydieEvent[] | null) => void>();
  const signalChange = (events: readonly LydieEvent[] | null = null) => {
    for (const listener of [...changed]) listener(events);
  };
  const offEvents = options.events?.subscribe(signalChange);
  const blobCollection = collectReleasedBlobs(options, info.mode);

  // Optimistic paint: renames and moves patch the cached results of the live queries that show
  // them before the database round trip (a worker hop and a re-query on the web). The patch goes once
  // the store has read what the operation wrote, or at once when it fails.
  type Settle = (ok: boolean) => void;
  type Optimist = (op: string, input: unknown) => Settle | null;
  const optimists = new Set<Optimist>();
  // Operations not yet committed. Undo waits for them: the UI already shows their result, so a
  // quick Cmd+Z means "undo that", not the step before it.
  const inflight = new Set<Promise<void>>();
  const history = pendingHistory(runtime.history);
  const settled = async () => {
    while (inflight.size > 0) await Promise.all([...inflight]);
  };
  const optimistic = (op: string, input: unknown): Settle => {
    const settles = [...optimists].flatMap((optimist) => optimist(op, input) ?? []);
    return (ok) => {
      for (const settlePatch of settles) settlePatch(ok);
    };
  };

  const execute = async (id: string, input: unknown, opOptions?: OperationOptions) => {
    if (!(id in runtime.registry)) {
      throw new LydieError("unknown_operation", `Unknown operation: ${id}`);
    }
    // A new document gets its id here, so its optimistic row is the row that arrives.
    if (id === "doc.create" && input && typeof input === "object" && !("id" in input)) {
      input = { ...input, id: uuid() };
    }
    const settlePatches = OPTIMISTIC_OPS.has(id) ? optimistic(id, input) : null;
    const recorded = recordedLabel(id, opOptions);
    const endPending = recorded ? history.begin(opOptions?.scope ?? "default", recorded) : null;
    let result: unknown;
    let settle!: () => void;
    const running = new Promise<void>((resolve) => (settle = resolve));
    inflight.add(running);
    try {
      result = await runtime.execute(
        id as OperationId,
        input as never,
        toExecuteOptions(opOptions),
      );
    } catch (error) {
      settlePatches?.(false);
      throw error;
    } finally {
      inflight.delete(running);
      settle();
      endPending?.();
    }
    settlePatches?.(true);
    if (!options.events && runtime.registry[id as OperationId].kind === "mutation") signalChange();
    return result;
  };

  const storeSource =
    <T>(
      query: StoreQuery<T> | (() => LiveQuery<T>),
      patcher?: Patcher<T>,
      watch?: { throttleMs?: number },
    ): LiveSource<T> =>
    (emit) => {
      const live = typeof query === "function" ? query() : store.live(query, watch);
      type Patch = { op: string; input: unknown };
      // On top of every state of the store, oldest first, until it has read what they wrote: a read
      // from before a write can arrive after it.
      let patches: readonly Patch[] = [];
      let shown: LiveState<T> | null = null;
      let stopped = false;
      const show = () => {
        const real = live.state;
        if (stopped || real.isLoading) return;
        let data = real.data;
        for (const { op, input } of patches) data = patcher?.(data, op, input) ?? data;
        // The store hands out a new state object per emission even when nothing changed.
        if (shown && shown.data === data && shown.error === real.error) return;
        shown = data === real.data ? real : { ...real, data };
        emit(shown);
      };
      const off = live.subscribe(show);
      const optimist: Optimist | null = patcher
        ? (op, input) => {
            const base = shown ?? live.state;
            if (!base.isLoading && !patcher(base.data, op, input)) return null;
            const patch: Patch = { op, input };
            patches = [...patches, patch];
            show();
            const drop = () => {
              patches = patches.filter((p) => p !== patch);
              show();
            };
            return (ok) => (ok ? live.refresh(drop) : drop());
          }
        : null;
      if (optimist) optimists.add(optimist);
      return () => {
        stopped = true;
        if (optimist) optimists.delete(optimist);
        off();
        void live.close();
      };
    };

  // The trash is a contract query, not a store query: run it and re-run it when something goes
  // into it, comes out, or an item in it changes (not after every save).
  const trashSource =
    (params: LiveParams<"trash.list">): LiveSource<LiveRow<"trash.list">> =>
    (emit) => {
      let state: LiveState<LiveRow<"trash.list">> = { data: [], isLoading: true, error: undefined };
      let stopped = false;
      let running = false;
      let again = false;
      const onChange = (events: readonly LydieEvent[] | null) => {
        if (events && !events.some((e) => touchesTrash(e, params.workspaceId, state.data))) return;
        void run();
      };
      const run = async () => {
        if (running) {
          again = true;
          return;
        }
        running = true;
        try {
          const { items } = await runtime.ops.trash.list({
            workspaceId: params.workspaceId,
            ...(params.limit ? { limit: params.limit } : {}),
          });
          const data = stabilize(state.data, items, (row) => `${row.kind}:${row.id}`);
          if (!stopped && (data !== state.data || state.isLoading || state.error)) {
            state = { data, isLoading: false, error: undefined };
            emit(state);
          }
        } catch (error) {
          if (!stopped) {
            state = { ...state, isLoading: false, error: toError(error) };
            emit(state);
          }
        } finally {
          running = false;
          if (again && !stopped) {
            again = false;
            void run();
          }
        }
      };
      changed.add(onChange);
      void run();
      return () => {
        stopped = true;
        changed.delete(onChange);
      };
    };

  // Hosted: the device's hits at once, the server's added when they come.
  const searchSource =
    (params: LiveParams<"doc.search">): LiveSource<SearchHit> =>
    (emit) => {
      const limit = params.limit ?? 20;
      let local: LiveState<SearchHit> | null = null;
      let remote: readonly SearchHit[] | null = null;
      let stopped = false;
      let latest = 0;
      const publish = async () => {
        const base = local;
        if (!base) return;
        if (!remote || base.isLoading || base.error) return emit(base);
        const mine = ++latest;
        const data = await withRemoteHits(store, params.workspaceId, base.data, remote, limit);
        if (!stopped && mine === latest) emit({ ...base, data });
      };
      const offLocal = storeSource(
        storeQueries["doc.search"]!(params),
        patcherFor("doc.search", params, noContext) as Patcher<SearchHit> | undefined,
        throttleFor("doc.search"),
      )((state) => {
        local = state;
        void publish();
      });
      const controller = new AbortController();
      const query = cutText(params.text.trim(), 500);
      // Every keystroke settles into a query of its own and closes the one before: waiting a
      // moment sends only the one the person stopped at.
      const timer =
        options.remoteSearch && query
          ? setTimeout(() => {
              options.remoteSearch!(
                { workspaceId: params.workspaceId, query, limit },
                controller.signal,
              ).then(
                (hits) => {
                  if (stopped) return;
                  remote = hits;
                  void publish();
                },
                // Offline or refused: the device's own hits stand.
                () => {},
              );
            }, REMOTE_SEARCH_DELAY_MS)
          : undefined;
      return () => {
        stopped = true;
        clearTimeout(timer);
        controller.abort();
        offLocal();
      };
    };

  const backend: LocalBackend = {
    info,
    runtime,
    settled,
    ops: opsProxy(execute),
    newId: uuid,
    execute: execute as Backend["execute"],
    async transaction(label, fn, opOptions) {
      const endPending =
        opOptions?.history === false ? null : history.begin(opOptions?.scope ?? "default", label);
      let settle!: () => void;
      const running = new Promise<void>((resolve) => (settle = resolve));
      inflight.add(running);
      let result;
      try {
        result = await runtime.transaction(
          label,
          (txOps) =>
            fn(
              opsProxy((id, input) => {
                const [ns, method] = id.split(".") as [string, string];
                const group = (txOps as unknown as Record<string, Record<string, unknown>>)[ns];
                const call = group?.[method];
                if (typeof call !== "function") {
                  throw new LydieError("unknown_operation", `Unknown operation: ${id}`);
                }
                return (call as (input: unknown) => Promise<unknown>)(input);
              }),
            ),
          toExecuteOptions(opOptions),
        );
      } finally {
        inflight.delete(running);
        settle();
        endPending?.();
      }
      if (!options.events) signalChange();
      return result;
    },
    live<N extends LiveQueryName>(name: N, params: LiveParams<N>) {
      return registry.get(
        liveKey(name, params),
        () => {
          if (name === "trash.list") {
            return trashSource(params as LiveParams<"trash.list">) as unknown as LiveSource<
              LiveRow<N>
            >;
          }
          if (name === "database.get") {
            const { id } = params as LiveParams<"database.get">;
            return storeSource(
              () => liveDefinition(store, id),
              patcherFor(name, params, noContext) as Patcher<DatabaseDefinition>,
            ) as unknown as LiveSource<LiveRow<N>>;
          }
          if (name === "doc.search" && options.remoteSearch) {
            return searchSource(params as LiveParams<"doc.search">) as unknown as LiveSource<
              LiveRow<N>
            >;
          }
          if (name === "database.view") {
            const p = viewParams(params as LiveParams<"database.view">);
            const index: PropertyIndex = { byId: new Map() };
            return storeSource(
              () => liveView(store, p, index),
              viewPatcher(p, { properties: () => [...index.byId.values()] }),
            ) as unknown as LiveSource<LiveRow<N>>;
          }
          const build = storeQueries[name] as
            ((p: LiveParams<N>) => StoreQuery<LiveRow<N>>) | undefined;
          if (!build) throw new LydieError("invalid_input", `Unknown live query: ${name}`);
          return storeSource(
            build(params),
            patcherFor(name, params, noContext) as Patcher<LiveRow<N>> | undefined,
            throttleFor(name),
          );
        },
        lingerFor(name, options.lingerMs),
      );
    },
    async query<N extends LiveQueryName>(name: N, params: LiveParams<N>) {
      if (name === "trash.list") {
        const p = params as LiveParams<"trash.list">;
        const { items } = await runtime.ops.trash.list({
          workspaceId: p.workspaceId,
          ...(p.limit ? { limit: p.limit } : {}),
        });
        return items as unknown as readonly LiveRow<N>[];
      }
      if (name === "database.get") {
        const { id } = params as LiveParams<"database.get">;
        return (await queryDefinition(store, id)) as unknown as readonly LiveRow<N>[];
      }
      if (name === "doc.search" && options.remoteSearch) {
        const p = params as LiveParams<"doc.search">;
        const limit = p.limit ?? 20;
        const query = cutText(p.text.trim(), 500);
        const [local, remote] = await Promise.all([
          store.query(storeQueries["doc.search"]!(p)),
          query
            ? options
                .remoteSearch(
                  { workspaceId: p.workspaceId, query, limit },
                  AbortSignal.timeout(ONE_SHOT_SEARCH_TIMEOUT_MS),
                )
                .catch(() => [])
            : [],
        ]);
        return (await withRemoteHits(
          store,
          p.workspaceId,
          local,
          remote,
          limit,
        )) as unknown as readonly LiveRow<N>[];
      }
      if (name === "database.view") {
        const result = await store.queryView(viewParams(params as LiveParams<"database.view">));
        return viewItems(result) as unknown as readonly LiveRow<N>[];
      }
      const build = storeQueries[name] as
        ((p: LiveParams<N>) => StoreQuery<LiveRow<N>>) | undefined;
      if (!build) throw new LydieError("invalid_input", `Unknown query: ${name}`);
      return store.query(build(params));
    },
    history: {
      undo: async (scope) => {
        await settled();
        const done = await runtime.history.undo(scope);
        if (!options.events) signalChange();
        return done;
      },
      redo: async (scope) => {
        await settled();
        const done = await runtime.history.redo(scope);
        if (!options.events) signalChange();
        return done;
      },
      canUndo: (scope) => history.state(scope).canUndo,
      canRedo: (scope) => history.state(scope).canRedo,
      state: (scope) => history.state(scope),
      subscribe: (listener) => history.subscribe(listener),
    },
    status: options.status
      ? {
          get: () => options.status!.get(),
          subscribe: (listener) => options.status!.subscribe(listener),
          ...(options.status.dismissRejected
            ? {
                dismissRejected: (ids?: readonly string[]) => options.status!.dismissRejected!(ids),
              }
            : {}),
        }
      : {
          get: (): BackendStatus => store.status.get(),
          subscribe: (listener) => store.status.subscribe(() => listener()),
        },
    attachments: {
      async add(input, opOptions) {
        if (!options.blob) throw new LydieError("internal", "Attachments are not available here");
        return addAttachment(runtime, options.blob, input, toExecuteOptions(opOptions));
      },
      async url(id) {
        const found = await backend.readAttachment(id);
        if (!found) return backend.remoteAttachmentUrl(id);
        if (!options.objectUrl) throw new LydieError("internal", "There is no page to show it in");
        return options.objectUrl(found.data, found.contentType);
      },
      async read(id) {
        return (await backend.readAttachment(id))?.data ?? null;
      },
      ...(options.resolveRemoteImage ? { remoteImageUrl: options.resolveRemoteImage } : {}),
    },
    remoteAttachmentUrl: async (id) =>
      options.resolveRemoteUrl ? options.resolveRemoteUrl(id) : null,
    async readAttachment(id) {
      if (!options.blob) return null;
      let attachment: Attachment;
      try {
        attachment = await runtime.ops.attachment.get({ id });
      } catch (error) {
        if (isLydieError(error) && error.code === "not_found") return null;
        throw error;
      }
      const data = await options.blob.get(attachment.sha256);
      return data ? { data, contentType: attachment.contentType } : null;
    },
    layouts: {
      load: (id) => store.layouts.load(id),
      save: (id, layout) => {
        const saving = store.layouts.save(id, layout);
        const done = saving.then(
          () => {},
          () => {},
        );
        inflight.add(done);
        void done.then(() => inflight.delete(done));
        return saving;
      },
    },
    pendingReads: () => registry.loading(),
    async close() {
      offEvents?.();
      await blobCollection?.stop();
      changed.clear();
      registry.close();
    },
  };
  return backend;
}

// Deletes attachment bytes this database released (`attachment.purged` with `bytesRemoved`) once
// no row has used them for the grace period (see `collectBlobs`). Only those keys: the blob store
// may be shared with databases this one cannot see (the browser's attachments folder holds the
// bytes of every local and synced database), so "not referenced here" does not mean unused.
// Released keys are remembered in memory, so bytes released just before a reload stay. A synced
// database leaves its bytes to the server and the sync peer.
function collectReleasedBlobs(
  options: LocalBackendOptions,
  mode: BackendInfo["mode"],
): { stop(): Promise<void> } | null {
  const { blob, events, store } = options;
  if (mode !== "local" || !blob?.list || !events) return null;
  const released = new Map<string, number>();
  let gc: ReturnType<typeof scheduleBlobCollection> | null = null;
  const off = events.subscribe((batch) => {
    for (const event of batch) {
      if (event.type !== "attachment.purged") continue;
      const data = event.data as { sha256: string; bytesRemoved: boolean };
      if (data.bytesRemoved) released.set(data.sha256, Date.now());
    }
    if (released.size === 0 || gc) return;
    gc = scheduleBlobCollection(
      { db: store.ports.db, blob },
      {
        keys: () => {
          const cutoff = Date.now() - BLOB_GRACE_MS;
          return [...released].filter(([, at]) => at <= cutoff).map(([key]) => key);
        },
        onResult: (result) => {
          for (const key of [...result.deleted, ...result.referenced]) released.delete(key);
        },
      },
    );
  });
  return {
    async stop() {
      off();
      await gc?.stop();
    },
  };
}

const REMOTE_SEARCH_DELAY_MS = 200;
const ONE_SHOT_SEARCH_TIMEOUT_MS = 3000;

// The device's hits, then the server's for pages it did not find (their text is not here, or
// changed elsewhere), as this device knows them: pages trashed here or not synced down yet are
// left out, and the title is the one shown everywhere else. Each side keeps its own order: their
// scores are on different scales. Only the sign means the same on both: a real match is below zero,
// a title that only looks like the query (the typo fallback) is not, and comes after.
async function withRemoteHits(
  store: Pick<Store, "query">,
  workspaceId: string,
  local: readonly SearchHit[],
  remote: readonly SearchHit[],
  limit: number,
): Promise<SearchHit[]> {
  const seen = new Set(local.map((hit) => hit.id));
  const added: SearchHit[] = [];
  for (const hit of remote) {
    if (seen.has(hit.id)) continue;
    seen.add(hit.id);
    const [row] = await store.query(queries.getDoc(hit.id, { includeBody: false }));
    const doc = row?.document;
    if (!doc || doc.deletedAt || doc.workspaceId !== workspaceId) continue;
    added.push({ ...hit, title: doc.title });
  }
  const hits = [...local, ...added];
  return [...hits.filter((hit) => hit.score < 0), ...hits.filter((hit) => hit.score >= 0)].slice(
    0,
    limit,
  );
}

// Windows of a database view come and go as a list scrolls; each live one re-runs on every
// change, so they linger briefly instead of the registry's 10 s. A search lingers not at all:
// each settled query text is a live query of its own, and nobody comes back to an old one.
export const VIEW_LINGER_MS = 1000;

export function lingerFor(name: string, lingerMs: number | undefined): { lingerMs?: number } {
  if (name === "doc.search") return { lingerMs: 0 };
  if (name !== "database.view") return {};
  return { lingerMs: Math.min(lingerMs ?? VIEW_LINGER_MS, VIEW_LINGER_MS) };
}

// Queries that read across the workspace (full text, every link, the newest pages) and change
// with almost every save: while someone types they re-run at most once per window. The first
// change after a quiet window still re-runs at once (see @lydie/store's coalesce.ts).
export const HEAVY_THROTTLE_MS = 1500;

const HEAVY: ReadonlySet<string> = new Set([
  "doc.search",
  "doc.unlinkedMentions",
  "doc.unresolvedLinks",
  "doc.recent",
]);

export function throttleFor(name: string): { throttleMs?: number } {
  return HEAVY.has(name) ? { throttleMs: HEAVY_THROTTLE_MS } : {};
}

const TRASH_EVENTS: ReadonlySet<string> = new Set([
  "doc.deleted",
  "doc.restored",
  "doc.purged",
  "attachment.deleted",
  "attachment.restored",
  "attachment.purged",
]);

// Whether an event can change a workspace's trash list: something went in or out, or an item
// in it was renamed or moved.
export function touchesTrash(
  event: LydieEvent,
  workspaceId: string,
  items: readonly { id: string }[],
): boolean {
  if (event.workspaceId !== workspaceId) return false;
  if (TRASH_EVENTS.has(event.type)) return true;
  const id = (event.data as { id?: unknown }).id;
  return typeof id === "string" && items.some((item) => item.id === id);
}

export function toError(error: unknown): Error {
  return error instanceof Error ? error : new Error(String(error));
}

// Re-exported for implementers that need the result types.
export type { InputOf, OutputOf };
