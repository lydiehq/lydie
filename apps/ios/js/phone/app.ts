// Which workspace this phone is on, its account, and what reaches it from outside: @lydie/host over this
// app's files and system.
import {
  accountChanged,
  assembleCore,
  cloudUrl,
  createCaptures,
  createCoreHost,
  createLocalImages,
  createMobileSession,
  createNotificationTaps,
  createPassages,
  createPush,
  createSecrets,
  createSyncLog,
  createVisits,
  forgetEarlierInstall,
  leaveForeground,
  onRefusal,
  openHostedWorkspace,
  openLocalWorkspace,
  orClose,
  PHOTOS_ON,
  prefetchInside,
  pushTarget,
  signInWithApple,
  signInWithGoogle,
  signOutHere,
  startingScope,
  titleOf,
  written,
} from "@lydie/host";
import type { AccountCopies, AccountOnPhone, CaptureReport, Core, Visits } from "@lydie/host";
import { createScopePreference, hostedDatabaseName } from "@lydie/sync";
import type { SessionUser, WindowScope } from "@lydie/sync";

import { host } from "../host.ts";
import { openStore } from "../store.ts";
import {
  accountImages,
  askApple,
  files,
  folders,
  imageFiles,
  keychain,
  native,
  openAuthSession,
  push as nativePush,
  queueFiles,
  reloadWidgets,
  sharedFolder,
} from "./native.ts";
import { leaveTexts } from "./texts.ts";

export type Setup = {
  // None: this build has no accounts, and nothing leaves the phone.
  apiUrl: string | null;
  webUrl: string | null;
  version: string;
  system: "iPhone" | "iPad";
  // Whether a server on this network may be used without TLS.
  isDevelopment: boolean;
};

export const LOCAL: WindowScope = { kind: "local", workspaceId: null };
const LOCAL_DATABASE = "lydie-local.db";
const HOSTED_DATABASE = /^lydie-hosted-(.+)\.sqlite$/;
// op-sqlite's folder.
const databasePath = (name: string) => `${folders.library}/${name}`;
const SIDE_FILES = ["-wal", "-shm", "-journal"];

// What the shell says or opens because of something other than a press.
export type News =
  | {
      type: "toast";
      style: "info" | "success" | "error";
      message: string;
      detail: string | null;
      show: "captures" | "workspaces" | null;
    }
  | { type: "open"; page: string; thread: string | null };
const tell = (news: News) => host.emit("news", JSON.stringify(news));

function report({ saved, newlyHeld }: CaptureReport) {
  const [held] = newlyHeld;
  if (!held) {
    const message =
      saved.length > 1 ? `Saved ${saved.length} shared items` : `Saved “${titleOf(saved[0]!)}”`;
    return tell({
      type: "toast",
      style: "success",
      message,
      detail: null,
      show: null,
    });
  }
  const name = held.item ? `“${titleOf(held.item)}”` : "A shared item";
  tell({
    type: "toast",
    style: held.kind === "refused" ? "error" : "info",
    message:
      newlyHeld.length > 1
        ? `${newlyHeld.length} shared items are not saved yet`
        : `${name} is not saved yet`,
    detail: held.reason,
    show: "captures",
  });
}

export type App = ReturnType<typeof createApp>;
type Again = { sameUserAs?: string };

