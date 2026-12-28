import {
  createEventHub,
  createLocalBackend,
  handledOperations,
  markdownExtract,
} from "@lydie/app/backend";
import type { LocalBackend } from "@lydie/app/backend";
import { appUrl, belowBase } from "@lydie/app/url";
// A browser window (and the desktop app's renderer only if it had no services, which it always
// has): this browser's workspace is a folder in OPFS kept by the file bridge in the page
// (`local-folder.ts`), a hosted one the synced database; both databases run in PowerSync's worker.
// `early.ts` has usually started the single-tab lock and the database before this chunk loaded.
import { writeFolderFrom } from "@lydie/bridge-fs/browser";
import type { VaultFiles } from "@lydie/bridge-fs/browser";
import { gettingStartedId, LYDIE_VERSION } from "@lydie/contract";
import type { Operations } from "@lydie/contract";
import type { Platform } from "@lydie/platform";
import type { Backend, HostServices } from "@lydie/plugin-api";
import type { LocalWorkspaceSummary, WorkspaceScope } from "@lydie/plugin-api/hosted";
import { createRuntime, uuid } from "@lydie/runtime";
import type { Blob as BlobPort } from "@lydie/runtime";
import { createMemoryPorts } from "@lydie/runtime/memory";
import {
  deleteWebDatabaseFiles,
  openWebStore,
  readWebDatabaseFiles,
  WASQLiteVFS,
} from "@lydie/store/web";
import type { WebStore } from "@lydie/store/web";
import {
  createScopePreference,
  createSession,
  forgetSignedOutUsers,
  hasUnsyncedChanges,
  hostedDatabaseName,
} from "@lydie/sync";
import type { Session } from "@lydie/sync";

import { afterIndex, blobAfterIndex } from "./after-index.ts";
import { ABOUT } from "./compose.ts";
import type { ComposeOptions, Composition } from "./compose.ts";
import {
  BENCH_WORKSPACE,
  DISCARDED_KEY,
  discardedDatabases,
  existingLocalWorkspace,
  FIRST_DB,
  folderIndexName,
  holdLocalLock,
  openUnderLock,
  takeEarly,
  WORKSPACE_KEY,
} from "./early.ts";
import type { WorkspaceRecord } from "./early.ts";
import { browserExports } from "./exports.ts";
import {
  apiUrl,
  cachedWorkspaceId,
  cachedWorkspaceSlug,
  collabApi,
  completeProviderReturn,
  createAccount,
  createHandoff,
  localKv,
  rememberWorkspaceNames,
  WEB_CLIENT,
  webBase,
} from "./hosted.ts";
import type { ProviderReturn } from "./hosted.ts";
import { restrictImages } from "./image-policy.ts";
import {
  deleteFolder,
  moveIntoFolder,
  openMemoryFolder,
  openOpfsFolder,
  opfsRoot,
} from "./local-folder.ts";
import type { FolderOptions, LocalFolder } from "./local-folder.ts";
import { createWebPlatform } from "./platform.ts";
import { opensLastWorkspace } from "./routes.ts";
import { decideScope, linkedScope } from "./scope.ts";
import { warmBodies } from "./warm-bodies.ts";
import { takeWelcome } from "./welcome.ts";

// Folders of workspaces moved to the cloud (by workspace id), deleted at a later start.
const DISCARDED_FOLDERS_KEY = "lydie:local-discarded-folders";

function readList(key: string): string[] {
  try {
    return JSON.parse(localStorage.getItem(key) ?? "[]") as string[];
  } catch {
    return [];
  }
}

function discardDatabase(name: string) {
  localStorage.setItem(
    DISCARDED_KEY,
    JSON.stringify([...new Set([...discardedDatabases(), name])]),
  );
}

