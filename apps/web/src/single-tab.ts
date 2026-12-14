// One tab at a time opens this browser's own workspace (its folder has one writer: the file bridge
// sees no other tab's writes), and, where PowerSync cannot share a database between tabs (Safari,
// iOS, Android: no shared worker support), any database. A Web Lock decides which; another tab
// can take over.
const LOCK = "lydie:local-database";
// How long a tab taking over waits for the holder to close its workspace before taking the lock
// anyway (a frozen or sleeping holder never answers).
const HANDOVER_MS = 5000;

// PowerSync's own rule for enabling multi-tab support (resolveAndValidateOptions in @powersync/web).
export function multiTabSupported(): boolean {
  return (
    typeof SharedWorker !== "undefined" &&
    !navigator.userAgent.match(/(Android|iPhone|iPod|iPad)/i) &&
    !(window as { safari?: unknown }).safari
  );
}

export class OtherTabError extends Error {
  constructor() {
    super("Lydie is open in another tab");
    this.name = "OtherTabError";
  }
}

// This tab let the workspace go to another one while it was opening it.
export class TabLostError extends Error {
  constructor() {
    super("Lydie was opened in another tab");
    this.name = "TabLostError";
  }
}

// `lost` and `refused` are final: a tab that gave the lock up never takes it back without a reload.
export type TabLockState =
  | { kind: "idle" }
  | { kind: "requesting" }
  | { kind: "held" }
  | { kind: "releasing" }
  | { kind: "lost" }
  | { kind: "refused" };

type Event = "request" | "granted" | "refused" | "failed" | "asked" | "released" | "stolen";

export function transition(state: TabLockState, event: Event): TabLockState {
  switch (state.kind) {
    case "idle":
      return event === "request" ? { kind: "requesting" } : state;
    case "requesting":
      if (event === "granted") return { kind: "held" };
      if (event === "refused") return { kind: "refused" };
      if (event === "failed") return { kind: "idle" };
      return state;
    case "held":
      if (event === "asked") return { kind: "releasing" };
      if (event === "stolen") return { kind: "lost" };
      return state;
    case "releasing":
      return event === "released" || event === "stolen" ? { kind: "lost" } : state;
    case "lost":
    case "refused":
      return state;
  }
}

export type TabLock = {
  state(): TabLockState;
  subscribe(listener: (state: TabLockState) => void): () => void;
  // Resolves once held; rejects with OtherTabError when another tab has it (unless `steal`).
  // `steal` asks the holder first and takes the lock by force only if it does not answer in time.
  hold(options: { steal: boolean }): Promise<void>;
  // Runs, in the order added, when a tab that takes over asks this one to let go; the lock goes
  // once they have finished (or the other tab stops waiting).
  onRelease(close: () => Promise<void>): () => void;
};

type Env = {
  locks: LockManager | undefined;
  channel: () => BroadcastChannel | null;
  handoverMs?: number;
};

const defaultEnv = (): Env => ({
  locks: navigator.locks,
  channel: () => (typeof BroadcastChannel === "undefined" ? null : new BroadcastChannel(LOCK)),
});

export function createTabLock(env: Env = defaultEnv()): TabLock {
  let state: TabLockState = { kind: "idle" };
  const listeners = new Set<(state: TabLockState) => void>();
  const closers = new Set<() => Promise<void>>();
  let holding: Promise<void> | null = null;

  const send = (event: Event) => {
    const next = transition(state, event);
    if (next === state) return false;
    state = next;
    for (const listener of [...listeners]) listener(state);
    return true;
  };

  const request = (steal: boolean) =>
    new Promise<void>((resolve, reject) => {
      const { locks } = env;
      send("request");
      if (!locks) {
        send("granted");
        resolve();
        return;
      }
      let letGo = () => {};
      const held = (lock: Lock | null) => {
        if (!lock) {
          send("refused");
          reject(new OtherTabError());
          return;
        }
        send("granted");
        resolve();
        const asked = env.channel();
        return new Promise<void>((done) => {
          letGo = () => {
            asked?.close();
            done();
          };
          if (!asked) return;
          asked.onmessage = async () => {
            asked.close();
            if (!send("asked")) return;
            for (const close of [...closers]) await close().catch(() => {});
            send("released");
            letGo();
          };
        });
      };
      let requested: Promise<unknown>;
      if (steal) {
        env.channel()?.postMessage("release");
        const waited = new AbortController();
        const timer = setTimeout(() => waited.abort(), env.handoverMs ?? HANDOVER_MS);
        requested = locks
          .request(LOCK, { signal: waited.signal }, (lock) => {
            clearTimeout(timer);
            return held(lock);
          })
          .catch((error: unknown) => {
            if ((error as Error)?.name !== "AbortError") throw error;
            return locks.request(LOCK, { steal: true }, held);
          });
      } else {
        requested = locks.request(LOCK, { ifAvailable: true }, held);
      }
      // A held lock's request only settles when another tab steals it, or when it is let go.
      requested.catch((error: unknown) => {
        letGo();
        if (state.kind === "requesting") {
          send("failed");
          holding = null;
          reject(error);
        } else {
          send("stolen");
        }
      });
    });

  return {
    state: () => state,
    subscribe(listener) {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    hold({ steal }) {
      holding ??= request(steal);
      return holding;
    },
    onRelease(close) {
      closers.add(close);
      return () => closers.delete(close);
    },
  };
}

export function whenLost(lock: TabLock, listener: () => void): () => void {
  if (lock.state().kind === "lost") {
    listener();
    return () => {};
  }
  return lock.subscribe((state) => {
    if (state.kind === "lost") listener();
  });
}

const lettingGo = (lock: TabLock) => ["releasing", "lost"].includes(lock.state().kind);

export type OpenUnderLock<T> = {
  open: () => Promise<T>;
  release: (opened: T) => Promise<void>;
  abandon: (opened: T) => Promise<void>;
};

// Opens what this tab keeps under the lock. A tab that takes over while it opens waits for the
// open and then has it closed: `release` when it asked (the last writes land), `abandon` when it
// took the lock by force. Rejects with TabLostError when the lock went meanwhile.
export async function openUnder<T>(lock: TabLock, options: OpenUnderLock<T>): Promise<T> {
  if (lettingGo(lock)) throw new TabLostError();
  const opening = options.open();
  let ending: Promise<void> | null = null;
  const end = (how: (opened: T) => Promise<void>) =>
    (ending ??= opening.then(how, () => {}).catch(() => {}));
  const offRelease = lock.onRelease(() => end(options.release));
  const offLost = whenLost(lock, () => void end(options.abandon));
  let opened: T;
  try {
    opened = await opening;
  } catch (error) {
    offRelease();
    offLost();
    throw error;
  }
  if (lettingGo(lock)) {
    await end(options.abandon);
    throw new TabLostError();
  }
  return opened;
}
