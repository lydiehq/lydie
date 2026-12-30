import { readFileSync, statSync } from "node:fs";
import { basename, join, resolve } from "node:path";
import { Worker } from "node:worker_threads";

// electron-vite's `?modulePath`: the built file's path, a default export oxlint cannot see.
// oxlint-disable-next-line import/default
import extractWorkerPath from "@lydie/bridge-fs/extract-worker?modulePath";
import { DEFAULT_QUICK_CAPTURE, openAction, QUICK_CAPTURE_ACTION } from "@lydie/platform";
import type { AppInfo, Capabilities, OperatingSystem, WorkspaceScope } from "@lydie/platform";
import {
  app,
  BrowserWindow,
  clipboard,
  dialog,
  globalShortcut,
  Menu,
  session,
  shell,
} from "electron";

import { APP_SCHEME, DEEP_LINK_SCHEME, DIAGNOSTICS_HOST, WEB_HOST } from "../shared/bootstrap.ts";
import { agentsFromEnv, chatHost, createAgents, registerAgentsService } from "./agents.ts";
import { createAppLock } from "./app-lock-system.ts";
import { startClipper } from "./clipper.ts";
import type { Clipper } from "./clipper.ts";
import { registerDiagnosticsService } from "./diagnostics-service.ts";
import { DownloadTracker } from "./downloads.ts";
import { saveExportDialog } from "./export-dialog.ts";
import { flatpakAppId } from "./flatpak.ts";
import { registerHandlers } from "./handlers.ts";
import { HostedManager } from "./hosted.ts";
import { allInTime } from "./in-time.ts";
import { checkDownloadUrl, createOriginPolicy } from "./ipc-validation.ts";
import { KeepRunning } from "./keep-running.ts";
import { parseLaunchArgs } from "./launch-args.ts";
import type { LaunchArgs } from "./launch-args.ts";
import { registerAppImageScheme } from "./linux-scheme.ts";
import { reportMeasurements } from "./measure.ts";
import { applyWindowMenu, attachEditContextMenu, defaultMenu, setDockMenu } from "./menus.ts";
import { handleAppScheme, registerAppScheme } from "./protocol.ts";
import { runProgram } from "./run-program.ts";
import { SecretStore } from "./secrets.ts";
import { hardenSessions } from "./security.ts";
import { SendTo } from "./send-to.ts";
import { ServiceRegistry } from "./services.ts";
import { ShortcutRegistry } from "./shortcuts.ts";
import { listenForReturn } from "./sign-in-return.ts";
import { spellCheckerLanguages } from "./spellcheck.ts";
import { StateStore } from "./state-store.ts";
import { loadTrackpad } from "./trackpad.ts";
import { createTray } from "./tray.ts";
import { createUpdater } from "./updater.ts";
import { noFolder, registerVaultServices, VaultManager } from "./vaults.ts";
import { preloadPath, WindowManager } from "./windows.ts";
import type { WindowContext, WindowKind } from "./windows.ts";

// Bundled into one file, so this runs right after Electron loads the main script.
const mainStartedAt = Date.now();
const mainDir = import.meta.dirname;
const devWebUrl = app.isPackaged ? undefined : process.env.LYDIE_WEB_URL;
const devRendererUrl = app.isPackaged ? undefined : process.env.ELECTRON_RENDERER_URL;
const diagnosticsAllowed = !app.isPackaged;
// Test runs: no Dock icon and windows never take focus, so they do not interrupt whoever is
// working on the machine. Playwright drives the pages over CDP, which needs no OS focus.
const background = !app.isPackaged && !!process.env.LYDIE_BACKGROUND;
// Started by the web clipper's relay: no window and, on macOS, no Dock icon until one opens.
const startedForClipper = process.argv.includes("--clipper");
if ((background || startedForClipper) && process.platform === "darwin") {
  app.setActivationPolicy("accessory");
}
// A window the system reports as hidden behind others gets no frames, so CSS transitions never
// finish and React Aria never removes a closing dialog. Playwright's own Chromium sets these too.
if (background) {
  app.commandLine.appendSwitch("disable-backgrounding-occluded-windows");
  app.commandLine.appendSwitch("disable-renderer-backgrounding");
}