// Forgets this browser's workspace: the next local window makes a new one, in a new folder.
function discardLocalWorkspace() {
  const record = existingLocalWorkspace();
  if (!record) return;
  if (record.folder) {
    discardDatabase(folderIndexName(record.id));
    localStorage.setItem(
      DISCARDED_FOLDERS_KEY,
      JSON.stringify([...new Set([...readList(DISCARDED_FOLDERS_KEY), record.id])]),
    );
  }
  if (!record.folder || record.db) discardDatabase(record.db ?? FIRST_DB);
  localStorage.removeItem(WORKSPACE_KEY);
}

// What the editors hold is saved (`pagehide`) and every operation and layout save has landed.
async function savePage(backend: LocalBackend) {
  window.dispatchEvent(new Event("pagehide"));
  await new Promise((resolve) => setTimeout(resolve, 0));
  await backend.settled();
  await backend.close();
}

// Best effort: a database another tab still shows stays until a later start.
async function deleteDiscardedDatabases(current: string): Promise<void> {
  const names = discardedDatabases().filter((name) => name !== current);
  const folders = readList(DISCARDED_FOLDERS_KEY);
  if (names.length === 0 && folders.length === 0) return;
  const left: string[] = [];
  for (const name of names) {
    await deleteWebDatabaseFiles(name).catch(() => left.push(name));
  }
  if (left.length > 0) localStorage.setItem(DISCARDED_KEY, JSON.stringify(left));
  else localStorage.removeItem(DISCARDED_KEY);
  const root = folders.length ? await opfsRoot() : null;
  if (root) for (const id of folders) await deleteFolder(root, id);
  localStorage.removeItem(DISCARDED_FOLDERS_KEY);
}

// Removes the synced copy of accounts signed out in this browser, unless it holds changes the
// server does not have. One tab at a time; a copy another tab still has open waits for a later start.
async function forgetSignedOutAccounts(currentUserId: string | null): Promise<void> {
  const run = () =>
    forgetSignedOutUsers({
      kv: localKv,
      currentUserId,
      async unsynced(userId) {
        const name = hostedDatabaseName(userId);
        if (!(await readWebDatabaseFiles(name)).database) return false;
        const store = await openWebStore({ dbFilename: name, mode: "synced" });
        try {
          return await hasUnsyncedChanges(store, store.yjs);
        } finally {
          await store.close();
        }
      },
      remove: (userId) => deleteWebDatabaseFiles(hostedDatabaseName(userId)),
    });
  if (!navigator.locks) return void (await run());
  await navigator.locks.request("lydie:forget-signed-out", { ifAvailable: true }, (lock) =>
    lock ? run() : undefined,
  );
}

// This browser's workspace as the workspace menu lists it, read when asked: from a window of
// another workspace too, which cannot read its database.
function browserWorkspace(current: boolean): LocalWorkspaceSummary | null {
  const record = existingLocalWorkspace();
  return record ? { id: record.id, name: record.name, kind: "browser", current } : null;
}

// Keeps the record's name the row's, for `browserWorkspace` in other windows.
function mirrorWorkspaceName(backend: Backend): void {
  const live = backend.live("workspace.get", { workspaceId: backend.info.workspaceId });
  live.subscribe(() => {
    const name = live.getSnapshot().data[0]?.name;
    const record = existingLocalWorkspace();
    if (!name || !record || record.id !== backend.info.workspaceId || record.name === name) return;
    localStorage.setItem(WORKSPACE_KEY, JSON.stringify({ ...record, name }));
  });
}

function localWorkspace(): WorkspaceRecord & { created: boolean } {
  const existing = existingLocalWorkspace();
  if (existing) return { ...existing, created: false };
  const record: WorkspaceRecord = { id: uuid(), name: "My notes", folder: true };
  localStorage.setItem(WORKSPACE_KEY, JSON.stringify(record));
  return { ...record, created: true };
}

function saveWorkspace(record: WorkspaceRecord) {
  const { id, name, db, folder } = record;
  localStorage.setItem(
    WORKSPACE_KEY,
    JSON.stringify({ id, name, ...(db ? { db } : {}), ...(folder ? { folder } : {}) }),
  );
}

// The layout keys a database may hold for this browser's windows (`startApp`).
const layoutsOf = (workspaceId: string) => [`window:${workspaceId}:main`];

