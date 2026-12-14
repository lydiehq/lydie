// The one composition point: which Platform and which Backend this window runs on.
//   - Inside Electron the preload injected a Platform whose `services` reach the main process,
//     where the database lives: the backend is remote (`compose-desktop.ts`).
//   - In a plain browser this browser's workspace is a folder in OPFS kept by the file bridge here,
//     with SQLite (in PowerSync's worker) as its index: the backend is local, in "local browser
//     mode", with no login (`compose-browser.ts`, `local-folder.ts`).
//   - A browser window whose startup scope is a hosted workspace opens the signed-in user's synced
//     database instead, with the sync engine and the collab pool (`@lydie/sync`). The URL says
//     which: `w/<workspaceId>/…` is that hosted workspace, the app's base is the workspace opened
//     last, any other URL is this browser's own. The scope never changes while the window is open:
//     switching goes to the other workspace's URL.
// Each side is its own chunk, so a desktop window never loads the in-page database and runtime.
import { getInjectedPlatform } from "@lydie/platform";
import type { Platform } from "@lydie/platform";
import type { Backend, HostServices } from "@lydie/plugin-api";

export type Composition = {
  platform: Platform;
  backend: Backend;
  // The Getting started page of a workspace opened for the first time, to open first (in a hosted
  // window, once it has synced).
  welcomeDocId: string | null;
  // What plugins get besides the backend (`app.services`).
  services: HostServices;
  // Why the workspace the URL names is not the one that opened, to tell the user.
  notice?: string;
};

export type ComposeOptions = {
  benchmark?: boolean;
  // Inside the marketing site's iframe: do not ask the browser to keep storage.
  embed?: boolean;
  // What opening is doing, when it takes long (moving notes into a folder, seeding).
  onProgress?: (label: string) => void;
};

export const ABOUT = {
  licence: "AGPL-3.0-only",
  sourceUrl: "https://github.com/lydiehq/lydie",
};

export async function compose(options: ComposeOptions = {}): Promise<Composition> {
  const composition = await composeShell(options);
  // Its own chunk, loaded once the first screen has had its turn.
  if (!options.benchmark) {
    const idle =
      (globalThis as { requestIdleCallback?: (fn: () => void) => void }).requestIdleCallback ??
      ((fn: () => void) => setTimeout(fn, 1000));
    idle(() => {
      void import("./attachment-texts.ts")
        .then(({ indexAttachmentTexts }) => indexAttachmentTexts(composition.backend))
        .catch(console.error);
    });
  }
  return composition;
}

async function composeShell(options: ComposeOptions): Promise<Composition> {
  const injected = getInjectedPlatform();
  if (injected?.services) {
    const { composeDesktop } = await import("./compose-desktop.ts");
    return composeDesktop(injected, injected.services);
  }
  const { composeBrowser } = await import("./compose-browser.ts");
  return composeBrowser(injected, options);
}
