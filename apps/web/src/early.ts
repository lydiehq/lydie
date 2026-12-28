// What a browser window starts before the app's code has loaded (`main.tsx` runs it first): the
// single-tab lock, the database worker's files and the window's database: this browser's own
// workspace's (the folder's index, or the database a workspace from before folders still lives
// in), or the synced copy of the signed-in user for a hosted window. The database then opens
// while the rest of the app downloads and runs, instead of after it. `compose-browser.ts` takes what was started here. Not in Electron, where the
// database lives in the main process.
import { getInjectedPlatform } from "@lydie/platform";
import type { WebStore } from "@lydie/store/web";
import {
  hostedDatabaseName,
  parseScope,
  readProviderReturn,
  sessionStorageKey,
  storedSessionUserId,
} from "@lydie/sync";

import { apiUrl, secretKey } from "./api-url.ts";
import { listenForReloadAll } from "./reload-tabs.ts";
import { urlNamesHosted } from "./routes.ts";
import { createTabLock, multiTabSupported, openUnder, whenLost } from "./single-tab.ts";
import type { OpenUnderLock, TabLock } from "./single-tab.ts";
import { databaseWorkerUrl, watchWorkerBuild } from "./worker-build.ts";

// `folder`: the workspace is the folder `workspaces/<id>/` in OPFS (`local-folder.ts`). Without
// it, it still lives in the database `db` (absent on the first one a browser made,
// "lydie-local.db") and moves into its folder at the next start; `db` then names the database to
// delete.
export type WorkspaceRecord = { id: string; name: string; db?: string; folder?: true };

export const folderIndexName = (workspaceId: string) => `lydie-folder-${workspaceId}.db`;
export const BENCH_WORKSPACE = "bench";

export const WORKSPACE_KEY = "lydie:local-workspace";
export const FIRST_DB = "lydie-local.db";
// Databases of local workspaces that were moved to the cloud, to delete once nothing has them
// open (a database cannot be deleted from the window that shows it).
export const DISCARDED_KEY = "lydie:local-discarded";
// The scope preference (`createScopePreference` over `localKv` in hosted.ts).
const SCOPE_KEY = "lydie:lydie.scope";
const STEAL_KEY = "lydie:steal-database";

const params = new URLSearchParams(window.location.search);
export const EMBED = params.get("embed") === "1";
// Seeding is for development and the performance suite (built with VITE_LYDIE_SEED=1).
export const SEED =
  import.meta.env.DEV || import.meta.env.VITE_LYDIE_SEED === "1" ? params.get("seed") : null;

export function discardedDatabases(): string[] {
  try {
    return JSON.parse(localStorage.getItem(DISCARDED_KEY) ?? "[]") as string[];
  } catch {
    return [];
  }
}

export function existingLocalWorkspace(): WorkspaceRecord | null {
  const raw = localStorage.getItem(WORKSPACE_KEY);
  if (!raw) return null;
  try {
    return JSON.parse(raw) as WorkspaceRecord;
  } catch {
    return null;
  }
}

// Takes the database over from another tab once, after "Use Lydie here" reloaded the page.
export function stealDatabase(): void {
  sessionStorage.setItem(STEAL_KEY, "1");
  window.location.reload();
}

type Early = {
  // Settles once this tab holds the single-tab lock (at once for a hosted window where tabs share
  // the database).
  lock: Promise<void>;
  // The window's database, opening. Closed if another tab takes over before the composition
  // takes it (`handOver`), which then closes it itself.
  store: {
    dbFilename: string;
    mode: "local" | "synced";
    opening: Promise<WebStore>;
    handOver: () => void;
  } | null;
  // Resolves once the database has started opening (or will not be opened here).
  started: Promise<void>;
};

let early: Early | null = null;
let lock_: TabLock | null = null;
const tabLock = () => (lock_ ??= createTabLock());

function takeLock(steal: boolean): Promise<void> {
  return tabLock().hold({ steal });
}

// The single-tab lock, for a window that turned out to open this browser's workspace after
// `startEarly` decided it would not.
export function holdLocalLock(): Promise<void> {
  return takeLock(false);
}

// Another tab took the database over (single-tab browsers). Runs at once if that already happened.
export function onDatabaseLost(listener: () => void): () => void {
  return whenLost(tabLock(), listener);
}

export function openUnderLock<T>(options: OpenUnderLock<T>): Promise<T> {
  return openUnder(tabLock(), options);
}

// The database a window that opens this browser's workspace uses, when nothing is left to decide:
// null when the URL or the preference names a hosted workspace, a provider sign-in is coming back
// (it may point the window at one) or a new workspace needs a database name of its own.
export function expectedLocalDatabase(options: { benchmark: boolean }): string | null {
  if (options.benchmark) return folderIndexName(BENCH_WORKSPACE);
  if (readProviderReturn(new URL(window.location.href))) return null;
  if (namesHosted()) return null;
  const record = existingLocalWorkspace();
  if (!record) return null;
  return record.folder ? folderIndexName(record.id) : (record.db ?? FIRST_DB);
}

