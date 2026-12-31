// @parcel/watcher subscriptions, for every folder Lydie watches on disk.
//
// On Windows a subscription is never ended. Ending one there frees memory Windows still writes to
// (parcel-bundler/watcher#262, open in 2.6.0), which now and then crashed the whole app when a
// folder was closed or Lydie quit, before queued writes finished and the databases closed. So the
// native subscription stays until the process ends, closing only stops listening, and opening the
// folder again listens to the same one. The cost: until Lydie quits, Windows does not let a folder
// above one that was open be renamed or a drive it is on be ejected. Go back to plain subscriptions
// when a release has the fix (parcel-bundler/watcher#277).
import { stat } from "node:fs/promises";

import type { AsyncSubscription, Event, Options, SubscribeCallback } from "@parcel/watcher";

export type Subscribe = (
  dir: string,
  callback: SubscribeCallback,
  options?: Options,
) => Promise<AsyncSubscription>;

export type NativeWatch = { close(): Promise<void> };

type Kept = {
  // Which folder it is: one moved or deleted and made again at the same path is another.
  identity: string;
  listeners: Set<SubscribeCallback>;
  subscription: Promise<AsyncSubscription>;
};

// Exported for tests: `keep` is what Windows does.
export function createNativeWatch(
  subscribe: () => Promise<Subscribe>,
  options: {
    keep: boolean;
    identity?: (dir: string) => Promise<string>;
    retryDelays?: readonly number[];
  },
) {
  const identityOf = options.identity ?? folderIdentity;
  const kept = new Map<string, Kept>();
  // One at a time, so two that open the same folder share a subscription.
  let last: Promise<unknown> = Promise.resolve();

  async function listen(
    dir: string,
    ignore: string[],
    listener: SubscribeCallback,
  ): Promise<NativeWatch> {
    const key = JSON.stringify([dir, ignore]);
    const identity = await identityOf(dir);
    let entry = kept.get(key);
    if (entry && entry.identity !== identity) {
      // The library has one subscription per path, so the old one has to go. Its folder is gone or
      // elsewhere: rare enough to take the risk above.
      kept.delete(key);
      await (await entry.subscription).unsubscribe();
      entry = undefined;
    }
    if (!entry) {
      const listeners = new Set<SubscribeCallback>();
      const created: Kept = {
        identity,
        listeners,
        subscription: (await subscribe())(
          dir,
          (error: Error | null, events: Event[]) => {
            // The library ends a subscription that failed: the next to open the folder makes one.
            if (error && kept.get(key) === created) kept.delete(key);
            for (const each of [...listeners]) each(error, events);
          },
          // The default probes for Watchman first, which prints an error when it is not installed;
          // the native backend is what is used anyway.
          { ignore, backend: "windows" },
        ),
      };
      kept.set(key, created);
      entry = created;
    }
    const { listeners, subscription } = entry;
    // Its own function, so the same listener twice is two.
    const own: SubscribeCallback = (error, events) => listener(error, events);
    listeners.add(own);
    try {
      await subscription;
    } catch (error) {
      listeners.delete(own);
      if (kept.get(key) === entry) kept.delete(key);
      throw error;
    }
    return {
      async close() {
        listeners.delete(own);
      },
    };
  }

  async function open(
    dir: string,
    ignore: string[],
    listener: SubscribeCallback,
  ): Promise<NativeWatch> {
    if (!options.keep) {
      const subscription = await (await subscribe())(dir, listener, { ignore });
      return { close: () => subscription.unsubscribe() };
    }
    const result = last.then(() => listen(dir, ignore, listener));
    last = result.catch(() => {});
    return result;
  }

  const delays = options.retryDelays ?? RETRY_DELAYS;

  // After an error the library may have ended the subscription (it does for a failed backend), so
  // a new one replaces it. The error reaches `listener` at once, and again once the new one
  // listens, so a rescan also covers what changed in between.
  return async function watch(
    dir: string,
    ignore: string[],
    listener: SubscribeCallback,
  ): Promise<NativeWatch> {
    let closed = false;
    let current: NativeWatch | null = null;
    let generation = 0;
    let failures = 0;
    let timer: ReturnType<typeof setTimeout> | null = null;

    const callback =
      (own: number): SubscribeCallback =>
      (error, events) => {
        if (closed || own !== generation) return;
        if (!error) {
          failures = 0;
          listener(null, events);
          return;
        }
        generation++;
        listener(error, []);
        retry(error);
      };

    const retry = (error: Error) => {
      const delay = delays[Math.min(failures, delays.length - 1)] ?? 0;
      failures++;
      timer = setTimeout(async () => {
        timer = null;
        const old = current;
        current = null;
        await old?.close().catch(() => {});
        if (closed) return;
        try {
          const handle = await open(dir, ignore, callback(generation));
          if (closed) {
            await handle.close();
            return;
          }
          current = handle;
          listener(error, []);
        } catch {
          if (!closed) retry(error);
        }
      }, delay);
    };

    current = await open(dir, ignore, callback(generation));
    return {
      async close() {
        closed = true;
        if (timer) clearTimeout(timer);
        timer = null;
        // Nothing listens any more. Linux drops the watch of a deleted folder by itself, and the library
        // fails at ending that one.
        await current?.close().catch(() => {});
        current = null;
      },
    };
  };
}

// A folder that keeps failing is tried again at most every 30 s.
const RETRY_DELAYS = [100, 1000, 5000, 30_000];

async function folderIdentity(dir: string): Promise<string> {
  const info = await stat(dir, { bigint: true });
  return `${info.dev}:${info.ino}`;
}

// @parcel/watcher can lose an event: one that comes while it hands over the others (it copies its
// list and then empties it, under two locks), a file made and deleted within one batch, more than
// Linux queues. So once the folder is quiet after a change, everything is looked at once more, at
// most every `everyMs`. An error is how a listener is told to.
export function watchSurely<T extends typeof watchNative>(
  watch: T,
  { quietMs = 2000, everyMs = 30_000 }: { quietMs?: number; everyMs?: number } = {},
) {
  return async (dir: string, ignore: string[], listener: SubscribeCallback) => {
    let timer: ReturnType<typeof setTimeout> | null = null;
    let last = -Infinity;
    const later = () => {
      if (timer) clearTimeout(timer);
      timer = setTimeout(
        () => {
          timer = null;
          last = Date.now();
          listener(new Error("Looking again"), []);
        },
        Math.max(quietMs, last + everyMs - Date.now()),
      );
      timer.unref?.();
    };
    let closed = false;
    const handle = await watch(dir, ignore, (error, events) => {
      if (closed) return;
      later();
      listener(error, events);
    });
    return {
      async close() {
        closed = true;
        if (timer) clearTimeout(timer);
        await handle.close();
      },
    };
  };
}

// The native addon loads with the first watched folder.
export const watchNative = createNativeWatch(
  async () => {
    const { default: watcher } = await import("@parcel/watcher");
    return (dir, callback, options) => watcher.subscribe(dir, callback, options);
  },
  { keep: process.platform === "win32" },
);
