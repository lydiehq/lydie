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

const channel = () => (typeof BroadcastChannel === "undefined" ? null : new BroadcastChannel(LOCK));

// Holds the lock for the life of the page. Resolves once held; rejects with OtherTabError when
// another tab has it (unless `steal`). Asked by a tab that takes over, it runs `release` (closing
// the workspace, so its last writes land) and lets go; `onLost` runs once it no longer holds it.
// `steal` asks the holder first and takes the lock by force only if it does not answer in time.
export function holdSingleTabLock(options: {
  steal?: boolean;
  onLost: () => void;
  release?: () => Promise<void>;
}): Promise<void> {
  if (!navigator.locks) return Promise.resolve();
  return new Promise((resolve, reject) => {
    let letGo = () => {};
    const held = (lock: Lock | null) => {
      if (!lock) {
        reject(new OtherTabError());
        return;
      }
      resolve();
      const asked = channel();
      return new Promise<void>((done) => {
        letGo = done;
        if (asked) {
          asked.onmessage = async () => {
            asked.close();
            await options.release?.().catch(() => {});
            options.onLost();
            done();
          };
        }
      });
    };
    let request: Promise<unknown>;
    if (options.steal) {
      channel()?.postMessage("release");
      const waited = new AbortController();
      const timer = setTimeout(() => waited.abort(), HANDOVER_MS);
      request = navigator.locks
        .request(LOCK, { signal: waited.signal }, (lock) => {
          clearTimeout(timer);
          return held(lock);
        })
        .catch((error: unknown) => {
          if ((error as Error)?.name !== "AbortError") throw error;
          return navigator.locks.request(LOCK, { steal: true }, held);
        });
    } else {
      request = navigator.locks.request(LOCK, { ifAvailable: true }, held);
    }
    // A held lock's request only settles when another tab steals it, or when it is let go.
    request.catch(() => {
      letGo();
      options.onLost();
    });
  });
}