// Tests and the dev script point userData elsewhere so they never touch a real profile.
if (process.env.LYDIE_USER_DATA) app.setPath("userData", resolve(process.env.LYDIE_USER_DATA));
else if (!app.isPackaged) app.setPath("userData", join(app.getPath("appData"), "Lydie Dev"));

// Windows: taskbar grouping, the jump list and notifications go by this id, which must be
// electron-builder's appId (the installer's shortcut carries it). Development runs get their own.
if (process.platform === "win32") {
  app.setAppUserModelId(app.isPackaged ? "co.lydie.app" : "co.lydie.app.dev");
}
// Linux: the desktop file (electron-builder's `executableName` "lydie"), which the taskbar's icon
// and `setAsDefaultProtocolClient` (xdg-settings) use. Flatpak exports it under the app id.
const flatpakId = process.platform === "linux" ? flatpakAppId() : null;
if (process.platform === "linux") app.setDesktopName(`${flatpakId ?? "lydie"}.desktop`);

registerAppScheme();

// Quitting closes databases and watchers and waits for queued file writes: `will-quit` lets the
// app exit only once that is done.
type AppPhase = "running" | "closing" | "closed";
const QUIT_MS = 15_000;

// `restoring`: the folder is the last workspace, not one the user asked for; if it cannot be opened,
// the start screen shows instead of an error.
type LaunchRequest = LaunchArgs & { restoring?: boolean };

const isDirectory = (path: string) => {
  try {
    return statSync(path).isDirectory();
  } catch {
    return false;
  }
};

// The first launch's `process.argv`, or a second instance's argv and working directory (Windows
// and Linux deliver deep links and folders this way; macOS uses `open-url`/`open-file`).
function parseArgs(argv: readonly string[], cwd = process.cwd()): LaunchRequest {
  const request: LaunchRequest = parseLaunchArgs(argv, {
    scheme: DEEP_LINK_SCHEME,
    defaultApp: !!process.defaultApp,
    cwd,
    isDirectory,
  });
  request.diagnostics =
    (request.diagnostics || !!process.env.LYDIE_DIAGNOSTICS) && diagnosticsAllowed;
  return request;
}

// Shows a window in front, also when it was minimized.
function bringToFront(win: BrowserWindow) {
  if (win.isMinimized()) win.restore();
  // Wayland lets no app raise its own window: GNOME only says that "Lydie is ready". A window that is
  // shown anew does come to the front.
  if (process.platform === "linux" && onWayland() && win.isVisible() && !win.isFocused())
    win.hide();
  win.show();
  win.focus();
}

function onWayland(): boolean {
  if (app.commandLine.getSwitchValue("ozone-platform") === "x11") return false;
  return process.env.XDG_SESSION_TYPE === "wayland" || !!process.env.WAYLAND_DISPLAY;
}

if (!app.requestSingleInstanceLock()) {
  app.quit();
} else {
  void start();
}

