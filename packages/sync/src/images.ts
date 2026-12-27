// Remote images in a cloud workspace load through the core's image proxy. The URLs it serves are
// signed per image by `image.proxyUrls`; the images a page shows at once are asked for together.
import type { ApiClient } from "./http.ts";

export type ImageProxy = (url: string) => Promise<string | null>;

const MAX_BATCH = 200;
// Signatures last a day at least; ask again well before.
const KEEP_MS = 6 * 60 * 60 * 1000;

export function createImageProxy(
  api: ApiClient,
  workspaceId: string,
  options: { now?: () => number } = {},
): ImageProxy {
  const now = options.now ?? Date.now;
  const signed = new Map<string, { url: string | null; at: number }>();
  let queue: Array<{ url: string; resolve: (url: string | null) => void }> = [];
  let scheduled = false;

  async function send(batch: typeof queue) {
    try {
      const { urls } = await api.post<{ urls: Array<string | null> }>(
        `/v1/workspaces/${encodeURIComponent(workspaceId)}/images/proxy-urls`,
        { urls: batch.map((entry) => entry.url) },
      );
      batch.forEach((entry, i) => {
        const url = urls[i] ?? null;
        signed.set(entry.url, { url, at: now() });
        entry.resolve(url);
      });
    } catch {
      // Offline or refused: nothing is shown, and the next view asks again.
      for (const entry of batch) entry.resolve(null);
    }
  }

  function flush() {
    scheduled = false;
    const taken = queue;
    queue = [];
    for (let i = 0; i < taken.length; i += MAX_BATCH) void send(taken.slice(i, i + MAX_BATCH));
  }

  return (url) => {
    const hit = signed.get(url);
    if (hit && now() - hit.at < KEEP_MS) return Promise.resolve(hit.url);
    return new Promise((resolve) => {
      queue.push({ url, resolve });
      if (!scheduled) {
        scheduled = true;
        queueMicrotask(flush);
      }
    });
  };
}
