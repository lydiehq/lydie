// Composition: what an app needs to run a window in hosted scope.
import { queries } from "@lydie/store";
import type { Store } from "@lydie/store";

import type { PutTransport } from "./attachments.ts";
import { createCollab } from "./collab/collab.ts";
import type { Collab, CollabUser } from "./collab/collab.ts";
import type { YjsPersistence } from "./collab/persistence.ts";
import { createImageProxy } from "./images.ts";
import type { ImageProxy } from "./images.ts";
import { createHostedSearch } from "./search.ts";
import type { HostedSearch } from "./search.ts";
import { createSession, hostedDatabaseName } from "./session.ts";
import type { Session, SessionState, SessionUser, WindowScope } from "./session.ts";
import { createHostedSync, toBackendStatus, withPageText } from "./sync.ts";
import type { BackendStatusShape, HostedSync, SyncStatus } from "./sync.ts";
import { createObservable } from "./types.ts";
import type {
  AppLifecycle,
  BlobPort,
  FetchLike,
  Observable,
  SecretStorage,
  UserActor,
} from "./types.ts";
import { createHostedVersions } from "./versions.ts";
import type { HostedVersions } from "./versions.ts";

export class SignInRequiredError extends Error {
  override readonly name = "SignInRequiredError";
  constructor() {
    super("Sign in to open a hosted workspace");
  }
}

export type HostedPartsOptions<R> = {
  // The window's scope, decided once at startup (`createScopePreference().choose`).
  scope: WindowScope & { kind: "hosted" };
  // The core's API origin.
  baseUrl: string;
  // The contract's `LYDIE_VERSION` (sent as `Lydie-Version`).
  version: string;
  // This app and its version (`Lydie-Client`), e.g. "web/2.0.0-alpha.12". Used when no `session`
  // is passed; a passed one already sends its own.
  client?: string;
  secrets: SecretStorage;
  // Opens the user's database in synced mode: `openWebStore` / `openNodeStore` from @lydie/store.
  openStore(options: { dbFilename: string; mode: "synced" }): Promise<Store>;
  // `createRuntime({ ...store.ports, actor, versions, blob, events, extract })` from
  // @lydie/runtime. The app decides the extractor, blob and events, so the runtime is built there.
  // `versions` is the workspace's version history on the server (doc.listVersions,
  // doc.getVersion, doc.restoreVersion).
  createRuntime(context: {
    store: Store;
    actor: UserActor;
    user: SessionUser;
    versions: HostedVersions;
  }): R;
  // Local attachment bytes (the runtime's blob port).
  blob?: BlobPort;
  // Yjs persistence for collab, e.g. `(_, store) => store.yjs`. Without it no collab pool is created
  // (Electron main: the renderer runs collab, see INTEGRATION.md).
  yjs?: (user: SessionUser, store: Store) => YjsPersistence;
  // An existing session for `baseUrl` (to share one between windows); default: a new one.
  session?: Session;
  fetch?: FetchLike;
  put?: PutTransport;
  // See `CollabOptions.lifecycle`.
  lifecycle?: AppLifecycle;
  WebSocketPolyfill?: unknown;
};

export type HostedParts<R> = {
  readonly scope: WindowScope & { kind: "hosted" };
  readonly workspaceId: string;
  readonly user: SessionUser;
  readonly session: Session;
  readonly store: Store;
  readonly runtime: R;
  readonly sync: HostedSync;
  readonly collab: Collab | null;
  // Full-text search on the server, for the pages whose bodies are not on this device.
  readonly search: HostedSearch;
  // Where a remote image in the workspace loads from: the core's image proxy.
  readonly images: ImageProxy;
  readonly status: Observable<SyncStatus>;
  // Plugs into `Backend.status` (`{ get, subscribe }` with the plugin API's `BackendStatus`).
  readonly backendStatus: {
    get(): BackendStatusShape;
    subscribe(listener: () => void): () => void;
  };
  // True once a different user signed in under this window: sync stopped, the window must reopen.
  readonly needsReopen: Observable<boolean>;
  // Connects sync. Call after the backend is built.
  start(): Promise<void>;
  close(): Promise<void>;
};

