// Opens the workspace on this device: the native database, the runtime over it and what the
// screens read. Started when the bundle is evaluated (index.ts), not when React first renders.
import { openNativeStore } from "@lydie/store/react-native";
import { createSignedOutUsers, hostedDatabaseName } from "@lydie/sync";
import type { WindowScope } from "@lydie/sync";
import { open as openDatabase } from "@op-engineering/op-sqlite";
import { requireOptionalNativeModule } from "expo";
import { File } from "expo-file-system";
import { Alert, AppState } from "react-native";

import { assembleCore, createCoreHost, orClose } from "./core-host";
import type { Core } from "./core-host";
import {
  forgetSignedOut,
  leaveForeground,
  openHostedWorkspace,
  removeOrphans,
  signOut,
} from "./hosted-workspace";
import type { AccountCopies } from "./hosted-workspace";
import { push } from "./inbox-push-native";
import { createLocalImages } from "./local-images";
import { accountImages, createImageFiles } from "./local-images-native";
import { openLocalWorkspace } from "./local-workspace";
import { PHOTOS_ON } from "./photos";
import { cloud } from "./session-native";
import { threadsView } from "./threads-view";

export type { Core } from "./core-host";

export const LOCAL: WindowScope = { kind: "local", workspaceId: null };

// Null when this phone has no database for the account. Read-only: never creates the file.
function databasePath(userId: string): string | null {
  try {
    const db = openDatabase({ name: hostedDatabaseName(userId), readOnly: true });
    const path = db.getDbPath();
    db.close();
    return path;
  } catch {
    return null;
  }
}

const LOCAL_DATABASE = "lydie-local.db";
const HOSTED_DATABASE = /^lydie-hosted-(.+)\.sqlite$/;

// What only native code can do for an account's data; absent until the module has it (AGENTS.md).
type AccountNative = {
  // Keeps files out of the device's backups. By path, for files that exist.
  excludeFromBackup?(paths: string[]): void;
  // Forgets the images and responses kept from the network.
  clearNetworkCaches?(): void;
  // Starts the engine of hosted pages, so that the first one opened does not wait for it.
  prepareHosted?(): void;
};
const native = requireOptionalNativeModule<AccountNative>("Plume");

function keepOutOfBackups(userId: string) {
  try {
    const path = databasePath(userId);
    // SQLite makes the last two again when it opens, without the mark.
    if (path) native?.excludeFromBackup?.([path, `${path}-wal`, `${path}-shm`]);
    const images = accountImages(userId);
    if (images.exists) native?.excludeFromBackup?.([decodeURI(images.uri.replace("file://", ""))]);
  } catch (error) {
    // Tried again each time the app leaves the foreground.
    console.warn("Keeping notes out of backups", error);
  }
}

const copies: AccountCopies = {
  async list() {
    let folder: string;
    try {
      // op-sqlite puts every database in one folder, and says which only for one that is open.
      const db = openDatabase({ name: LOCAL_DATABASE, readOnly: true });
      folder = db.getDbPath();
      db.close();
    } catch {
      return [];
    }
    const { parentDirectory } = new File(`file://${encodeURI(folder)}`);
    return parentDirectory.list().flatMap(({ name }) => HOSTED_DATABASE.exec(name)?.[1] ?? []);
  },
  exists: async (userId) => databasePath(userId) !== null,
  open: (userId) => openNativeStore({ dbFilename: hostedDatabaseName(userId), mode: "synced" }),
  async remove(userId) {
    const images = accountImages(userId);
    if (images.exists) images.delete();
    const path = databasePath(userId);
    if (!path) return;
    // op-sqlite's own `delete` leaves the write-ahead log, which has the account's rows too. The
    // database goes last, so a removal cut short is found and finished at the next start.
    for (const suffix of ["-wal", "-shm", "-journal", ""]) {
      const file = new File(`file://${encodeURI(path + suffix)}`);
      if (file.exists) file.delete();
    }
  },
};

async function openLocal(): Promise<Core> {
  const store = await openNativeStore({ dbFilename: LOCAL_DATABASE });
  const files = createImageFiles();
  const workspace = await orClose(store, () => openLocalWorkspace(store, files));
  return assembleCore(workspace, null, createLocalImages(workspace, files));
}

async function openHosted(workspaceId: string): Promise<Core> {
  if (!cloud) throw new Error("This build has no hosted workspaces");
  const hosted = await openHostedWorkspace({
    session: cloud.session,
    workspaceId,
    openStore: openNativeStore,
    ...(PHOTOS_ON ? { files: createImageFiles(accountImages(cloud.session.user()!.id)) } : {}),
  });
  const userId = hosted.userId;
  keepOutOfBackups(userId);
  native?.prepareHosted?.();
  const core = await assembleCore(hosted, hosted);
  const offKept = hosted.onKept(() =>
    Alert.alert(
      "A page is gone",
      "What you wrote on it was not sent. It is kept on this phone, under Workspaces.",
    ),
  );
  const offReopen = hosted.needsReopen.subscribe((reopen) => {
    if (reopen) void openWorkspace(LOCAL);
  });
  const foreground = AppState.addEventListener("change", (state) => {
    if (state === "active") hosted.resume();
    else {
      leaveForeground(hosted, () => keepOutOfBackups(userId)).catch((error: unknown) =>
        console.warn("Storing pages", error),
      );
    }
  });
  // The pages on the phone show without waiting for the network.
  hosted.start().catch((error: unknown) => console.warn("Sync did not start", error));
  push?.check().catch((error: unknown) => console.warn("Notifications", error));
  return {
    ...core,
    close() {
      offReopen();
      offKept();
      foreground.remove();
      return core.close();
    },
  };
}

export const coreHost = createCoreHost((scope) =>
  scope.kind === "hosted" ? openHosted(scope.workspaceId) : openLocal(),
);

// Opens a workspace, now and at the next launch.
export async function openWorkspace(scope: WindowScope): Promise<void> {
  await cloud?.scopes.set(scope);
  await coreHost.open(scope);
}

export async function signOutHere(options: { discard?: boolean } = {}): Promise<void> {
  if (!cloud) return;
  const state = coreHost.getSnapshot();
  await signOut({
    session: cloud.session,
    kv: cloud.kv,
    copies,
    open: state.kind === "open" ? state.core.hosted : null,
    async leave() {
      // While the session can still tell the server.
      await push?.turnOff();
      threadsView.clear();
      await openWorkspace(LOCAL);
    },
    ...options,
  });
  native?.clearNetworkCaches?.();
}

// After a sign-in: when it is another account than before, the one before leaves the phone too.
export async function accountChanged(previousUserId: string | null): Promise<void> {
  if (!cloud || !previousUserId || cloud.session.user()?.id === previousUserId) return;
  await openWorkspace(LOCAL);
  await createSignedOutUsers(cloud.kv).add(previousUserId);
  await forgetSignedOut({ session: cloud.session, kv: cloud.kv, copies });
}

async function start(): Promise<void> {
  let scope = LOCAL;
  if (cloud) {
    try {
      const { session, kv, scopes } = cloud;
      await cloud.settleInstall();
      const state = await session.load();
      // Not waited for: offline, or on a slow network, what is on the phone opens at once.
      void session.check();
      await forgetSignedOut({ session, kv, copies });
      await removeOrphans({ session, copies });
      ({ scope } = await scopes.choose(state, LOCAL));
    } catch (error) {
      console.error("The account could not be read", error);
    }
  }
  await coreHost.open(scope);
}

void start();
