// Opening the workspace: compose the window, then start the app host. It starts as soon as the
// app's code is in (`main.tsx`), before React renders anything, and runs once per page: StrictMode
// runs effects twice, and two hosts would fight over one layout. What is shown meanwhile is
// `LydieWeb`'s business (and the app lock's, which only decides what is shown).
import { startApp, syncBrowserTab, syncUrl } from "@lydie/app";
import type { Host } from "@lydie/app";
import { docIdOf } from "@lydie/plugin-api";

import { appStarted } from "./after-index.ts";
import { compose } from "./compose.ts";
import { EMBED, SEED } from "./early.ts";
import { cachedWorkspaceSlug, webBase } from "./hosted.ts";
import { pluginsFor } from "./plugins.ts";
import { openWelcome } from "./welcome.ts";

let booting: Promise<Host> | null = null;
let label = "Opening your notes";
const progress = new Set<(label: string) => void>();

// What the boot is doing, for the loading state ("Seeding…").
export function bootLabel(): string {
  return label;
}

export function onBootProgress(listener: (label: string) => void): () => void {
  progress.add(listener);
  return () => progress.delete(listener);
}

export function bootOnce(): Promise<Host> {
  if (!booting) {
    const started = performance.now();
    booting = boot((next) => {
      label = next;
      for (const listener of progress) listener(next);
    });
    void booting.then(
      (host) => {
        performance.mark("lydie:ready");
        // A handle for the end-to-end and performance suites, which build with VITE_LYDIE_E2E=1;
        // builds served to people do not expose the host to whatever runs in the page.
        if (import.meta.env.DEV || import.meta.env.VITE_LYDIE_E2E === "1") {
          (window as { __lydie?: unknown }).__lydie = { host, bootMs: performance.now() - started };
        }
      },
      () => {},
    );
  }
  return booting;
}

async function boot(onProgress: (label: string) => void): Promise<Host> {
  const tc = performance.now();
  const composition = await compose({ benchmark: SEED === "large", embed: EMBED, onProgress });
  performance.measure("lydie:compose", { start: tc });
  if (import.meta.env.DEV || import.meta.env.VITE_LYDIE_E2E === "1") {
    const params = new URLSearchParams(window.location.search);
    const relay = params.get("relay");
    if (relay) {
      const { relayCollab } = await import("./relay.ts");
      const collab = await relayCollab(relay, params.get("relayToken"));
      composition.services = { ...composition.services, collab };
    }
  }
  const t0 = performance.now();
  const host = await startApp({
    backend: composition.backend,
    platform: composition.platform,
    plugins: pluginsFor(composition.services),
    services: composition.services,
  });
  performance.measure("lydie:start-app", { start: t0 });
  appStarted();
  const welcome = composition.welcomeDocId;
  if (welcome) {
    // A hosted page arrives with the first sync: the shell paints now and the page opens then.
    if (composition.backend.info.mode === "synced") openWelcome(host, welcome);
    // A restored layout (a reload) already shows what the user had open.
    else if (docIdOf(host.app.activeTab()?.path) === null) host.app.openDoc(welcome);
  }
  if (EMBED) host.shell.set((s) => ({ ...s, sidebarWidth: 220, panelOpen: false }));
  // The browser tab is named after the page it shows, and wears its icon.
  if (composition.platform.capabilities.browserTab && !EMBED) syncBrowserTab(host);
  // The address bar follows the focused tab. Not in the site's embed: a frame's history entries
  // land in the page around it. Not while a workspace waits for sign-in either: the URL is what
  // the window comes back to.
  const waiting = composition.services.account?.wanted;
  if (composition.platform.capabilities.browserTab && !EMBED && !waiting) {
    const { mode, workspaceId } = composition.backend.info;
    syncUrl(
      host,
      mode === "synced"
        ? { base: webBase(), workspaceId, slug: cachedWorkspaceSlug(workspaceId) }
        : { base: webBase() },
    );
  }
  if (composition.notice) host.app.notify({ title: composition.notice, kind: "warning" });
  return host;
}
