// electron-updater behind the platform's `Updater` state machine. Disabled in development and
// whenever the build has no update feed (no app-update.yml next to the app).
//
// The feed (electron-builder.config.ts): a `github` app-update.yml is resolved to one release per
// check (update-feed.ts: a build stays on its channel, alpha on alpha); a `generic` one
// (LYDIE_UPDATE_URL at package time) is read as it is, with the channel electron-builder wrote
// from the version.
//
// Packaged builds check by themselves: shortly after launch and then every few hours. An update is
// downloaded in the background and installed when the app quits (`autoInstallOnAppQuit`); the UI
// can also check, download and restart through the platform's `Updater`. A build that cannot
// install in place (an unsigned macOS build, a .deb: `updateMethod`) only checks: its "available"
// state says `installable: false`, and the UI links to the release instead.
//
// `LYDIE_MEASURE_UPDATE=quit|restart` (scripts/update-test.ts) quits, or restarts into the update,
// once the background check is done. It changes nothing about where updates come from or how they
// are checked.
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";

import type { UpdateState } from "@lydie/platform";
import { app, net } from "electron";
import type { AppUpdater } from "electron-updater";

import { flatpakAppId } from "./flatpak.ts";
import {
  oldBlockMapPath,
  parseAppUpdateConfig,
  resolveGithubFeed,
  updateMethod,
} from "./update-feed.ts";
import type { AppUpdateConfig, ResolvedFeed } from "./update-feed.ts";
import { nextUpdateState } from "./update-state.ts";
import type { UpdateEvent } from "./update-state.ts";

export type UpdaterController = {
  state(): UpdateState;
  check(): Promise<void>;
  download(): Promise<void>;
  restart(): void;
  // Background checks (and downloads) until the app quits. No-op when disabled.
  startAutomaticChecks(): void;
};

const FIRST_CHECK_MS = 30_000;
const CHECK_INTERVAL_MS = 4 * 60 * 60 * 1000;

export function createUpdater(onState: (state: UpdateState) => void): UpdaterController {
  let state: UpdateState = { status: "idle" };
  // False when the event does not apply now (see nextUpdateState).
  const apply = (event: UpdateEvent): boolean => {
    const next = nextUpdateState(state, event);
    if (next === state) return false;
    state = next;
    onState(next);
    return true;
  };

  const configPath = join(process.resourcesPath, "app-update.yml");
  const method = updateMethod({
    platform: process.platform,
    packageJson: readPackageJson(),
    packageType: readPackageType(),
    appImage: process.env.APPIMAGE,
    flatpak: flatpakAppId() !== null,
  });
  const disabledReason = !app.isPackaged
    ? "Updates are disabled in development"
    : process.env.LYDIE_DISABLE_UPDATER
      ? "Disabled by LYDIE_DISABLE_UPDATER"
      : !existsSync(configPath)
        ? "This build has no update feed"
        : method === "none"
          ? "Updates come from where this copy of Lydie was installed"
          : null;
  if (disabledReason) {
    const disabled: UpdateState = { status: "disabled", reason: disabledReason };
    const noop = async () => {};
    return {
      state: () => disabled,
      check: noop,
      download: noop,
      restart: () => {},
      startAutomaticChecks: () => {},
    };
  }
  const config = parseAppUpdateConfig(readFileSync(configPath, "utf8"));
  const installable = method === "install";
  // The page of the release the last check pointed at (github feeds only).
  let releaseUrl: string | null = null;

  // A call, so that TypeScript does not narrow `state` across an await.
  const isDownloaded = () => state.status === "downloaded";

  let updater: AppUpdater | null = null;
  const load = async () => {
    if (updater) return updater;
    // CommonJS package; loaded lazily so it costs nothing at startup.
    const { autoUpdater } = (await import("electron-updater")).default;
    autoUpdater.autoDownload = false;
    autoUpdater.autoInstallOnAppQuit = installable;
    autoUpdater.on("checking-for-update", () => apply({ type: "check" }));
    autoUpdater.on("update-available", (info) =>
      apply({ type: "available", version: info.version, releaseUrl, installable }),
    );
    autoUpdater.on("update-not-available", () => apply({ type: "not-available" }));
    autoUpdater.on("download-progress", (progress) =>
      apply({
        type: "progress",
        percent: progress.percent,
        transferred: progress.transferred,
        total: progress.total,
        bytesPerSecond: progress.bytesPerSecond,
      }),
    );
    autoUpdater.on("update-downloaded", (info) =>
      apply({ type: "downloaded", version: info.version }),
    );
    autoUpdater.on("error", (error) => {
      if (!apply({ type: "error", message: error.message })) {
        console.warn("[lydie] updater:", error.message);
      }
    });
    updater = autoUpdater;
    return autoUpdater;
  };

  // Points the updater at this check's release; false when the channel has no newer release.
  const pointAtRelease = async (updater: AppUpdater): Promise<boolean> => {
    if (config.provider !== "github") {
      updater.setFeedURL({ ...config, provider: "custom", updateProvider: await feedProvider() });
      return true;
    }
    let feed: ResolvedFeed | null;
    try {
      feed = await resolveGithubFeed(config, app.getVersion(), process, fetchText);
    } catch (error) {
      apply({ type: "error", message: error instanceof Error ? error.message : String(error) });
      return false;
    }
    if (!feed) {
      apply({ type: "not-available" });
      return false;
    }
    releaseUrl = feed.releaseUrl;
    updater.setFeedURL({
      provider: "custom",
      updateProvider: await feedProvider(),
      url: feed.url,
      channel: feed.channel,
    });
    return true;
  };

  // Nothing while a check or a download runs, or once downloaded: checking again would report the
  // downloaded version as "available", and `restart` installs only from "downloaded".
  const check = async () => {
    if (!apply({ type: "check" })) return;
    try {
      const updater = await load();
      if (await pointAtRelease(updater)) await updater.checkForUpdates();
    } catch (error) {
      apply({ type: "error", message: error instanceof Error ? error.message : String(error) });
      throw error;
    }
  };
  // Only from "available": one download at a time.
  const download = async () => {
    if (!installable) {
      throw new Error("This build cannot install updates; download the release instead");
    }
    if (!apply({ type: "download" })) return;
    try {
      await (await load()).downloadUpdate();
    } catch (error) {
      apply({ type: "error", message: error instanceof Error ? error.message : String(error) });
      throw error;
    }
  };

  // macOS installs through Squirrel.Mac, which quits the app itself. Elsewhere `quitAndInstall`
  // starts the installer (or the new AppImage) before the app has quit: the Windows installer
  // kills a Lydie that takes more than a second to write its files and close its databases, and a
  // new AppImage finds the old one running and gives up. So quit first, and install from the
  // "quit" event, when everything is closed. Silent on Windows: the assisted installer would
  // otherwise show its pages and wait for "Finish".
  let restarting = false;
  const restart = () => {
    if (state.status !== "downloaded" || !updater) return;
    if (process.platform === "darwin") {
      updater.quitAndInstall();
      return;
    }
    if (!restarting) {
      restarting = true;
      const ready = updater;
      // Before electron-updater's own "quit" listener, which would install without restarting.
      app.prependOnceListener("quit", () => ready.quitAndInstall(true, true));
    }
    app.quit();
  };

  // Failures are already in the state ("error"); a background check just tries again later.
  const automaticCheck = async () => {
    if (state.status === "checking" || state.status === "downloading") return;
    if (state.status === "downloaded") return;
    console.info(`[lydie] version ${app.getVersion()} checks for updates`);
    try {
      await check();
      if (state.status === "available" && installable) await download();
    } catch (error) {
      console.warn("[lydie] update check failed:", error);
    }
    const then = process.env.LYDIE_MEASURE_UPDATE;
    if (!then) return;
    console.info(`[lydie] LYDIE_MEASURE_UPDATE ${JSON.stringify(state)}`);
    if (then === "restart" && isDownloaded()) restart();
    else app.quit();
  };

  return {
    state: () => state,
    check,
    download,
    restart,
    startAutomaticChecks() {
      setTimeout(() => {
        void automaticCheck();
        setInterval(() => void automaticCheck(), CHECK_INTERVAL_MS).unref();
      }, FIRST_CHECK_MS).unref();
    },
  };
}

