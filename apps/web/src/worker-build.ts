// Tabs of one origin share PowerSync's database and sync workers only when they load the same
// worker file: a shared worker is found by its URL, and the URL carries the build's hash. After a
// deploy, a tab still on the old build keeps its own workers, which hold the database's locks and
// the sync stream, and a tab on the new build waits behind them forever: its sidebar never fills
// and it stays "Offline" until every old tab is gone. So the tab that started last wins: a tab
// with another worker steps aside by reloading, which also brings it the new build.

const CHANNEL = "lydie:powersync-worker";
// Set before a reload this module asked for: the worker that replaced this tab's.
const REPLACED_KEY = "lydie:worker-replaced-by";

type Message = { type: "hello"; worker: string };

// PowerSync's worker file, as the build lists it for preloading (`vite-startup.ts`). Null where
// there is no list (the dev server), and then tabs are never told apart.
export function databaseWorkerUrl(doc: Document = document): string | null {
  const block = doc.getElementById("lydie-preloads");
  if (!block?.textContent) return null;
  try {
    const files = JSON.parse(block.textContent) as { href: string }[];
    return files.find((file) => /\/worker-[\w-]+\.js$/.test(file.href))?.href ?? null;
  } catch {
    return null;
  }
}

export type WorkerBuildOptions = {
  worker: string | null;
  // Another tab started with another worker. Default: reload.
  onReplaced?: (by: string) => void;
  channel?: BroadcastChannel;
  storage?: Pick<Storage, "getItem" | "setItem" | "removeItem">;
};

// Announces this tab's worker and steps aside when a newer tab announces another one.
export function watchWorkerBuild(options: WorkerBuildOptions): () => void {
  const { worker } = options;
  if (!worker || typeof BroadcastChannel === "undefined") return () => {};
  const storage = options.storage ?? sessionStorage;
  const channel = options.channel ?? new BroadcastChannel(CHANNEL);
  // A reload that still came back with another worker than the tab that asked for it (a cache
  // serving an old build) must not loop: this tab stays and the newer one waits, as before.
  const replacedBy = storage.getItem(REPLACED_KEY);
  storage.removeItem(REPLACED_KEY);
  const stuck = replacedBy !== null && replacedBy !== worker;
  if (stuck) console.warn(`Lydie is running ${worker} next to ${replacedBy} in another tab`);
  let done = false;
  const onReplaced =
    options.onReplaced ??
    ((by: string) => {
      storage.setItem(REPLACED_KEY, by);
      window.location.reload();
    });
  channel.onmessage = (event: MessageEvent<Message>) => {
    const message = event.data;
    if (done || stuck || message?.type !== "hello" || message.worker === worker) return;
    done = true;
    onReplaced(message.worker);
  };
  channel.postMessage({ type: "hello", worker } satisfies Message);
  return () => {
    channel.onmessage = null;
    if (!options.channel) channel.close();
  };
}