export function createApp(setup: Setup) {
  const baseUrl = cloudUrl(setup.apiUrl ?? undefined, setup.isDevelopment);
  const cloud = baseUrl ? createCloud(baseUrl) : null;

  function createCloud(address: string) {
    const kv = createSecrets(keychain);
    const session = createMobileSession({
      baseUrl: address,
      secrets: kv,
      fetch: (input, init) => fetch(input, init),
      version: setup.version,
      system: setup.system,
    });
    return { baseUrl: address, kv, session, scopes: createScopePreference(kv) };
  }

  async function settleInstall() {
    if (!cloud) return;
    const marker = `${folders.documents}/.installed`;
    const exists = await files.exists(marker);
    await forgetEarlierInstall({
      baseUrl: cloud.baseUrl,
      secrets: cloud.kv,
      marker: { exists: () => exists, create: () => {} },
    });
    // After the forgetting: a start cut short between the two does it again.
    if (!exists) await files.write(marker, new Uint8Array(0));
  }

  const hostedPath = (userId: string) => databasePath(hostedDatabaseName(userId));
  const copies: AccountCopies = {
    async list() {
      const found = await files.list(folders.library);
      return found.flatMap(({ name }) => HOSTED_DATABASE.exec(name)?.[1] ?? []);
    },
    exists: (userId) => files.exists(hostedPath(userId)),
    open: (userId) => openStore(hostedPath(userId), "synced"),
    async remove(userId) {
      await files.remove(accountImages(userId));
      // The database goes last, so a removal cut short is found and finished at the next start.
      for (const suffix of [...SIDE_FILES, ""]) await files.remove(hostedPath(userId) + suffix);
    },
  };

  const keepOutOfBackups = (userId: string) =>
    files
      .excludeFromBackup([
        ...["", ...SIDE_FILES].map((suffix) => hostedPath(userId) + suffix),
        accountImages(userId),
      ])
      .catch((error: unknown) => console.warn("Keeping notes out of backups", error));

  const images = imageFiles();
  async function openLocalNotes() {
    const store = await openStore(databasePath(LOCAL_DATABASE), "local");
    return orClose(store, () => openLocalWorkspace(store, images));
  }
  async function openLocal(): Promise<Core> {
    const workspace = await openLocalNotes();
    return assembleCore(workspace, null, createLocalImages(workspace, images));
  }

  const push =
    cloud &&
    createPush({
      session: cloud.session,
      kv: cloud.kv,
      native: nativePush,
      newId: () => crypto.randomUUID(),
    });
  const passages = createPassages();
  const logPath = `${folders.library}/sync-log.json`;
  const syncLog = createSyncLog({
    async read() {
      const data = await files.read(logPath);
      return data && new TextDecoder().decode(data);
    },
    write: (json) => files.write(logPath, new TextEncoder().encode(json)),
  });

  async function openHosted(workspaceId: string): Promise<Core> {
    if (!cloud) throw new Error("This build has no hosted workspaces");
    const hosted = await openHostedWorkspace({
      session: cloud.session,
      workspaceId,
      openStore: ({ dbFilename, mode }) => openStore(databasePath(dbFilename), mode),
      ...(PHOTOS_ON ? { files: imageFiles(accountImages(cloud.session.user()!.id)) } : {}),
    });
    await keepOutOfBackups(hosted.userId);
    const core = await assembleCore(hosted, hosted);
    const offKept = hosted.onKept(() => host.emit("kept", "null"));
    const offReopen = hosted.needsReopen.subscribe((reopen) => {
      if (reopen) void openWorkspace(LOCAL);
    });
    const offRefusal = onRefusal(hosted.status, (count) =>
      tell({
        type: "toast",
        style: "error",
        message: count === 1 ? "A change could not be saved" : "Some changes could not be saved",
        detail: null,
        show: "workspaces",
      }),
    );
    const offLog = syncLog.follow(hosted);
    push?.check().catch((error: unknown) => console.warn("Notifications", error));
    // The pages on the phone show without waiting for the network.
    hosted.start().catch((error: unknown) => console.warn("Sync did not start", error));
    return {
      ...core,
      close() {
        offReopen();
        offKept();
        offRefusal();
        offLog();
        return core.close();
      },
    };
  }

  const coreHost = createCoreHost((scope) =>
    scope.kind === "hosted" ? openHosted(scope.workspaceId) : openLocal(),
  );

  // Opens a workspace, now and at the next launch.
  async function openWorkspace(scope: WindowScope): Promise<void> {
    // Only the next start needs it: a keychain that takes nothing must not leave the pages without a workspace.
    await cloud?.scopes
      .set(scope)
      .catch((error: unknown) => console.warn("Keeping the choice of workspace", error));
    // While the workspace can still store them.
    await leaveTexts("removed");
    await coreHost.open(scope);
  }

  const account: AccountOnPhone | null = cloud && {
    session: cloud.session,
    kv: cloud.kv,
    copies,
    coreHost,
    openLocal: () => openWorkspace(LOCAL),
    push,
    passages,
    forgetNetwork: () => native("network.forget"),
  };

  const captures = createCaptures({
    coreHost,
    session: cloud?.session ?? null,
    folder: sharedFolder,
    files: queueFiles,
    images,
    openLocal: openLocalNotes,
    onReport: report,
    reloadWidgets,
  });
  const taps = createNotificationTaps({
    userId: () => cloud?.session.user()?.id ?? null,
    coreHost,
    openHosted: (workspaceId) => openWorkspace({ kind: "hosted", workspaceId }),
    show: ({ documentId, threadId }) => tell({ type: "open", page: documentId, thread: threadId }),
  });

  // The page on screen, in the workspace that is open.
  let looking: { core: Core; visits: Visits; offInside: () => void } | null = null;
  const lookAway = () => {
    looking?.visits.close();
    looking?.offInside();
    looking = null;
  };
  coreHost.subscribe(lookAway);
  function shown(page: string | null) {
    const state = coreHost.getSnapshot();
    if (state.kind !== "open") return;
    const { core } = state;
    looking ??= { core, visits: createVisits(core), offInside: () => {} };
    looking.visits.shown(page);
    looking.offInside();
    looking.offInside = page ? prefetchInside(core, page) : () => {};
  }

  return {
    setup,
    cloud,
    coreHost,
    openWorkspace,
    passages,
    captures,
    syncLog,
    shown,
    push,
    // What a notification that was tapped carries.
    tapped(data: unknown) {
      const target = pushTarget(data);
      if (target) taps.tapped(target);
    },
    signOutHere: async (options?: { discard?: boolean }) => {
      if (account) await signOutHere(account, options);
    },
    accountChanged: async (previousUserId: string | null) => {
      if (account) await accountChanged(account, previousUserId);
    },
    googleSignIn: (again?: Again): Promise<SessionUser | null> =>
      signInWithGoogle(cloud!.session, cloud!.kv, openAuthSession, again),
    appleSignIn: (again?: Again) =>
      signInWithApple(cloud!.session, (nonce) => askApple(nonce, !again), again),

    async start() {
      // Of a sign-in that the end of the app cut short: nothing waits for its return any more.
      await cloud?.kv.delete("lydie.pending-sign-in").catch(() => {});
      await coreHost.open(
        cloud ? () => startingScope({ ...cloud, copies, settleInstall, local: LOCAL }) : LOCAL,
      );
    },
    // Asked for where the workspace could not be opened, so also when the choice cannot be kept.
    async openLocalNow() {
      await leaveTexts("removed");
      await cloud?.scopes
        .set(LOCAL)
        .catch((error: unknown) => console.warn("Keeping the choice of workspace", error));
      await coreHost.open(LOCAL);
    },
    // Resolves when what was typed is stored: the system gives a few seconds.
    async background() {
      await leaveTexts("covered");
      const state = coreHost.getSnapshot();
      if (state.kind !== "open") return;
      const { store, hosted } = state.core;
      // A title or a property that was just left.
      await written(store).catch((error: unknown) => console.warn("Storing changes", error));
      if (!hosted) return;
      let marked = Promise.resolve();
      await leaveForeground(hosted, () => {
        marked = keepOutOfBackups(hosted.userId).then(() => {});
      });
      await marked;
    },
    foreground() {
      const state = coreHost.getSnapshot();
      if (state.kind === "open") state.core.hosted?.resume();
      // It may have been changed in the system's settings meanwhile.
      if (state.kind === "open" && state.core.hosted)
        push?.check().catch((error: unknown) => console.warn("Notifications", error));
      captures.foreground();
    },
  };
}