// The synced database of a hosted window: the stored session's user's. Null when nobody is signed
// in here (the window then opens this browser's workspace with the sign-in dialog) or a provider
// sign-in is coming back (it may sign someone else in).
function expectedHostedDatabase(): string | null {
  if (readProviderReturn(new URL(window.location.href))) return null;
  if (!namesHosted()) return null;
  const userId = storedSessionUserId(localStorage.getItem(secretKey(sessionStorageKey(apiUrl()))));
  return userId ? hostedDatabaseName(userId) : null;
}

function namesHosted(): boolean {
  const base = import.meta.env.BASE_URL ?? "/";
  const linked = urlNamesHosted(base, window.location.pathname);
  return linked ?? parseScope(localStorage.getItem(SCOPE_KEY))?.kind === "hosted";
}

export function startEarly(options: { benchmark: boolean }): void {
  if (early || getInjectedPlatform()?.services) return;
  preloadBrowserFiles();
  // Before the database opens, which another tab may be blocking: "Reload Lydie tabs" reaches
  // this one too.
  listenForReloadAll();
  // Before the database opens: a tab on an older build steps aside for this one.
  if (multiTabSupported()) watchWorkerBuild({ worker: databaseWorkerUrl() });
  // A tab coming back from a provider sign-in takes the database too: the person is looking at it,
  // and the token it brings lasts minutes. The tab that left for the provider may still hold the
  // lock (a phone's back-forward cache, or the return opened in a new tab).
  const steal =
    sessionStorage.getItem(STEAL_KEY) === "1" ||
    readProviderReturn(new URL(window.location.href)) !== null;
  sessionStorage.removeItem(STEAL_KEY);
  // This browser's workspace has one tab at a time in every browser; where PowerSync cannot share
  // a database between tabs, so does a hosted one.
  const local = options.benchmark || !namesHosted();
  const lock = local || !multiTabSupported() ? takeLock(steal) : Promise.resolve();
  lock.catch(() => {});
  const localName = expectedLocalDatabase(options);
  const hostedName = localName || options.benchmark ? null : expectedHostedDatabase();
  const dbFilename = localName ?? hostedName;
  const mode = localName ? "local" : "synced";
  let started = () => {};
  const starting = new Promise<void>((resolve) => (started = resolve));
  let store: Early["store"] = null;
  if (dbFilename) {
    const opening = lock.then(async () => {
      const { openWebStore } = await import("@lydie/store/web");
      const opening = openWebStore({ dbFilename, mode });
      started();
      return opening;
    });
    const handOver = tabLock().onRelease(() =>
      opening.then(
        (opened) => opened.close(),
        () => {},
      ),
    );
    store = { dbFilename, mode, opening, handOver: () => void handOver() };
  }
  // Whoever takes it reports a failure (`compose-browser.ts`).
  store?.opening.catch(started);
  if (!store) started();
  early = { lock, store, started: starting };
}

// Resolves once the database has started opening, so the app's code (which takes a while to run)
// is evaluated after the database's: its worker then opens the file meanwhile.
export function databaseStarted(): Promise<void> {
  return early?.started ?? Promise.resolve();
}

// What `startEarly` started, for the composition; it starts it now if nothing did (a test, or a
// page that mounts the app itself).
export function takeEarly(options: { benchmark: boolean }): Early {
  startEarly(options);
  return early ?? { lock: Promise.resolve(), store: null, started: Promise.resolve() };
}

// The in-page database's chunks, its worker, SQLite build and WASM, the lazy chunks of a page's
// first screen and, for a hosted window, the sync engine and the editor's Yjs binding, listed by
// the build in index.html (`lydie-preloads`, see vite-startup.ts): fetched now, they arrive while
// the app's code downloads. A data block, not static <link>s, so the desktop app (same
// index.html) skips them.
function preloadBrowserFiles(): void {
  const block = document.getElementById("lydie-preloads");
  if (!block?.textContent) return;
  let files: { href: string; rel: "modulepreload" | "preload"; hosted?: true }[];
  try {
    files = JSON.parse(block.textContent) as typeof files;
  } catch {
    return;
  }
  const hosted = namesHosted();
  for (const file of files) {
    if (file.hosted && !hosted) continue;
    const link = document.createElement("link");
    link.rel = file.rel;
    // The worker fetches them itself: a plain fetch puts them in the HTTP cache it reads. Low
    // priority: the stylesheet and the app's modules come first (the first paint needs them).
    if (file.rel === "preload") {
      link.as = "fetch";
      link.fetchPriority = "low";
    }
    link.href = file.href;
    link.crossOrigin = "anonymous";
    document.head.append(link);
  }
}