// This browser's workspace as a folder: in OPFS (moved there from its database first if it still
// lived in one), or in memory where OPFS is missing.
async function openBrowserFolder(
  workspace: WorkspaceRecord,
  options: FolderOptions & {
    early: ReturnType<typeof takeEarly>["store"];
    benchmark: boolean;
    onProgress: (label: string) => void;
  },
): Promise<LocalFolder> {
  const root = await opfsRoot();
  if (!root) return openMemoryFolder({ ...options, gettingStarted: "browser" });
  const early = (name: string) =>
    options.early?.dbFilename === name ? options.early.opening : null;
  if (!workspace.folder && !options.benchmark) {
    const oldName = workspace.db ?? FIRST_DB;
    const old = await (early(oldName) ?? openWebStore({ dbFilename: oldName }));
    const blob = await createBrowserBlob();
    options.onProgress("Moving your notes into a folder");
    const t0 = performance.now();
    let moved: LocalFolder;
    try {
      moved = await moveIntoFolder(root, {
        ...options,
        old,
        oldName,
        blob,
        layouts: layoutsOf(workspace.id),
      });
    } catch (error) {
      // Closed, so that the copy the app offers can read its files.
      await old.close().catch(() => {});
      throw error;
    }
    performance.measure("lydie:move-into-folder", { start: t0 });
    // From here the folder is the workspace; the database is deleted at a later start.
    saveWorkspace({ ...workspace, db: oldName, folder: true });
    await old.close().catch(() => {});
    return moved;
  }
  if (workspace.db) {
    discardDatabase(workspace.db);
    saveWorkspace({ ...workspace, db: undefined });
  }
  return openOpfsFolder(root, {
    ...options,
    store: early(folderIndexName(workspace.id)),
    ...(options.benchmark ? { fill: seedBenchmark(workspace.id, options.onProgress) } : {}),
  });
}

// `?seed=large`: the seeded workspace, written into the empty folder before it is indexed.
function seedBenchmark(workspaceId: string, onProgress: (label: string) => void) {
  return async (files: VaultFiles, versionFiles: VaultFiles) => {
    onProgress("Seeding 15,000 documents");
    const { seedWorkspace } = await import("../../../scripts/seed/seed.ts");
    const seeded: WebStore = await openWebStore({
      dbFilename: `lydie-seed-${uuid()}.db`,
      vfs: WASQLiteVFS.InMemoryVfs,
    });
    await seedWorkspace(seeded, {
      workspaceId,
      notes: 10_000,
      dbRows: 5_000,
      blocks: 2_000,
      bigFolder: 5_000,
    });
    await writeFolderFrom({ store: seeded, workspaceId }, files, versionFiles);
    await seeded.close();
  };
}
async function requestPersistentStorage(): Promise<void> {
  try {
    if (navigator.storage?.persist && !(await navigator.storage.persisted())) {
      await navigator.storage.persist();
    }
  } catch {
    // Best effort: without it the browser may evict the notes when the device runs out of space.
  }
}

// Attachment bytes in OPFS (`attachments/<sha256>`), or in memory where OPFS is missing: hosted
// workspaces', and those of a workspace from before folders.
export async function createBrowserBlob(): Promise<BlobPort> {
  try {
    const root = await navigator.storage.getDirectory();
    const dir = await root.getDirectoryHandle("attachments", { create: true });
    return {
      async put(key, data) {
        const file = await dir.getFileHandle(key, { create: true });
        const writable = await file.createWritable();
        await writable.write(data as BufferSource);
        await writable.close();
      },
      async get(key) {
        try {
          const file = await (await dir.getFileHandle(key)).getFile();
          return new Uint8Array(await file.arrayBuffer());
        } catch {
          return null;
        }
      },
      async delete(key) {
        await dir.removeEntry(key).catch(() => {});
      },
      async has(key) {
        try {
          await dir.getFileHandle(key);
          return true;
        } catch {
          return false;
        }
      },
      async list() {
        const out: { key: string; modifiedAt: number }[] = [];
        const entries = (dir as unknown as { values(): AsyncIterable<FileSystemHandle> }).values();
        for await (const handle of entries) {
          if (handle.kind !== "file") continue;
          const file = await (handle as FileSystemFileHandle).getFile().catch(() => null);
          if (file) out.push({ key: handle.name, modifiedAt: file.lastModified });
        }
        return out;
      },
    };
  } catch {
    return createMemoryPorts().blob;
  }
}