// The packaged package.json, with what electron-builder added (`lydie.signed`).
function readPackageJson(): unknown {
  try {
    return JSON.parse(readFileSync(join(app.getAppPath(), "package.json"), "utf8"));
  } catch {
    return null;
  }
}

// "deb" in a .deb (electron-builder writes it); an AppImage has none.
function readPackageType(): string | null {
  try {
    return readFileSync(join(process.resourcesPath, "package-type"), "utf8").trim();
  } catch {
    return null;
  }
}

async function fetchText(url: string): Promise<string | null> {
  const response = await net.fetch(url, { cache: "no-store" });
  if (response.status === 404) return null;
  if (!response.ok) throw new Error(`${url}: HTTP ${response.status}`);
  return response.text();
}

type ProviderClass = new (options: AppUpdateConfig, updater: unknown, runtime: object) => unknown;
let feedProviderClass: ProviderClass | null = null;

// A generic feed: a GitHub release's files, or LYDIE_UPDATE_URL's. GitHub's asset storage answers a
// multi-range request with 501, so differential downloads ask for one range at a time, as
// electron-updater's GitHub provider does.
async function feedProvider(): Promise<ProviderClass> {
  if (feedProviderClass) return feedProviderClass;
  const { GenericProvider } = (await import("electron-updater/out/providers/GenericProvider.js"))
    .default;
  class FeedProvider extends GenericProvider {
    constructor(
      options: AppUpdateConfig,
      updater: AppUpdater,
      runtime: ConstructorParameters<typeof GenericProvider>[2],
    ) {
      super(
        { provider: "generic", url: options.url ?? "", channel: options.channel ?? null },
        updater,
        { ...runtime, isUseMultipleRangeRequest: false },
      );
    }

    override getBlockMapFiles(
      ...args: Parameters<InstanceType<typeof GenericProvider>["getBlockMapFiles"]>
    ) {
      const [oldMap, newMap] = super.getBlockMapFiles(...args) as [URL, URL];
      oldMap.pathname = oldBlockMapPath(oldMap.pathname, args[1]);
      return [oldMap, newMap];
    }
  }
  feedProviderClass = FeedProvider as unknown as ProviderClass;
  return feedProviderClass;
}
