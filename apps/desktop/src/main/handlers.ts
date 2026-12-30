import { realpath, writeFile } from "node:fs/promises";
import { basename, join } from "node:path";

import { PlatformError, toPlatformError } from "@lydie/platform";
import type { FolderRef } from "@lydie/platform";
import { app, dialog, ipcMain, nativeTheme, shell } from "electron";

import type { InvokeChannel, InvokeOutput } from "../shared/ipc-contract.ts";
import type { AppLock } from "./app-lock.ts";
import { downloadName } from "./downloads.ts";
import type { DownloadTracker } from "./downloads.ts";
import {
  checkDownloadUrl,
  checkExternalUrl,
  checkSender,
  parseInput,
  rendererSecrets,
} from "./ipc-validation.ts";
import type { OriginPolicy, ParsedInput } from "./ipc-validation.ts";
import type { KeepRunning } from "./keep-running.ts";
import { netGetText } from "./net-get.ts";
import { htmlToPdf } from "./pdf.ts";
import type { SecretStore } from "./secrets.ts";
import type { SendTo } from "./send-to.ts";
import type { ServiceRegistry } from "./services.ts";
import type { ShortcutRegistry } from "./shortcuts.ts";
import type { StateStore } from "./state-store.ts";
import type { UpdaterController } from "./updater.ts";
import type { WindowContext, WindowManager } from "./windows.ts";

export type HandlerDeps = {
  policy: OriginPolicy;
  windows: WindowManager;
  store: StateStore;
  secrets: SecretStore;
  updater: UpdaterController;
  services: ServiceRegistry;
  // Folders the user chose (picker, recent list, command line). A page can only open a window on
  // one of these, so a compromised page cannot bind itself to an arbitrary directory.
  grantedFolders: Set<string>;
  shortcuts: ShortcutRegistry;
  keepRunning: KeepRunning;
  sendTo: SendTo;
  // The hosted API, the only origin `downloads:save` fetches from.
  apiUrl: string;
  downloads: DownloadTracker;
  appLock: AppLock;
  // Shows a path in an app window on the panel's workspace, in front.
  openInApp(panel: WindowContext, path: string): void;
};