// The id of a hosted workspace the signed-in user can open, from what a URL calls it (its slug or
// its id). One this browser has listed before is taken at its word, so a reload works offline; a
// new one (a link someone sent) is looked up.
async function resolveWorkspace(session: Session, ref: string): Promise<string | null> {
  const known = cachedWorkspaceId(ref);
  if (known) return known;
  try {
    const list = await session.workspaces();
    rememberWorkspaceNames(list);
    return list.find((w) => w.id === ref || w.slug === ref)?.id ?? null;
  } catch {
    return null;
  }
}

export async function composeBrowser(
  injected: Platform | null,
  options: ComposeOptions,
): Promise<Composition> {
  const platform = injected ?? createWebPlatform();
  const early = takeEarly({ benchmark: options.benchmark ?? false });
  await early.lock;
  const about = { ...ABOUT, version: platform.app.version, shell: "web" };

  // The window's scope, decided once: the workspace the URL names, else the one opened last. Only
  // a hosted scope waits for the stored session (not for the server to confirm it); a local window
  // checks the stored session in the background (it never needs the network to open).
  const session = createSession({
    baseUrl: apiUrl(),
    secrets: platform.secrets,
    version: LYDIE_VERSION,
    client: WEB_CLIENT,
  });
  const scopes = createScopePreference(localKv);
  // Back from signing in with Google: sign in before choosing the scope.
  const providerReturn = options.benchmark ? null : await completeProviderReturn(session, scopes);
  const linked = options.benchmark ? null : linkedScope(webBase(), window.location.pathname);
  const preferred = options.benchmark ? null : await scopes.get();
  const hostedNamed = (linked ?? preferred)?.kind === "hosted";
  // Its code downloads while the session is read.
  if (hostedNamed) void import("./hosted-lazy.ts").catch(() => {});
  // The stored session, read without the network; the server's check follows in the background.
  const stored = session.load().catch(() => session.state.get());
  void stored.then(() => session.check()).catch(() => {});
  if (!options.benchmark) {
    void stored
      .then((state) =>
        forgetSignedOutAccounts(state.status === "signed-out" ? null : state.user.id),
      )
      .catch(() => {});
  }
  const decision = await decideScope({
    linked,
    preferred,
    signedIn: async () => (await stored).status !== "signed-out",
    resolve: (ref) => resolveWorkspace(session, ref),
  });
  const { scope } = decision;
  let { wanted } = decision;
  const notice = decision.notice ?? undefined;
  // The synced database `early.ts` opened, for the hosted composition to take once.
  let earlyHosted = early.store?.mode === "synced" ? early.store : null;
  const takeEarlyHosted = () => {
    const taken = earlyHosted;
    earlyHosted = null;
    taken?.handOver();
    return taken;
  };
  if (scope.kind === "hosted") {
    try {
      const hosted = await composeHosted({
        early: takeEarlyHosted,
        platform,
        session,
        scopes,
        scope,
        about,
        providerReturn,
      });
      // No local database is open here: a good moment to delete the ones moved to the cloud.
      void deleteDiscardedDatabases("");
      // A page any workspace shows, reached without one (`/template/<slug>`): put it under this
      // workspace's prefix before the app reads the URL, so its view or overlay opens here.
      const below = belowBase(webBase(), window.location.pathname);
      if (!linked && below && opensLastWorkspace(below)) {
        const { search, hash } = window.location;
        const ref = cachedWorkspaceSlug(scope.workspaceId) ?? scope.workspaceId;
        window.history.replaceState(
          window.history.state,
          "",
          appUrl(webBase(), `/${below}`, ref, search) + hash,
        );
      }
      // The workspace opened last is where the app's base goes.
      if (linked || preferred?.workspaceId !== scope.workspaceId) {
        void scopes.set(scope).catch(() => {});
      }
      return { ...hosted, ...(notice ? { notice } : {}) };
    } catch (error) {
      const { SignInRequiredError } = await import("./hosted-lazy.ts");
      if (!(error instanceof SignInRequiredError)) throw error;
      wanted = scope;
    }
  }

  // Opened for a hosted window that did not come about.
  void takeEarlyHosted()
    ?.opening.then((store) => store.close())
    .catch(() => {});
  await holdLocalLock();
  const workspace: WorkspaceRecord & { created: boolean } = options.benchmark
    ? { id: BENCH_WORKSPACE, name: "Benchmark", folder: true, created: false }
    : localWorkspace();
  // Another tab takes over: what the editors hold is saved and every operation's files land
  // first, and this tab writes nothing after.
  const { vault, persistent, backend } = await openUnderLock({
    async open() {
      early.store?.handOver();
      const t0 = performance.now();
      const folder = await openBrowserFolder(workspace, {
        workspaceId: workspace.id,
        name: workspace.name,
        gettingStarted: "browser",
        exports: browserExports(),
        early: early.store,
        benchmark: options.benchmark ?? false,
        onProgress: options.onProgress ?? (() => {}),
      });
      performance.measure("lydie:open-store", { start: t0 });
      const { store, indexed } = folder.vault;
      const backend = createLocalBackend({
        store,
        runtime: afterIndex(folder.vault.runtime, indexed),
        blob: blobAfterIndex(folder.vault.blob, indexed),
        events: {
          port: { publish() {} },
          subscribe: (listener) => folder.vault.subscribe(listener),
        },
        info: {
          workspaceId: workspace.id,
          persistent: folder.persistent,
          welcomeDocId: folder.vault.gettingStartedId,
        },
      });
      return { ...folder, backend };
    },
    async release({ vault, backend }) {
      await savePage(backend);
      await vault.close();
    },
    abandon: ({ vault }) => vault.close(),
  });
  if (!options.benchmark) void deleteDiscardedDatabases(folderIndexName(workspace.id));
  // Notes live only here: ask the browser not to evict them under storage pressure. Chromium decides
  // silently, Firefox may ask the user once.
  if (persistent && !options.benchmark && !options.embed) void requestPersistentStorage();
  const { store, blob } = vault;
  if (!options.benchmark) mirrorWorkspaceName(backend);
  const account = createAccount({
    session,
    scopes,
    scope: { kind: "local", workspaceId: workspace.id },
    wanted,
    localWorkspace: () => browserWorkspace(true),
    handoff: createHandoff({
      session,
      store,
      workspaceId: workspace.id,
      blob,
      async changedSince(since) {
        let from = since ?? "";
        if (since === null) {
          // With no time to count from: since the Getting started page and its pages were
          // written (a few operations, so a few seconds are allowed), when the workspace was made.
          const [welcome] = await backend
            .query("doc.get", { id: gettingStartedId(workspace.id) })
            .catch(() => []);
          const made = welcome ? Date.parse(welcome.document.createdAt) : Number.NaN;
          if (!Number.isNaN(made)) from = new Date(made + 5000).toISOString();
        }
        // Live pages by last change (a body save counts), newest first.
        const recent = await backend.query("doc.recent", { workspaceId: workspace.id, limit: 500 });
        return recent.filter((doc) => doc.updatedAt > from).length;
      },
      // Not in a workspace that lives in memory: there is nothing to forget, and it is not the
      // person's lasting copy.
      discard: async () => {
        if (persistent && !options.benchmark) discardLocalWorkspace();
      },
    }),
    sync: null,
    providerReturn,
  });
  return {
    platform,
    backend,
    welcomeDocId: vault.gettingStartedId,
    ...(notice ? { notice } : {}),
    services: {
      account,
      about,
    },
  };
}

