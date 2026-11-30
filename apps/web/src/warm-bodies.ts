// A hosted page's body is not part of the synced metadata: it comes from the collab service the
// first time the page is opened on a device, and is kept there from then on. So that the pages
// someone is most likely to open are here before they ask, a window fetches them in the background
// once its metadata has synced: the workspace's top level, then the most recently edited pages.
// One at a time, so it never competes with the page being opened.
import type { Backend } from "@lydie/plugin-api";
import type { Collab } from "@lydie/sync";

const RECENT = 25;
const LIMIT = 40;
// How long one page may take before the next is started (offline, or a page the server lacks).
const WAIT_MS = 5000;
// How long a fetched page stays open: long enough to be written to the device.
const HOLD_MS = 2000;

export type WarmOptions = { limit?: number; waitMs?: number; holdMs?: number };

// Starts once the window is synced. Returns a function that stops it.
export function warmBodies(
  backend: Pick<Backend, "info" | "query" | "status">,
  collab: Pick<Collab, "warm">,
  options: WarmOptions = {},
): () => void {
  let stopped = false;
  let started = false;
  let off = () => {};

  const run = async () => {
    const workspaceId = backend.info.workspaceId;
    const [top, recent] = await Promise.all([
      backend.query("doc.children", { workspaceId, parentId: null }),
      backend.query("doc.recent", { workspaceId, limit: RECENT }),
    ]);
    const ids = [...new Set([...top, ...recent].map((doc) => doc.id))];
    for (const id of ids.slice(0, options.limit ?? LIMIT)) {
      if (stopped) return;
      const waiting = collab.warm(id, options.holdMs ?? HOLD_MS);
      if (!waiting) continue;
      let timer: ReturnType<typeof setTimeout> | undefined;
      await Promise.race([
        waiting,
        new Promise<void>((resolve) => (timer = setTimeout(resolve, options.waitMs ?? WAIT_MS))),
      ]);
      clearTimeout(timer);
    }
  };

  const check = () => {
    const status = backend.status.get();
    if (started || stopped || status.awaitingFirstSync || status.sync !== "synced") return;
    started = true;
    off();
    // The window is still busy painting what just synced.
    const idle = (globalThis as { requestIdleCallback?: (run: () => void) => void })
      .requestIdleCallback;
    const go = () => void run().catch(() => {});
    if (idle) idle(go);
    else setTimeout(go, 0);
  };
  off = backend.status.subscribe(check);
  check();
  return () => {
    stopped = true;
    off();
  };
}
