// Opens a folder as a Lydie workspace from what the host provides: the folder's files, a database,
// where snapshots live and, where there is one, git. No Node or browser APIs: `vault.ts` (Node)
// and `browser.ts` (a folder in the browser) supply them.
import { actorRef, deviceTimeZone, LydieError, operations } from "@lydie/contract";
import type { Actor, GettingStartedMode, LydieEvent, Operations } from "@lydie/contract";
import {
  coreHandlers,
  createGettingStarted,
  createRuntime,
  createSnapshotVersions,
  repairUniqueIds,
  uuid,
} from "@lydie/runtime";
import type { Blob, Exports, Handlers, Runtime, Versions } from "@lydie/runtime";
import type { Store } from "@lydie/store";

import { Bridge, NOT_INDEXED } from "./bridge.ts";
import type { IndexReport, VaultStatus } from "./bridge.ts";
import { extractBody } from "./content.ts";
import type { StartExtractPool } from "./content.ts";
import type { VaultFiles } from "./files.ts";
import { loadWorkspaceConfig, saveWorkspaceConfig } from "./meta.ts";
import {
  applyPatch,
  changedSettings,
  checkPatch,
  effectiveSettings,
  obsidianDefaults,
  SettingsError,
} from "./settings.ts";
import type {
  FolderSettings,
  FolderSettingsPatch,
  VersionHistory,
  VersionHistoryState,
} from "./settings.ts";
import type { Unsaved } from "./unsaved.ts";
import { createFileVersionStore } from "./version-store.ts";
import type { WatchOptions } from "./watch.ts";

// What this device decided for a folder, kept beside its database (never in the folder, which
// travels). Git history runs only for the workspace id it was turned on for: a different folder at
// the same path is asked again.
export type DeviceState = { version: 1; gitHistory?: { workspaceId: string; at: string } };

export type DeviceStateStore = {
  read(): Promise<DeviceState>;
  write(state: DeviceState): Promise<void>;
};

export type GitVersionsOptions = {
  folder: string;
  // A document's vault-relative Markdown file ("Notes/Idea.md"), or null when it has none.
  pathOf(id: string): string | null;
  // Resolves when the files of finished operations are written (the bridge is idle).
  settled?(): Promise<void>;
  // A checkpoint follows this long after the last change. Default 60 s.
  idleMs?: number;
  // While changes keep coming, a checkpoint is taken at least this often. Default 10 minutes.
  maxWaitMs?: number;
  onError?: (error: unknown) => void;
};

export type GitVersions = Required<Versions> & {
  // Something in the folder changed (any operation, an edit by another program).
  touch(actors?: readonly string[]): void;
  // Takes a checkpoint now if anything changed. Resolves to the commit, or null.
  flush(): Promise<string | null>;
  // Takes a last checkpoint and stops.
  close(): Promise<void>;
};

// git over the folder on this disk (`git-versions.ts`).
export type GitHost = {
  available(): Promise<boolean>;
  isRepository(): Promise<boolean>;
  init(): Promise<void>;
  open(options: Omit<GitVersionsOptions, "folder">): Promise<GitVersions>;
};

export type VaultSetup = {
  // What the workspace is called in status reports (a path on this disk, or a name).
  folder: string;
  // A folder on disk is named after the folder: its row gets this name on every open, and
  // workspace.rename is refused. Omitted: the host keeps the row, and workspace.rename renames it.
  name?: string;
  files: VaultFiles;
  // The database's name for `Vault.databasePath`.
  databasePath: string;
  openStore(): Promise<Store>;
  // Where snapshots live: outside the folder, beside the database.
  versionFiles: VaultFiles;
  // Default: kept in memory.
  device?: DeviceStateStore;
  // null: git history is not offered (a folder that is not on this disk).
  git?: GitHost | null;
  // Why git cannot be turned on when `git` is null.
  noGit?: string;
  extractPool?: StartExtractPool;
  // The id a folder opened for the first time gets. Default: a new one.
  workspaceId?: string;
  actor?: Actor;
  watch?: boolean | WatchOptions;
  onError?: (error: unknown) => void;
  gettingStarted?: GettingStartedMode | false;
  exports?: Exports;
  indexInBackground?: boolean;
  // A sync peer will be attached: what moved while the folder was closed is found as one needs it.
  hasPeer?: boolean;
  // With `indexInBackground`: indexing starts once this settles (the host's first screen is up).
  indexAfter?: Promise<unknown>;
  // See `BridgeOptions.retryMs`.
  retryMs?: number;
};