// A hosted window: the user's synced database, the sync engine and the collab pool.
async function composeHosted(options: {
  early: () => NonNullable<ReturnType<typeof takeEarly>["store"]> | null;
  platform: Platform;
  session: Session;
  scopes: ReturnType<typeof createScopePreference>;
  scope: WorkspaceScope & { kind: "hosted" };
  about: NonNullable<HostServices["about"]>;
  providerReturn: ProviderReturn | null;
}): Promise<Composition> {
  const { platform, session, scope } = options;
  restrictImages(document, session.api.baseUrl);
  const [{ colourFor, createHostedBackendParts, pageLifecycle, xhrPut }, blob] = await Promise.all([
    import("./hosted-lazy.ts"),
    createBrowserBlob(),
  ]);
  const hub = createEventHub();
  // Where tabs cannot share the database, another tab may take it over: the synced copy and the
  // sync stop here first.
  const { parts, backend } = await openUnderLock({
    async open() {
      const t0 = performance.now();
      const parts = await createHostedBackendParts({
        scope,
        baseUrl: session.baseUrl,
        version: LYDIE_VERSION,
        secrets: platform.secrets,
        session,
        openStore({ dbFilename, mode }) {
          const early = options.early();
          if (early?.dbFilename === dbFilename) return early.opening;
          // Someone else's: the session changed between the page's first lines and here.
          void early?.opening.then((store) => store.close()).catch(() => {});
          return openWebStore({ dbFilename, mode });
        },
        createRuntime: ({ store, actor, versions }) =>
          createRuntime<Operations>({
            ...store.ports,
            registry: handledOperations(),
            blob,
            // Version history is the server's.
            versions,
            events: hub.port,
            extract: markdownExtract,
            actor,
          }),
        blob,
        // Offline edits to bodies live in the same database as everything else.
        yjs: (_user, store) => store.yjs,
        put: xhrPut,
        lifecycle: pageLifecycle,
      });
      performance.measure("lydie:open-hosted", { start: t0 });
      const backend = createLocalBackend({
        store: parts.store,
        runtime: parts.runtime,
        blob,
        events: hub,
        info: {
          mode: "synced",
          workspaceId: scope.workspaceId,
          persistent: (parts.store as { persistent?: boolean }).persistent ?? true,
        },
        status: {
          get: () => parts.backendStatus.get(),
          subscribe: (listener) => parts.backendStatus.subscribe(listener),
          dismissRejected: (ids) => parts.sync.dismissRejected(ids),
        },
        remoteSearch: parts.search,
        resolveRemoteImage: parts.images,
        ...(parts.sync.attachments
          ? {
              resolveRemoteUrl: (id: string) =>
                parts.sync.attachments!.downloadUrl(id).catch(() => null),
            }
          : {}),
      });
      return { parts, backend };
    },
    async release({ parts, backend }) {
      await savePage(backend);
      await parts.close();
    },
    abandon: ({ parts }) => parts.close(),
  });
  // Connecting must not hold up the first paint: everything reads the local database.
  void parts.start().catch((error: unknown) => console.warn("Sync did not start", error));
  if (parts.collab) warmBodies(backend, parts.collab);
  parts.needsReopen.subscribe((reopen) => {
    if (reopen) window.location.reload();
  });
  // The name for next time (and the workspace switcher).
  void session
    .workspaces()
    .then(rememberWorkspaceNames)
    .catch(() => {});
  const user = { name: parts.user.name || parts.user.email, color: colourFor(parts.user.id) };
  const account = createAccount({
    session,
    scopes: options.scopes,
    scope,
    wanted: null,
    // The switcher offers this browser's workspace too, once it exists.
    localWorkspace: () => browserWorkspace(false),
    handoff: null,
    sync: parts.sync,
    providerReturn: options.providerReturn,
  });
  return {
    platform,
    backend,
    welcomeDocId: takeWelcome(scope.workspaceId),
    services: {
      account,
      about: options.about,
      ...(parts.collab ? { collab: collabApi(parts.collab, user) } : {}),
    },
  };
}