async function start() {
  let phase: AppPhase = "running";
  let windows: WindowManager | null = null;
  let clipper: Clipper | null = null;

  // Set once the account service exists. The sign-in return (`lydie://auth/callback`) is the one
  // link the app acts on; any other brings Lydie forward.
  let openLink: ((url: string) => void) | null = null;
  app.on("open-url", (event, url) => {
    event.preventDefault();
    openLink?.(url);
  });
  // macOS "Open With" on a folder (and folders dropped on the Dock icon).
  const pendingFolders: string[] = [];
  let openFolder: ((folder: string) => void) | null = null;
  app.on("open-file", (event, path) => {
    event.preventDefault();
    if (openFolder) openFolder(path);
    else pendingFolders.push(path);
  });
  // A Flatpak's exported desktop file declares the scheme; xdg-settings cannot reach the host.
  if (app.isPackaged && !flatpakId) {
    // Windows starts `Lydie.exe -- "<link>"`: after `--` Chromium reads no switches, so a link
    // can never pass one.
    if (process.platform === "win32") {
      app.setAsDefaultProtocolClient(DEEP_LINK_SCHEME, process.execPath, ["--"]);
    } else if (process.platform === "linux" && process.env.APPIMAGE) {
      void registerAppImageScheme({
        appImage: process.env.APPIMAGE,
        scheme: DEEP_LINK_SCHEME,
      }).catch((error: unknown) =>
        console.warn(`[lydie] could not register ${DEEP_LINK_SCHEME}:// links`, error),
      );
    } else {
      app.setAsDefaultProtocolClient(DEEP_LINK_SCHEME);
    }
  }

  await app.whenReady();
  // Windows and Linux check spelling with Hunspell, in the OS locale's language only by default:
  // use every preferred system language that has a dictionary. Chromium downloads each one from
  // its CDN the first time (no text is sent). macOS uses the system's spellchecker.
  if (process.platform !== "darwin") {
    const ses = session.defaultSession;
    const languages = spellCheckerLanguages(
      app.getPreferredSystemLanguages(),
      ses.availableSpellCheckerLanguages,
    );
    if (languages.length) ses.setSpellCheckerLanguages(languages);
  }
  // Unpackaged runs are Electron.app, whose Dock icon is Electron's: show Lydie's instead, in
  // blue to tell it from the installed app.
  if (!app.isPackaged && !background) app.dock?.setIcon(join(mainDir, "../../build/icon-dev.png"));

  const os: OperatingSystem =
    process.platform === "darwin"
      ? "macos"
      : process.platform === "win32"
        ? "windows"
        : process.platform === "linux"
          ? "linux"
          : "other";
  const appInfo: AppInfo = {
    name: app.getName(),
    version: app.getVersion(),
    os,
    arch: process.arch,
    locale: app.getLocale(),
    electron: process.versions.electron,
    chrome: process.versions.chrome,
    packaged: app.isPackaged,
  };

  // Unpackaged, LYDIE_WEB_DIST serves another web build (the e2e tests' apps/web/.e2e/desktop).
  const webRoot = app.isPackaged
    ? join(process.resourcesPath, "web")
    : resolve(process.env.LYDIE_WEB_DIST ?? resolve(mainDir, "../../../web/dist"));
  const rendererRoot = resolve(mainDir, "../renderer");
  const roots: Record<string, string> = { [WEB_HOST]: webRoot };
  if (diagnosticsAllowed) roots[DIAGNOSTICS_HOST] = rendererRoot;
  handleAppScheme(roots);

  const devOrigins = [devWebUrl, devRendererUrl].filter((url): url is string => !!url);
  const policy = createOriginPolicy([
    ...Object.keys(roots).map((host) => `${APP_SCHEME}://${host}`),
    ...devOrigins,
  ]);
  // Packaged builds use the hosted service; development runs use the local core.
  const apiUrl =
    process.env.LYDIE_API_URL ??
    (app.isPackaged ? "https://api.lydie.co" : "http://localhost:4100");
  // Hosted exports and backups the windows save (`downloads:save`); every other download is blocked.
  const downloads = new DownloadTracker((url) => {
    try {
      checkDownloadUrl(url, apiUrl);
      return true;
    } catch {
      return false;
    }
  });
  hardenSessions(
    policy,
    devOrigins.map((url) => new URL(url).origin),
    (item, contentsId) => downloads.claim(item, contentsId),
  );

  const store = new StateStore(join(app.getPath("userData"), "state.json"));
  const secrets = new SecretStore(join(app.getPath("userData"), "secrets.json"));
  const services = new ServiceRegistry();
  // Hosted workspaces: the session (token in the keychain) and their synced databases.
  const hosted = new HostedManager({
    dataDir: app.getPath("userData"),
    apiUrl,
    secrets,
    packaged: app.isPackaged,
    openExternal: (url) => shell.openExternal(url),
    listenForReturn,
    // Only a packaged app has the lydie:// scheme registered, so only it can fall back to it.
    signInReturn: app.isPackaged ? `${DEEP_LINK_SCHEME}://auth/callback` : null,
    onSignedInFromBrowser: () => {
      const target = windows?.focused() ?? windows?.all()[0];
      if (target && !background) bringToFront(target.win);
    },
  });
  registerDiagnosticsService(services);
  // Chats with agents (folder windows): each agent is a process of its own, stopped with its vault.
  const agents = createAgents({
    dataDir: app.getPath("userData"),
    version: app.getVersion(),
    ...(!app.isPackaged && process.env.LYDIE_AGENTS
      ? { agents: agentsFromEnv(process.env.LYDIE_AGENTS) }
      : {}),
  });
  // Local-folder windows share one vault per folder; its database lives in userData.
  // The local MCP server of a vault is off until the user turns it on (vault service mcpSetEnabled).
  const vaults = new VaultManager({
    dataDir: app.getPath("userData"),
    onClose: (folder) => agents.closeWorkspace(folder),
    // The MCP SDK comes with `@lydie/mcp-local`: a chunk of its own, loaded with the first folder.
    mcp: async (vault) =>
      (await import("@lydie/mcp-local")).createMcpControl(vault, {
        dataDir: app.getPath("userData"),
      }),
    exports: (folder) => saveExportDialog(basename(folder)),
    extractWorker: () => new Worker(extractWorkerPath),
  });

  const updater = createUpdater((state) => windows?.broadcast("updater:state", state));
  const appLock = createAppLock(join(app.getPath("userData"), "app-lock.json"), (state) =>
    windows?.broadcast("app-lock:state", state),
  );

  const trackpad = loadTrackpad(mainDir);
  const capabilities: Capabilities = {
    os,
    customTitleBar: os === "macos",
    updater: updater.state().status !== "disabled",
    ...(trackpad ? { trackpad: true } : {}),
  };

  const urlFor = (kind: WindowKind) => {
    if (kind === "diagnostics") {
      return devRendererUrl
        ? new URL("diagnostics.html", devRendererUrl).toString()
        : `${APP_SCHEME}://${DIAGNOSTICS_HOST}/diagnostics.html`;
    }
    return devWebUrl ?? `${APP_SCHEME}://${WEB_HOST}/`;
  };

  const grantedFolders = new Set(store.recentFolders().map((folder) => folder.id));

  // Nothing opens once quitting began: its vault would never be closed.
  const openWindow = async (scope: WorkspaceScope, kind: WindowKind) => {
    if (phase !== "running") return null;
    try {
      return await windows!.open(scope, kind);
    } catch (error) {
      console.error("[lydie] could not open window", error);
      dialog.showErrorBox("Could not open window", (error as Error).message);
      return null;
    }
  };
  const openLaunchRequest = async (request: LaunchRequest) => {
    if (phase !== "running") return null;
    const kind: WindowKind = request.diagnostics ? "diagnostics" : "app";
    let scope: WorkspaceScope = { kind: "none" };
    if (request.folder) {
      try {
        const local = await windows!.localScope(resolve(request.folder));
        grantedFolders.add(local.folder.id);
        scope = local;
      } catch (error) {
        if (request.restoring) console.warn("[lydie] could not reopen the last folder", error);
        else dialog.showErrorBox("Could not open folder", (error as Error).message);
      }
    }
    const context = await openWindow(scope, kind);
    if (request.deepLink) hosted.takeSignInLink(request.deepLink);
    return context;
  };
  // A launch or Dock click without a folder reopens the last workspace.
  const withRestore = async (request: LaunchRequest): Promise<LaunchRequest> => {
    if (request.folder || request.diagnostics || request.newWindow) return request;
    const folder = store.folderToRestore(await hosted.prefersSynced().catch(() => false));
    return folder ? { ...request, folder, restoring: true } : request;
  };
  // With no window open. One at a time: a double click on the tray icon is two clicks.
  let reopening: Promise<WindowContext | null> | null = null;
  const reopenLast = () =>
    (reopening ??= withRestore({ diagnostics: false })
      .then(openLaunchRequest)
      .finally(() => (reopening = null)));
  const rememberWorkspace = (context: WindowContext) => {
    if (context.kind !== "app") return;
    if (context.scope.kind === "local") {
      store.setLastWorkspace({ kind: "folder", id: context.scope.folder.id });
    } else if (hosted.showsSynced(context.id)) {
      store.setLastWorkspace({ kind: "synced" });
    }
  };

  const menuActions = {
    newWindow: () => void openWindow({ kind: "none" }, "app"),
    quickCapture: () => quickCapture(),
    openFolder: async () => {
      const result = await dialog.showOpenDialog({
        properties: ["openDirectory", "createDirectory"],
      });
      const folder = result.filePaths[0];
      if (!result.canceled && folder) {
        await openLaunchRequest({ folder, diagnostics: false });
      }
    },
    openDiagnostics: diagnosticsAllowed
      ? () => void openWindow({ kind: "none" }, "diagnostics")
      : undefined,
    runCommand: (id: string) => {
      void lastAppWindow().then((target) => {
        if (target) windows?.deliverAction(target, id);
      });
    },
    runInFocused: (id: string) => {
      const target = windows?.focused();
      if (target?.kind === "app") windows?.deliverAction(target, id);
    },
  };
  const fallbackMenu = defaultMenu(menuActions);
  Menu.setApplicationMenu(Menu.buildFromTemplate(fallbackMenu));
  // An unpackaged run is `electron <app path>`: the jump list starts it the same way.
  setDockMenu(menuActions.newWindow, process.defaultApp ? [app.getAppPath()] : []);

  // Tests name a file that stands in for the clipboard, so a run never touches the real one.
  const clipboardFile = app.isPackaged ? undefined : process.env.LYDIE_CLIPBOARD;
  const readClipboard = () => {
    if (!clipboardFile) return clipboard.readText();
    try {
      return readFileSync(clipboardFile, "utf8");
    } catch {
      return "";
    }
  };
  windows = new WindowManager({
    store,
    preload: preloadPath(mainDir),
    urlFor,
    capabilities,
    appInfo,
    updateState: () => updater.state(),
    background,
    readClipboard,
    trackpad,
    onFocus: rememberWorkspace,
    // Start indexing while the page loads.
    onOpened: (context) => {
      rememberWorkspace(context);
      clipper?.refresh();
      if (context.scope.kind !== "local") return;
      vaults.acquire(context.scope.folder.id, context.id).catch((error: unknown) => {
        console.error("[lydie] could not open the folder's database", error);
      });
    },
    onClosed: (context) => {
      void vaults.release(context.id);
      void hosted.forget(context.id);
      clipper?.refresh();
      const key = context.key;
      if (context.kind === "app" && !windows?.all().some((c) => c.kind === "app" && c.key === key))
        windows?.closePanels(key);
    },
  });
  registerVaultServices(
    services,
    async (caller) => {
      const context = windows?.all().find((c) => c.id === caller.windowId);
      if (!context || context.scope.kind !== "local") noFolder();
      // Served from the database while the folder is indexed; writes wait for the index.
      return vaults.acquireServing(context.scope.folder.id, context.id);
    },
    (caller) => hosted.backendFor(caller.windowId),
  );
  registerAgentsService(services, agents, async (caller) => {
    const context = windows?.all().find((c) => c.id === caller.windowId);
    if (!context || context.scope.kind !== "local") noFolder();
    return chatHost(
      await vaults.acquireServing(context.scope.folder.id, context.id),
      app.getPath("userData"),
    );
  });
  hosted.register(services, {
    platformScopeOf: (windowId) => windows?.all().find((c) => c.id === windowId)?.scope ?? null,
    // "Copy to cloud" from a folder window copies the folder's workspace (read only).
    handoffSourceFor: async (windowId) => {
      const context = windows?.all().find((c) => c.id === windowId);
      if (!context || context.scope.kind !== "local") return null;
      const host = await vaults.acquire(context.scope.folder.id, context.id);
      return {
        store: host.vault.store,
        workspaceId: host.vault.workspaceId,
        blob: host.vault.blob,
      };
    },
    openHostedWindow: async () => {
      await openWindow({ kind: "none" }, "app");
    },
    // A window learns it shows a synced workspace after it was focused, when its page loads.
    scopeChosen: (windowId) => {
      const context = windows?.lastFocused("app");
      if (context?.id === windowId) rememberWorkspace(context);
    },
  });

  // Quick capture from anywhere, and the Help menu: the last window (or the last workspace,
  // reopened) gets the action; a window still loading gets it once it listens.
  const lastAppWindow = async () => windows?.lastFocused("app") ?? reopenLast();
  const captureInApp = () => {
    void lastAppWindow().then((target) => {
      if (!target || target.win.isDestroyed()) return;
      if (process.platform === "darwin") app.focus({ steal: true });
      bringToFront(target.win);
      windows?.deliverAction(target, QUICK_CAPTURE_ACTION);
    });
  };
  // With a workspace open, capture is a panel over whatever is in front, and Lydie's windows stay
  // where they are; pressed again, the panel goes. Otherwise (no window, the start screen, a
  // locked app) the app window comes forward with the box in it.
  const quickCapture = () => {
    // Quick capture is not out yet (the plugin is `adminOnly`): for anyone else the page has no
    // box to open. Unpackaged runs load every plugin.
    const session = hosted.session.state.get();
    const admin = session.status !== "signed-out" && session.user.admin === true;
    if (app.isPackaged && !admin) return;
    const target = windows?.lastFocused("app");
    const open =
      target &&
      !target.win.isDestroyed() &&
      (target.scope.kind === "local" || hosted.showsSynced(target.id));
    if (!windows || !target || !open || appLock.state().locked || phase !== "running") {
      captureInApp();
      return;
    }
    const shown = windows
      .all()
      .find((c) => c.panel && c.key === target.key && c.win.isVisible() && c.win.isFocused());
    if (shown) {
      windows.hidePanel(shown);
      return;
    }
    windows.showPanel(target.scope, QUICK_CAPTURE_ACTION).catch((error: unknown) => {
      console.error("[lydie] could not open the capture panel", error);
      captureInApp();
    });
  };
  const openInApp = (panel: WindowContext, path: string) => {
    const target = windows
      ?.all()
      .filter((c) => c.kind === "app" && c.key === panel.key && !c.win.isDestroyed());
    const last = windows?.lastFocused("app");
    const context = target?.find((c) => c.id === last?.id) ?? target?.at(-1);
    if (!context) return;
    if (!background) {
      if (process.platform === "darwin") app.focus({ steal: true });
      bringToFront(context.win);
    }
    windows?.deliverAction(context, openAction(path));
  };
  const shortcuts = new ShortcutRegistry(globalShortcut, quickCapture);
  const savedShortcut = store.quickCaptureShortcut();
  if (
    savedShortcut !== null &&
    !shortcuts.setQuickCapture(savedShortcut ?? DEFAULT_QUICK_CAPTURE)
  ) {
    console.warn(
      `[lydie] quick-capture shortcut ${savedShortcut ?? DEFAULT_QUICK_CAPTURE} is taken`,
    );
  }

  // Lydie started again with nothing to open, and the tray icon.
  const openLydie = () => {
    const target = windows?.focused() ?? windows?.lastFocused("app") ?? windows?.all()[0];
    if (target) bringToFront(target.win);
    else void reopenLast();
  };
  openLink = (url) => {
    if (!hosted.takeSignInLink(url)) openLydie();
  };
  const keepRunning = new KeepRunning({
    platform: process.platform,
    enabled: store.keepRunning(),
    save: (enabled) => store.setKeepRunning(enabled),
    createTray: () =>
      createTray({
        open: openLydie,
        newWindow: menuActions.newWindow,
        quickCapture,
        quit: () => app.quit(),
      }),
    quickCapture: () => shortcuts.quickCapture(),
    hasWindows: () => BrowserWindow.getAllWindows().length > 0,
    quit: () => app.quit(),
  });

  const sendTo = new SendTo({
    platform: process.platform,
    load: () => store.sendTargets(),
    save: (targets) => store.setSendTargets(targets),
    confirm: async (message, detail) =>
      (
        await dialog.showMessageBox({
          type: "question",
          message,
          detail,
          buttons: ["Allow", "Cancel"],
          defaultId: 1,
          cancelId: 1,
        })
      ).response === 0,
    pickProgram: async () => {
      const picked = await dialog.showOpenDialog({
        title: "Choose a program",
        properties: ["openFile"],
      });
      return picked.canceled ? null : (picked.filePaths[0] ?? null);
    },
    exec: runProgram,
    dir: join(app.getPath("temp"), "lydie-send"),
  });

  registerHandlers({
    sendTo,
    policy,
    windows,
    store,
    secrets,
    updater,
    services,
    grantedFolders,
    shortcuts,
    keepRunning,
    apiUrl,
    downloads,
    appLock,
    openInApp,
  });
  updater.startAutomaticChecks();

  app.on("browser-window-created", (_event, win) => {
    attachEditContextMenu(win);
    applyWindowMenu(win, fallbackMenu);
  });

  // Lydie started again: on Windows and Linux that is how a deep link, a folder from the file
  // manager or the jump list's New Window arrives; on any system, a plain start brings it forward.
  app.on("second-instance", (_event, argv, workingDirectory) => {
    const request = parseArgs(argv, workingDirectory);
    if (request.folder || request.newWindow) void openLaunchRequest(request);
    // The clipper's relay, racing an app that was already starting: nothing to show.
    else if (request.clipper && !request.deepLink) return;
    else if (request.deepLink) openLink?.(request.deepLink);
    else openLydie();
  });
  app.on("activate", () => {
    if (BrowserWindow.getAllWindows().length === 0) void reopenLast();
  });
  // macOS keeps running without windows (the Dock icon reopens one, and quick capture still
  // works). Windows and Linux quit, unless the tray icon shows that Lydie is running
  // (keep-running.ts): without it there would be no way to see that or to quit.
  app.on("window-all-closed", () => {
    if (keepRunning.quitsWithLastWindow()) app.quit();
  });
  // A terminate signal (logout, `kill`, a process manager) quits the same way as Cmd+Q, so the
  // databases are closed and queued file writes finish.
  for (const signal of ["SIGTERM", "SIGINT"] as const) process.on(signal, () => app.quit());
  app.on("will-quit", (event) => {
    if (phase === "closed") return;
    event.preventDefault();
    // A second quit while closing: the first one quits when it is done.
    if (phase === "closing") return;
    phase = "closing";
    shortcuts.dispose();
    keepRunning.dispose();
    void clipper?.close();
    // state.json is written here, after the windows have closed and saved their bounds, and
    // awaited: exiting in the middle of the write would leave it half written.
    const busy = vaults.busy() || hosted.busy();
    const work = {
      "Saving the state": store.flush(),
      "Closing the folders": vaults.closeAll(),
      "Closing the cloud workspaces": hosted.closeAll(),
    };
    // An app that never ends keeps its lock, and Lydie could not be started again.
    void allInTime(work, QUIT_MS).then((errors) => {
      for (const error of errors) console.error("[lydie] quitting:", error);
      if (busy && errors.length === 0) console.info("[lydie] databases closed");
      phase = "closed";
      app.quit();
    });
  });

  // Folders for the web clipper (native messaging), before the first window so a relay waiting
  // for a started app connects as soon as it can.
  clipper = await startClipper({
    mainDir,
    windows: () => windows,
    vaults,
    store,
    appLock,
    session: hosted.session.state,
    sessionReady: hosted.ready,
    show: async (folder) => {
      const context = await openLaunchRequest({ folder, diagnostics: false });
      if (!context) return;
      if (process.platform === "darwin") app.focus({ steal: true });
      bringToFront(context.win);
    },
    startedForClipper,
    windowlessQuits: () => process.platform === "darwin" || keepRunning.quitsWithLastWindow(),
  });

  const launch = parseArgs(process.argv);
  if (!launch.folder && pendingFolders.length > 0) launch.folder = pendingFolders.shift();
  const first =
    launch.clipper && !launch.folder && !launch.deepLink
      ? null
      : await openLaunchRequest(await withRestore(launch));
  openFolder = (folder) => void openLaunchRequest({ folder, diagnostics: false });
  for (const folder of pendingFolders.splice(0)) openFolder(folder);
  if (process.env.LYDIE_MEASURE && first) {
    void reportMeasurements(first.win, mainStartedAt);
  }
}