export type Vault = {
  readonly folder: string;
  readonly workspaceId: string;
  readonly databasePath: string;
  readonly store: Store;
  readonly runtime: Runtime;
  readonly bridge: Bridge;
  readonly blob: Blob;
  // What opening indexed (all zero until `indexed` resolves).
  readonly index: IndexReport;
  // Resolves when the folder is indexed (at once unless `indexInBackground`), version history is
  // set up and the Getting started page written; rejects when indexing failed.
  readonly indexed: Promise<IndexReport>;
  // The Getting started page this open created (`gettingStarted`), else null.
  readonly gettingStartedId: string | null;
  status(): VaultStatus;
  // Pages the folder would not take, which the database keeps and writes again until it does.
  // Nothing is lost meanwhile, also when the app is closed.
  readonly unsaved: { get(): Unsaved | null; subscribe(listener: () => void): () => void };
  // The folder's settings (`.lydie/workspace.json`, then Obsidian's, then defaults).
  settings(): FolderSettings;
  // Validates (SettingsError), stores and applies a change; resolves the new settings. A new
  // attachment folder or exclude list rescans the folder first.
  setSettings(patch: FolderSettingsPatch): Promise<FolderSettings>;
  onSettings(listener: (settings: FolderSettings) => void): () => void;
  // What keeps version history right now. It differs from `settings().versionHistory` when git is
  // asked for but this device has not opted in for this folder (`gitNeedsConsent`), has no git, or
  // the folder is not a repository: snapshots then.
  versionHistory(): VersionHistory;
  // The folder keeps history in git but this device has not turned that on: git runs programs the
  // repository names, and the repository came with the folder. Ask ("This folder keeps history in
  // git. Turn it on on this device?"); `setSettings({ versionHistory: "git" })` is the yes, which
  // is remembered on this device (beside the database, never in the folder).
  gitNeedsConsent(): boolean;
  // Both of the above, and every change of them (opening finished, a setting changed).
  versionHistoryState(): VersionHistoryState;
  onVersionHistory(listener: (state: VersionHistoryState) => void): () => void;
  // Every operation's events, after its files landed.
  subscribe(listener: (events: readonly LydieEvent[]) => void): () => void;
  close(): Promise<void>;
};

export const LOCAL_USER: Actor = { type: "user", id: "local" };

// The contract's operations that the runtime has handlers for. A safety net: the contract can
// define an operation before its local handler exists, createRuntime refuses that, and a vault must
// still open. Every operation has a handler today; a skipped one is reported once.
let reported = false;
export function runnableOperations(): Operations {
  const missing = Object.keys(operations).filter((id) => !Object.hasOwn(coreHandlers, id));
  if (missing.length && !reported) {
    reported = true;
    console.warn(`[bridge-fs] no runtime handler (left out): ${missing.join(", ")}`);
  }
  return Object.fromEntries(
    Object.entries(operations).filter(([id]) => Object.hasOwn(coreHandlers, id)),
  ) as Operations;
}

const folderHandlers: Handlers<Operations> = {
  async "workspace.rename"() {
    throw new LydieError("invalid_input", "This workspace is named after its folder", {
      hint: "Rename the folder instead.",
    });
  },
};

// Files the system drops into folders, which do not make a folder someone's notes.
const SYSTEM_FILES = new Set([".DS_Store", ".localized", "Thumbs.db", "desktop.ini"]);