export function registerHandlers(deps: HandlerDeps) {
  const { windows, policy } = deps;

  function handle<C extends InvokeChannel>(
    channel: C,
    handler: (
      input: ParsedInput<C>,
      context: WindowContext,
    ) => Promise<InvokeOutput<C>> | InvokeOutput<C>,
  ) {
    ipcMain.handle(channel, async (event, raw: unknown) => {
      try {
        const context = windows.fromContents(event.sender.id);
        const frame = event.senderFrame;
        checkSender(
          {
            frameUrl: frame?.url ?? null,
            isMainFrame: !!frame && frame.parent === null,
            knownWindow: !!context,
          },
          policy,
        );
        return await handler(parseInput(channel, raw), context as WindowContext);
      } catch (error) {
        // Only the message crosses IPC; PlatformError carries its code in it.
        throw toPlatformError(error);
      }
    });
  }

  handle("folders:pick", async ({ title }, context) => {
    const result = await dialog.showOpenDialog(context.win, {
      title,
      properties: ["openDirectory", "createDirectory"],
    });
    const chosen = result.filePaths[0];
    if (result.canceled || !chosen) return null;
    const real = await realpath(chosen);
    deps.grantedFolders.add(real);
    return { id: real, name: basename(real), path: real } satisfies FolderRef;
  });
  handle("folders:recent", () => deps.store.recentFolders());
  handle("folders:forget", ({ id }) => {
    deps.store.forgetRecent(id);
    deps.grantedFolders.delete(id);
  });

  handle("dialogs:save-file", async ({ defaultName, content, filters }, context) => {
    const result = await dialog.showSaveDialog(context.win, { defaultPath: defaultName, filters });
    if (result.canceled || !result.filePath) return false;
    await writeFile(result.filePath, content);
    return true;
  });

  handle("downloads:save", async ({ id, url, filename }, context) => {
    const link = checkDownloadUrl(url, deps.apiUrl).href;
    const picked = await dialog.showSaveDialog(context.win, {
      defaultPath: join(app.getPath("downloads"), downloadName(filename)),
      filters: [{ name: "Zip archive", extensions: ["zip"] }],
    });
    if (picked.canceled || !picked.filePath) return { status: "cancelled" } as const;
    const contents = context.win.webContents;
    return deps.downloads.expect(
      {
        contentsId: contents.id,
        url: link,
        path: picked.filePath,
        onProgress: (progress) => windows.send(context, "downloads:progress", { id, ...progress }),
      },
      () => contents.downloadURL(link),
    );
  });

  // A panel's page closing it hides it: the window is kept for the next capture.
  handle("window:close", (_input, c) => (c.panel ? windows.hidePanel(c, true) : c.win.close()));
  handle("panel:open-in-app", ({ path }, c) => {
    if (!c.panel) throw new PlatformError("permission-denied", "Not a panel");
    deps.openInApp(c, path);
  });
  handle("panel:copied", (_input, c) => c.panel?.copied ?? null);
  handle("panel:set-height", ({ height }, c) => {
    if (!c.panel) throw new PlatformError("permission-denied", "Not a panel");
    windows.setPanelHeight(c, height);
  });
  handle("window:set-title", ({ title }, c) => c.win.setTitle(title));
  handle("window:open", async ({ scope, replace, route }, context) => {
    if (scope.kind === "local") {
      const real = await realpath(scope.folder.id).catch(() => null);
      if (!real) throw new PlatformError("not-found", "The folder was moved or deleted");
      if (!deps.grantedFolders.has(real)) {
        throw new PlatformError("permission-denied", "Pick the folder before opening it");
      }
    }
    const opened = await windows.open(scope, context.kind, route ? { route } : {});
    if (replace && opened !== context) context.win.close();
  });

  handle("shell:open-external", ({ url }) => shell.openExternal(checkExternalUrl(url).toString()));
  handle("net:get-text", ({ url }) => netGetText(url));
  handle("pdf:from-html", ({ html, options }) => htmlToPdf(html, options));
  handle("send-to:targets", () => deps.sendTo.targets());
  handle("send-to:add", (input) => deps.sendTo.add(input));
  handle("send-to:remove", ({ id }) => deps.sendTo.remove(id));
  handle("send-to:run", ({ id, files }) => deps.sendTo.run(id, files));
  // App-wide: native menus and dialogs, and new windows' background, follow the app's theme.
  handle("app:set-color-scheme", ({ scheme }) => {
    nativeTheme.themeSource = scheme;
  });

  const secrets = rendererSecrets(deps.secrets);
  handle("secrets:get", ({ key }) => secrets.get(key));
  handle("secrets:set", ({ key, value }) => secrets.set(key, value));
  handle("secrets:delete", ({ key }) => secrets.delete(key));

  handle("updater:check", () => deps.updater.check());
  handle("updater:download", () => deps.updater.download());
  handle("updater:restart", () => deps.updater.restart());

  handle("menu:take-pending", (_input, context) => windows.takeActions(context));

  const lock = deps.appLock;
  handle("app-lock:state", () => lock.state());
  handle("app-lock:set-up", (input) => lock.setUp(input));
  handle("app-lock:update", (input) => lock.update(input));
  handle("app-lock:change-secret", (input) => lock.changeSecret(input));
  handle("app-lock:remove", ({ current }) => lock.remove(current));
  handle("app-lock:lock", () => lock.lock());
  handle("app-lock:unlock", ({ secret }) => lock.unlock(secret));
  handle("app-lock:unlock-touch-id", () => lock.unlockWithTouchId());
  handle("privacy:screen-capture", () => ({
    blocked: deps.store.blockScreenCapture(),
    // Electron's content protection does nothing on Linux.
    supported: process.platform === "darwin" || process.platform === "win32",
  }));
  handle("privacy:set-screen-capture", ({ blocked }) => {
    deps.store.setBlockScreenCapture(blocked);
    windows.setContentProtection(blocked);
  });
  handle("shortcuts:quick-capture", () => deps.shortcuts.quickCapture());
  handle("shortcuts:set-quick-capture", ({ accelerator }) => {
    const ok = deps.shortcuts.setQuickCapture(accelerator);
    if (ok) {
      deps.store.setQuickCaptureShortcut(accelerator);
      deps.keepRunning.refreshMenu();
    }
    return ok;
  });
  handle("app:keep-running", () => ({
    enabled: deps.keepRunning.enabled(),
    // Electron reports no failure on a Linux desktop that shows no tray icons.
    trayCertain: process.platform === "win32",
  }));
  handle("app:set-keep-running", ({ enabled }) => deps.keepRunning.setEnabled(enabled));

  const subscriptions = new Map<string, () => void>();
  handle("services:request", ({ service, method, input }, context) =>
    deps.services.request(service, method, input, { windowId: context.id }),
  );
  handle("services:subscribe", ({ id, service, stream, params }, context) => {
    const key = `${context.id}:${id}`;
    if (subscriptions.has(key)) throw new PlatformError("exists", `Subscription ${id} exists`);
    const off = deps.services.subscribe(
      service,
      stream,
      params,
      (event) => windows.send(context, "services:event", { id, event }),
      { windowId: context.id },
    );
    const release = () => {
      subscriptions.delete(key);
      context.documentCleanups.delete(release);
      off();
    };
    subscriptions.set(key, release);
    context.documentCleanups.add(release);
  });
  handle("services:unsubscribe", ({ id }, context) => {
    subscriptions.get(`${context.id}:${id}`)?.();
  });
}
