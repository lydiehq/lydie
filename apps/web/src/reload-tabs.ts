// Reloading Lydie in every tab of this browser. Tabs share PowerSync's workers and the locks that
// guard the database and the sync stream; a tab that stops answering while it holds one (stuck
// in a worker call, frozen, asleep) blocks every other tab, which then cannot sync or even open
// the database. What frees them is what people found by hand: every tab reloading. A tab that
// is stuck but still running gets this message and goes; a frozen one gets it when it wakes up.

const CHANNEL = "lydie:tabs";

type Message = { type: "reload" };

export type ReloadTabsOptions = {
  channel?: BroadcastChannel;
  reload?: () => void;
};

let shared: BroadcastChannel | null = null;
const channelOf = (options: ReloadTabsOptions) =>
  options.channel ?? (shared ??= new BroadcastChannel(CHANNEL));

// Started first thing on every page (`early.ts`), before the database opens: a tab whose
// opening is the one stuck must still listen.
export function listenForReloadAll(options: ReloadTabsOptions = {}): () => void {
  if (!options.channel && typeof BroadcastChannel === "undefined") return () => {};
  const channel = channelOf(options);
  const reload = options.reload ?? (() => window.location.reload());
  const onMessage = (event: MessageEvent<Message>) => {
    if (event.data?.type === "reload") reload();
  };
  channel.addEventListener("message", onMessage);
  return () => channel.removeEventListener("message", onMessage);
}

// Every other tab reloads, then this one.
export function reloadAllTabs(options: ReloadTabsOptions = {}): void {
  const reload = options.reload ?? (() => window.location.reload());
  if (options.channel || typeof BroadcastChannel !== "undefined") {
    channelOf(options).postMessage({ type: "reload" } satisfies Message);
  }
  reload();
}