async function isEmptyFolder(files: VaultFiles, folder: string): Promise<boolean> {
  const entries = await files.list("");
  if (!entries) throw new Error(`Cannot read the folder ${folder}`);
  return entries.every((e) => SYSTEM_FILES.has(e.name));
}

function memoryDevice(): DeviceStateStore {
  let state: DeviceState = { version: 1 };
  return {
    read: async () => state,
    write: async (next) => {
      state = next;
    },
  };
}

export async function openVaultWith(setup: VaultSetup): Promise<Vault> {
  const { folder, files } = setup;

  // `.lydie/workspace.json` is the only file Lydie writes on first open: it fixes the workspace id
  // so a rebuilt database gets the same ids.
  let config = await loadWorkspaceConfig(files);
  // Decided before workspace.json exists, so only the very first open of an empty folder counts.
  let fresh = false;
  if (!config) {
    fresh = await isEmptyFolder(files, folder);
    config = { version: 1, workspaceId: setup.workspaceId ?? uuid() };
    await saveWorkspaceConfig(files, config);
  }
  const obsidian = await obsidianDefaults(files);
  let settings = effectiveSettings(config, obsidian);
  const attachmentsFolder = settings.attachmentsFolder;

  const { databasePath } = setup;
  const store = await setup.openStore();

  // Version history (the `versionHistory` setting). The runtime gets one port for its lifetime;
  // which provider answers follows the setting. Snapshots live beside the database.
  const report = setup.onError ?? ((error: unknown) => console.error(error));
  const versionStore = createFileVersionStore(setup.versionFiles, { onError: report });
  const snapshots = createSnapshotVersions(versionStore);
  const deviceStore = setup.device ?? memoryDevice();
  let device = await deviceStore.read();
  const gitAllowed = () => device.gitHistory?.workspaceId === config!.workspaceId;
  let git: GitVersions | null = null;
  const historyListeners = new Set<(state: VersionHistoryState) => void>();
  let historyState: VersionHistoryState = { active: "off", gitNeedsConsent: false };
  // The state as it is now; listeners hear it when it differs from what they last heard.
  function currentHistory(): VersionHistoryState {
    const active = versionHistory;
    const gitNeedsConsent = settings.versionHistory === "git" && !gitAllowed();
    if (historyState.active !== active || historyState.gitNeedsConsent !== gitNeedsConsent) {
      historyState = { active, gitNeedsConsent };
    }
    return historyState;
  }
  function emitHistory(): void {
    const before = historyState;
    const now = currentHistory();
    if (now !== before) for (const listener of historyListeners) listener(now);
  }
  let versionHistory: VersionHistory = "off";
  const provider = (): Versions | null =>
    versionHistory === "git" ? git : versionHistory === "snapshots" ? snapshots : null;
  const versions: Required<Versions> = {
    list: async (id, limit) => (await provider()?.list(id, limit)) ?? [],
    get: async (id, versionId) => (await provider()?.get(id, versionId)) ?? null,
    record: (change) => provider()?.record?.(change),
    checkpoint: async (id, markdown, at) =>
      (await provider()?.checkpoint?.(id, markdown, at)) ?? null,
  };

  if (setup.name !== undefined) {
    await store.workspaces.put({ id: config.workspaceId, name: setup.name });
  }

  const actor = setup.actor ?? LOCAL_USER;
  const bridge = new Bridge({
    root: folder,
    files,
    workspaceId: config.workspaceId,
    store,
    attachmentsFolder,
    settings: () => changedSettings(settings),
    exclude: settings.exclude,
    linkFormat: settings.linkFormat,
    actor,
    ...(typeof setup.watch === "object" ? { watch: setup.watch } : {}),
    ...(setup.onError ? { onError: setup.onError } : {}),
    ...(setup.retryMs !== undefined ? { retryMs: setup.retryMs } : {}),
    ...(setup.hasPeer ? { hasPeer: true } : {}),
    ...(setup.extractPool ? { extractPool: setup.extractPool } : {}),
  });
  const listeners = new Set<(events: readonly LydieEvent[]) => void>();
  const runtime = createRuntime({
    registry: runnableOperations(),
    ...store.ports,
    ...(setup.name !== undefined ? { handlers: folderHandlers } : {}),
    actor,
    blob: bridge.blob,
    ...(setup.exports ? { exports: setup.exports } : {}),
    versions,
    timeZone: deviceTimeZone,
    extract: extractBody,
    events: {
      async publish(events) {
        await bridge.handleEvents(events);
        // Git versions the whole folder: renames, moves and properties count as changes too.
        git?.touch([...new Set(events.map((e) => actorRef(e.actor)))]);
        for (const event of events) {
          if (event.type !== "doc.purged") continue;
          for (const id of event.data.purgedIds) await versionStore.save(id, [], {});
        }
        for (const listener of listeners) listener(events);
      },
    },
    ...(setup.onError ? { onEventError: setup.onError } : {}),
  });
  bridge.attach(runtime);
  void store.indexPlainText((markdown) => extractBody(markdown).words ?? markdown);

  // `init`: make the folder a repository if it is not one. Only when someone turns git on, never
  // on open (a folder copied to a device without its `.git`).
  // Git only runs once this device opted in (`gitAllowed`); setSettings records that first.
  async function useVersionHistory(wanted: VersionHistory, init: boolean): Promise<void> {
    if (wanted === "git" && !git) {
      if (!gitAllowed()) throw new SettingsError("versionHistory", "not turned on on this device");
      const host = setup.git;
      if (!host) {
        throw new SettingsError(
          "versionHistory",
          setup.noGit ?? "git needs a folder on this device",
        );
      }
      if (!(await host.available())) {
        throw new SettingsError("versionHistory", "git is not installed on this device");
      }
      if (!(await host.isRepository())) {
        if (!init) throw new SettingsError("versionHistory", "the folder is not a git repository");
        await host.init();
      }
      git = await host.open({
        pathOf: (id) => bridge.pathOf(id),
        settled: () => bridge.idle(),
        onError: report,
      });
      // Turned on just now: the folder as it is becomes the first checkpoint.
      if (init) git.touch();
    }
    versionHistory = wanted;
    if (wanted !== "git" && git) {
      const previous = git;
      git = null;
      await previous.close();
    }
  }

  let index: IndexReport | null = null;
  let gettingStartedId: string | null = null;
  let closing = false;
  // A fresh folder is indexed at once, and its Getting started page must be known. So opening waits for
  // the index, which cannot wait for a screen that comes after opening.
  const inBackground = setup.indexInBackground === true && !fresh;
  // The index, then version history, the repair of unique ids and the Getting started page, which need it.
  async function finishOpening(): Promise<IndexReport> {
    const done = await bridge.open({
      watch: setup.watch !== false,
      background: inBackground,
      ...(inBackground && setup.indexAfter ? { after: setup.indexAfter } : {}),
    });
    index = done;
    if (closing) return done;
    try {
      // A folder that says git, on a device that never said yes: snapshots, and `gitNeedsConsent`.
      await useVersionHistory(
        settings.versionHistory === "git" && !gitAllowed() ? "snapshots" : settings.versionHistory,
        false,
      );
    } catch (error) {
      report(error);
      versionHistory = "snapshots";
    }
    emitHistory();
    try {
      // Here, not in the store: the files say the numbers, and only an operation reaches them.
      await repairUniqueIds(runtime, config!.workspaceId);
    } catch (error) {
      report(error);
    }
    if (closing) return done;
    if (fresh && setup.gettingStarted) {
      const workspaceId = config!.workspaceId;
      const mode = setup.gettingStarted;
      try {
        // One transaction, off the undo stack and out of the activity log: the page is there from
        // the start, not an action.
        const created = await runtime.transaction(
          "Getting started",
          (ops) => createGettingStarted(ops, { workspaceId, mode }),
          { history: false, activity: false },
        );
        gettingStartedId = created?.id ?? null;
      } catch (error) {
        report(error);
      }
    }
    return done;
  }

  let indexed: Promise<IndexReport>;
  if (inBackground) {
    await bridge.load();
    indexed = finishOpening();
    // Seen by whoever waits for it; not an unhandled rejection meanwhile.
    indexed.catch(() => {});
  } else {
    try {
      indexed = Promise.resolve(await finishOpening());
    } catch (error) {
      await bridge.close();
      await store.close();
      throw error;
    }
  }

  const settingsListeners = new Set<(settings: FolderSettings) => void>();
  // Settings wait for the index (a rescan, version history).
  let settingsQueue: Promise<unknown> = indexed.catch(() => {});
  const setSettings = (raw: FolderSettingsPatch) => {
    const run = settingsQueue.then(async () => {
      const patch = checkPatch(raw);
      const stored = applyPatch(config!, patch);
      const next = effectiveSettings(stored, obsidian);
      if (stored.newNoteLocation === "folder" && !next.newNoteFolder) {
        throw new SettingsError("newNoteFolder", "required when new notes go to a folder");
      }
      // Asking for git on this device is its opt-in, also when the folder already says git.
      const optIn = patch.versionHistory === "git" && !gitAllowed();
      const before = device;
      if (optIn) {
        const at = new Date().toISOString();
        device = { ...device, gitHistory: { workspaceId: config!.workspaceId, at } };
      } else if (next.versionHistory !== "git" && device.gitHistory) {
        // Choosing something else on this device takes the opt-in back.
        device = { version: 1 };
      }
      // Before the setting is stored: turning git on fails when it cannot work here.
      if (optIn || next.versionHistory !== settings.versionHistory) {
        try {
          await useVersionHistory(next.versionHistory, true);
        } catch (error) {
          device = before;
          throw error;
        }
      }
      if (device !== before) await deviceStore.write(device);
      await saveWorkspaceConfig(files, stored);
      config = stored;
      const previous = settings;
      settings = next;
      if (
        previous.attachmentsFolder !== next.attachmentsFolder ||
        JSON.stringify(previous.exclude) !== JSON.stringify(next.exclude)
      ) {
        await bridge.setExclusions(next.attachmentsFolder, next.exclude);
      }
      bridge.setLinkFormat(next.linkFormat);
      for (const listener of settingsListeners) listener(next);
      emitHistory();
      return next;
    });
    settingsQueue = run.catch(() => {});
    return run;
  };

  let closed: Promise<void> | null = null;
  return {
    folder,
    workspaceId: config.workspaceId,
    databasePath,
    store,
    runtime,
    bridge,
    blob: bridge.blob,
    get index() {
      return index ?? NOT_INDEXED;
    },
    indexed,
    gettingStartedId,
    status: () => bridge.status,
    unsaved: {
      get: () => bridge.unsaved,
      subscribe: (listener) => bridge.onUnsaved(listener),
    },
    settings: () => settings,
    setSettings,
    onSettings(listener) {
      settingsListeners.add(listener);
      return () => settingsListeners.delete(listener);
    },
    versionHistory: () => versionHistory,
    gitNeedsConsent: () => currentHistory().gitNeedsConsent,
    versionHistoryState: currentHistory,
    onVersionHistory(listener) {
      historyListeners.add(listener);
      return () => historyListeners.delete(listener);
    },
    subscribe(listener) {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    close() {
      closed ??= (async () => {
        closing = true;
        bridge.stopIndexing();
        await indexed.catch(() => {});
        await bridge.close();
        await versionStore.flush();
        // A last checkpoint of what this session changed.
        await git?.close();
        await store.close();
      })();
      return closed;
    },
  };
}