// Resolves once the document's access row has synced down: the server has the page and the
// user's level in it. Rejects when aborted.
export function whenServerHas(store: Store, docId: string, signal: AbortSignal): Promise<void> {
  return new Promise((resolve, reject) => {
    if (signal.aborted) return reject(new Error("aborted"));
    const live = store.live(queries.myAccess(docId));
    const finish = (ok: boolean) => {
      off();
      signal.removeEventListener("abort", onAbort);
      void live.close();
      if (ok) resolve();
      else reject(new Error("aborted"));
    };
    const check = () => {
      if (live.state.data[0]?.level) finish(true);
    };
    const onAbort = () => finish(false);
    const off = live.subscribe(check);
    signal.addEventListener("abort", onAbort);
    check();
  });
}

// Runs `pass` each time sync catches up, and when asked to while it is caught up. One at a time;
// what comes during a pass has one more after it, since that pass may have read too early.
function eachTimeSynced(synced: Observable<boolean>, pass: () => Promise<unknown>) {
  let was = false;
  let running = false;
  let again = false;
  let stopped = false;
  const run = () => {
    if (stopped) return;
    if (running) {
      again = true;
      return;
    }
    running = true;
    again = false;
    void pass()
      .catch(() => {})
      .finally(() => {
        running = false;
        if (again) run();
      });
  };
  const check = (now: boolean) => {
    if (now && !was) run();
    was = now;
  };
  check(synced.get());
  const off = synced.subscribe(check);
  return {
    run() {
      if (synced.get()) run();
    },
    stop() {
      stopped = true;
      off();
    },
  };
}

// Which of these documents this user may read.
export const readableDocuments =
  (store: Pick<Store, "query">) =>
  async (docIds: readonly string[]): Promise<ReadonlySet<string>> => {
    const rows = await store.query(queries.accessOf(docIds));
    return new Set(rows.filter(({ level }) => level).map(({ documentId }) => documentId));
  };

// Each time sync catches up, forgets the stored bodies of documents this user can no longer read
// (`Collab.forgetUnreadable`): a page whose access went while it was closed leaves no copy here.
export function forgetUnreadableWhenSynced(
  collab: Collab,
  synced: Observable<boolean>,
  readable: (docIds: readonly string[]) => Promise<ReadonlySet<string>>,
): () => void {
  return eachTimeSynced(synced, () => collab.forgetUnreadable(readable)).stop;
}

// Sends the text of pages that were closed before the server had it: as they close, and each time
// sync catches up.
export function pushPendingWhenSynced(collab: Collab, synced: Observable<boolean>): () => void {
  const passes = eachTimeSynced(synced, () => collab.pushPending());
  const off = collab.onLeftUnsent(() => passes.run());
  return () => {
    off();
    passes.stop();
  };
}

const COLOURS = ["#e5484d", "#f76b15", "#ffc53d", "#46a758", "#12a594", "#0090ff", "#8e4ec6"];

// A stable caret colour per user.
export function colourFor(userId: string): string {
  let hash = 0;
  for (const char of userId) hash = (hash * 31 + char.charCodeAt(0)) | 0;
  return COLOURS[Math.abs(hash) % COLOURS.length]!;
}

