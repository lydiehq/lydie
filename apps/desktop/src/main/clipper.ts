// The web clipper's way to folders (LYD-538): registers the relay with the browsers, listens for
// it, and serves the protocol from the folders' vaults, while a Lydie admin is signed in
// (clipper-gate.ts). Unpackaged runs (development, tests) only with LYDIE_CLIPPER_HOSTS, the
// NativeMessagingHosts folders to write.
import { statSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { delimiter, join } from "node:path";

import { CLIPPER_EXTENSION_IDS } from "@lydie/contract";
import type { Observable, SessionState } from "@lydie/sync";
import { app } from "electron";

import type { AppLock } from "./app-lock.ts";
import { createClipperApp } from "./clipper-app.ts";
import { clipperAccess, followAdmin } from "./clipper-gate.ts";
import type { AllowedExtensions } from "./clipper-hosts.ts";
import { isChromeExtensionId } from "./clipper-hosts.ts";
import { startClipperServer } from "./clipper-server.ts";
import type { ClipperServer } from "./clipper-server.ts";
import {
  launchCommand,
  regExeRegistry,
  relayFileName,
  setUpClipper,
  unregisterClipper,
} from "./clipper-setup.ts";
import type { ClipperSetup } from "./clipper-setup.ts";
import { flatpakAppId } from "./flatpak.ts";
import type { StateStore } from "./state-store.ts";
import type { VaultManager } from "./vaults.ts";
import type { WindowManager } from "./windows.ts";

// An app the relay started, with no window opened since, quits this long after the last relay
// left: it was there only for the clips. LYDIE_CLIPPER_IDLE_MS (unpackaged) shortens it for tests.
const IDLE_QUIT_MS = 60_000;

// Variables an unpackaged run passes on to the app the relay starts (its profile, its web build).
const PASSED_ON = [
  "LYDIE_USER_DATA",
  "LYDIE_WEB_DIST",
  "LYDIE_BACKGROUND",
  "LYDIE_API_URL",
  "LYDIE_CLIPPER",
  "LYDIE_CLIPPER_HOSTS",
  "LYDIE_CLIPPER_EXTENSION_IDS",
  "LYDIE_CLIPPER_IDLE_MS",
];

export type ClipperOptions = {
  mainDir: string;
  windows: () => WindowManager | null;
  vaults: VaultManager;
  store: StateStore;
  appLock: AppLock;
  // The signed-in account, and when the stored one has been read (`HostedManager`).
  session: Observable<SessionState>;
  sessionReady: Promise<unknown>;
  // Opens (or brings forward) the folder's window.
  show: (folder: string) => Promise<void>;
  // Started with `--clipper`: no window was asked for.
  startedForClipper: boolean;
  // Whether a windowless app should quit (it would leave no sign of itself).
  windowlessQuits: () => boolean;
};

export type Clipper = {
  // The folder list changed (a window opened or closed, the lock changed).
  refresh(): void;
  close(): Promise<void>;
};

export function allowedExtensions(env: Record<string, string | undefined>): AllowedExtensions {
  // Unpacked builds have ids of their own (from their folder, or a manifest `key`).
  const extra = (env.LYDIE_CLIPPER_EXTENSION_IDS ?? "")
    .split(",")
    .map((id) => id.trim())
    .filter(isChromeExtensionId);
  return {
    chrome: [...new Set([...CLIPPER_EXTENSION_IDS.chrome, ...extra])],
    firefox: [...CLIPPER_EXTENSION_IDS.firefox],
  };
}

// Never throws: the app starts whatever happens here.
export async function startClipper(options: ClipperOptions): Promise<Clipper | null> {
  try {
    return await start(options);
  } catch (error) {
    console.error("[lydie] the web clipper's folders are off:", error);
    return null;
  }
}

async function start(options: ClipperOptions): Promise<Clipper | null> {
  const env = process.env;
  const testHostDirs = app.isPackaged
    ? undefined
    : env.LYDIE_CLIPPER_HOSTS?.split(delimiter).filter(Boolean);
  const access = clipperAccess({
    packaged: app.isPackaged,
    flatpak: flatpakAppId() !== null,
    testHosts: !!testHostDirs?.length,
    env,
  });
  if (access === "off") return null;

  const platform = process.platform;
  const relaySource = app.isPackaged
    ? join(process.resourcesPath, "clipper-host", relayFileName(platform))
    : join(
        options.mainDir,
        "../../native/build/clipper-host",
        `${platform}-${process.arch}`,
        relayFileName(platform),
      );
  const allowed = allowedExtensions(env);
  const place = {
    platform,
    dataDir: app.getPath("userData"),
    home: homedir(),
    env,
    ...(testHostDirs ? { testHostDirs } : {}),
    ...(platform === "win32" ? { registry: regExeRegistry } : {}),
  };
  const setupOptions = {
    ...place,
    tmpdir: tmpdir(),
    relaySource,
    launch: launchCommand({
      platform,
      execPath: process.execPath,
      packaged: app.isPackaged,
      appPath: app.getAppPath(),
      ...(env.APPIMAGE ? { appImage: env.APPIMAGE } : {}),
    }),
    launchEnv: app.isPackaged
      ? []
      : PASSED_ON.filter((key) => env[key]).map((key) => `${key}=${env[key]}`),
    allowed,
  };

  const clipperApp = createClipperApp({
    version: app.getVersion(),
    home: homedir(),
    locked: () => options.appLock.state().locked,
    openFolders: () => {
      const windows = options.windows();
      const last = windows?.lastFocused("app");
      const contexts = windows?.all() ?? [];
      const ordered = last ? [last, ...contexts.filter((c) => c !== last)] : contexts;
      return ordered.flatMap((c) => (c.scope.kind === "local" ? [c.scope.folder.id] : []));
    },
    recentFolders: () => options.store.recentFolders(),
    isDirectory: (path) => {
      try {
        return statSync(path).isDirectory();
      } catch {
        return false;
      }
    },
    acquire: async (folder, holder) => {
      const host = await options.vaults.acquire(folder, holder);
      return {
        workspaceId: host.vault.workspaceId,
        runtime: host.vault.runtime,
        blob: host.vault.blob,
      };
    },
    release: (holder) => options.vaults.release(holder),
    show: options.show,
  });

  const idleMs = (!app.isPackaged && Number(env.LYDIE_CLIPPER_IDLE_MS)) || IDLE_QUIT_MS;
  let windowless = options.startedForClipper;
  let idleTimer: NodeJS.Timeout | null = null;
  let server: ClipperServer | null = null;
  const idleCheck = () => {
    if (idleTimer) clearTimeout(idleTimer);
    idleTimer = null;
    if (!windowless || (server?.connections() ?? 0) > 0) return;
    idleTimer = setTimeout(() => {
      if (windowless && options.windowlessQuits()) app.quit();
    }, idleMs);
  };
  app.on("browser-window-created", () => {
    if (!windowless) return;
    windowless = false;
    idleCheck();
    if (process.platform === "darwin" && !env.LYDIE_BACKGROUND) app.setActivationPolicy("regular");
  });

  let setup: ClipperSetup | null = null;
  let registerTimer: NodeJS.Timeout | null = null;
  let registering: Promise<void> = Promise.resolve();
  const refresh = () => {
    if (server) setup?.writeCached(clipperApp.cached());
  };
  const stop = async () => {
    if (registerTimer) clearTimeout(registerTimer);
    await registering;
    await server?.close();
    server = null;
    await clipperApp.close();
  };
  const register = async (current: ClipperSetup) => {
    try {
      for (const { browser, error } of await current.register()) {
        if (error) console.warn(`[lydie] clipper: ${browser}: ${error}`);
      }
    } catch (error) {
      console.warn("[lydie] could not register the clipper's host", error);
    }
  };

  const turnOn = async () => {
    const current = setUpClipper(setupOptions);
    setup = current;
    if (!current.relay) {
      console.warn("[lydie] this build has no clipper relay; folders stay hidden");
    }
    server = await startClipperServer({
      path: current.socket,
      secret: current.secret,
      allowed: () => allowed,
      app: {
        ...clipperApp,
        folders: async () => {
          refresh();
          return clipperApp.folders();
        },
      },
      onConnections: idleCheck,
      onError: (error) => console.warn("[lydie] clipper connection:", error),
    });
    refresh();
    // After the first window: writing into the browsers' folders is not on the way to it.
    registerTimer = setTimeout(() => (registering = register(current)), 1500);
    registerTimer.unref();
  };
  const turnOff = async () => {
    await stop();
    for (const { browser, error } of await unregisterClipper(place)) {
      if (error) console.warn(`[lydie] clipper: ${browser}: ${error}`);
    }
  };
  const gate = followAdmin({
    access,
    session: options.session,
    ready: options.sessionReady,
    on: () => turnOn().finally(idleCheck),
    off: () => turnOff().finally(idleCheck),
    onError: (error) => console.error("[lydie] the web clipper's folders are off:", error),
  });
  options.appLock.onChange(refresh);

  return {
    refresh,
    close: async () => {
      if (idleTimer) clearTimeout(idleTimer);
      await gate.close();
      await stop();
    },
  };
}