// Restores the session, opens the user's synced database and builds the runtime, sync engine and
// collab pool for one hosted window. Throws SignInRequiredError when nobody is signed in. An
// expired session still opens (the data is local); sync resumes after the next sign-in.
export async function createHostedBackendParts<R>(
  options: HostedPartsOptions<R>,
): Promise<HostedParts<R>> {
  const session =
    options.session ??
    createSession({
      baseUrl: options.baseUrl,
      secrets: options.secrets,
      version: options.version,
      ...(options.client ? { client: options.client } : {}),
      ...(options.fetch ? { fetch: options.fetch } : {}),
    });
  const state = options.session ? session.state.get() : await session.restore();
  if (state.status === "signed-out") throw new SignInRequiredError();
  const user = state.user;

  const store = await options.openStore({
    dbFilename: hostedDatabaseName(user.id),
    mode: "synced",
  });
  if (store.mode !== "synced") {
    await store.close();
    throw new Error("The hosted store must be opened in synced mode");
  }
  const runtime = options.createRuntime({
    store,
    actor: { type: "user", id: user.id },
    user,
    versions: createHostedVersions(session.api),
  });
  const engine = createHostedSync({
    store,
    api: session.api,
    session: session.state,
    outdated: session.outdated,
    ...(options.blob ? { blob: options.blob } : {}),
    ...(options.put ? { put: options.put } : {}),
  });
  const isSignedIn = (next: SessionState) =>
    next.status === "signed-in" && next.user.id === user.id;
  const collabUser: CollabUser = { name: user.name || user.email, color: colourFor(user.id) };
  const collab = options.yjs
    ? createCollab({
        api: session.api,
        persistence: options.yjs(user, store),
        gate: (docId, signal) => whenServerHas(store, docId, signal),
        // As this account: these documents never connect as another one.
        signedIn: {
          get: () => isSignedIn(session.state.get()),
          subscribe: (listener) => session.state.subscribe((next) => listener(isSignedIn(next))),
        },
        user: collabUser,
        ...(options.lifecycle ? { lifecycle: options.lifecycle } : {}),
        ...(options.WebSocketPolyfill ? { WebSocketPolyfill: options.WebSocketPolyfill } : {}),
      })
    : null;

  const sync: HostedSync = collab
    ? {
        ...engine,
        status: withPageText(engine.status, collab.hasUnsentText, (status) =>
          status.state === "synced" ? { ...status, state: "syncing" } : status,
        ),
      }
    : engine;

  // Of the rows alone: what this starts sends the text of pages.
  const isSynced = (status: SyncStatus) => status.state === "synced" && !status.awaitingFirstSync;
  const synced: Observable<boolean> = {
    get: () => isSynced(engine.status.get()),
    subscribe: (listener) => engine.status.subscribe((next) => listener(isSynced(next))),
  };
  const offSynced = collab
    ? [
        forgetUnreadableWhenSynced(collab, synced, readableDocuments(store)),
        pushPendingWhenSynced(collab, synced),
      ]
    : [];

  type Phase = "built" | "started" | "needsReopen" | "closed";
  let phase: Phase = "built";
  let stopping: Promise<void> | null = null;
  let closing: Promise<void> | null = null;
  const stopParts = () =>
    (stopping ??= (async () => {
      for (const off of offSynced) off();
      // First, and before anything is awaited: the session may be another account's by now, and
      // this account's queue must not go out with its token.
      const stopped = sync.stop();
      await collab?.close();
      await stopped;
    })());
  const needsReopen = createObservable(false);
  const offSession = session.state.subscribe((next) => {
    if (phase === "needsReopen" || phase === "closed") return;
    if (next.status === "signed-in" && next.user.id !== user.id) {
      phase = "needsReopen";
      needsReopen.set(true);
      void stopParts().catch(() => {});
    }
  });

  const readBackend = () => toBackendStatus(sync.status.get(), sync.rejected.get());
  let backend = readBackend();
  return {
    scope: options.scope,
    workspaceId: options.scope.workspaceId,
    user,
    session,
    store,
    runtime,
    sync,
    collab,
    search: createHostedSearch(session.api),
    images: createImageProxy(session.api, options.scope.workspaceId),
    status: sync.status,
    backendStatus: {
      get() {
        const next = readBackend();
        if (JSON.stringify(next) !== JSON.stringify(backend)) backend = next;
        return backend;
      },
      subscribe(listener) {
        const offs = [
          sync.status.subscribe(() => listener()),
          sync.rejected.subscribe(() => listener()),
        ];
        return () => offs.forEach((off) => off());
      },
    },
    needsReopen,
    async start() {
      if (phase !== "built") return;
      phase = "started";
      await sync.start();
      if (phase !== "started") return;
      // Edits from earlier sessions, also where the pages are reachable and the rows' sync is not.
      void collab?.pushPending().catch(() => {});
    },
    close() {
      if (!closing) {
        phase = "closed";
        offSession();
        closing = stopParts().finally(() => store.close());
      }
      return closing;
    },
  };
}
