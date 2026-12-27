import { describe, expect, test } from "bun:test";

import { createTabLock, openUnder, OtherTabError, TabLostError, whenLost } from "./single-tab.ts";

type Holder = { release: () => void; abort: (error: Error) => void };

// Web Locks for one lock name across "tabs": ifAvailable, signal (waiting) and steal.
function fakeLocks() {
  let holder: Holder | null = null;
  const queue: (() => void)[] = [];
  const abortError = () => Object.assign(new Error("aborted"), { name: "AbortError" });
  const grant = (callback: (lock: Lock | null) => unknown) =>
    new Promise<unknown>((resolve, reject) => {
      const me: Holder = {
        release: () => {
          if (holder === me) holder = null;
          queue.shift()?.();
        },
        abort: reject,
      };
      holder = me;
      Promise.resolve(callback({ name: "lock", mode: "exclusive" } as Lock)).then((value) => {
        me.release();
        resolve(value);
      }, reject);
    });
  const locks = {
    fail: null as Error | null,
    request(
      _name: string,
      options: { ifAvailable?: boolean; steal?: boolean; signal?: AbortSignal },
      callback: (lock: Lock | null) => unknown,
    ): Promise<unknown> {
      if (locks.fail) return Promise.reject(locks.fail);
      if (options.steal) {
        const stolen = holder;
        holder = null;
        stolen?.abort(abortError());
        return grant(callback);
      }
      if (!holder) return grant(callback);
      if (options.ifAvailable) return Promise.resolve(callback(null));
      return new Promise((resolve, reject) => {
        const go = () => grant(callback).then(resolve, reject);
        queue.push(go);
        options.signal?.addEventListener("abort", () => {
          queue.splice(queue.indexOf(go), 1);
          reject(abortError());
        });
      });
    },
  };
  return locks;
}

function fakeChannels() {
  const open = new Set<{ onmessage: ((event: unknown) => void) | null }>();
  return () => {
    const channel = {
      onmessage: null as ((event: unknown) => void) | null,
      postMessage(data: unknown) {
        for (const other of open)
          if (other !== channel) queueMicrotask(() => other.onmessage?.({ data }));
      },
      close() {
        open.delete(channel);
      },
    };
    open.add(channel);
    return channel as unknown as BroadcastChannel;
  };
}

function controlled<T = void>() {
  let resolve!: (value: T) => void;
  let reject!: (error: unknown) => void;
  const promise = new Promise<T>((a, b) => {
    resolve = a;
    reject = b;
  });
  return { promise, resolve, reject };
}

const tick = () => new Promise((resolve) => setTimeout(resolve, 0));

function browser(handoverMs = 1000) {
  const locks = fakeLocks();
  const channel = fakeChannels();
  const tab = () => createTabLock({ locks: locks as unknown as LockManager, channel, handoverMs });
  return { locks, tab };
}

describe("tab lock", () => {
  test("a second tab is refused", async () => {
    const { tab } = browser();
    const first = tab();
    const second = tab();
    await first.hold({ steal: false });
    await expect(second.hold({ steal: false })).rejects.toBeInstanceOf(OtherTabError);
    expect(first.state().kind).toBe("held");
    expect(second.state().kind).toBe("refused");
  });

  test("taking over waits for the holder to close what it has", async () => {
    const { tab } = browser();
    const first = tab();
    const second = tab();
    await first.hold({ steal: false });
    const closing = controlled();
    const steps: string[] = [];
    first.onRelease(async () => {
      steps.push("close");
      await closing.promise;
      steps.push("closed");
    });
    whenLost(first, () => steps.push("lost"));
    const taking = second.hold({ steal: true }).then(() => steps.push("taken"));
    await tick();
    expect(first.state().kind).toBe("releasing");
    expect(steps).toEqual(["close"]);
    closing.resolve();
    await taking;
    expect(steps).toEqual(["close", "closed", "lost", "taken"]);
    expect(first.state().kind).toBe("lost");
  });

  test("a holder taken by force during its release is lost once", async () => {
    const { tab } = browser(10);
    const first = tab();
    const second = tab();
    await first.hold({ steal: false });
    const closing = controlled();
    first.onRelease(() => closing.promise);
    let lost = 0;
    whenLost(first, () => lost++);
    await second.hold({ steal: true });
    expect(first.state().kind).toBe("lost");
    closing.resolve();
    await tick();
    expect(lost).toBe(1);
  });

  test("a request that fails rejects and can be made again", async () => {
    const { locks, tab } = browser();
    const lock = tab();
    locks.fail = new Error("SecurityError");
    await expect(lock.hold({ steal: true })).rejects.toThrow("SecurityError");
    expect(lock.state().kind).toBe("idle");
    locks.fail = null;
    await lock.hold({ steal: false });
    expect(lock.state().kind).toBe("held");
  });

  test("lost listeners added afterwards run at once", async () => {
    const { tab } = browser();
    const first = tab();
    await first.hold({ steal: false });
    await tab().hold({ steal: true });
    let ran = false;
    whenLost(first, () => (ran = true));
    expect(ran).toBe(true);
  });
});

describe("openUnder", () => {
  test("a release asked while opening waits for the open, then closes it", async () => {
    const { tab } = browser();
    const first = tab();
    await first.hold({ steal: false });
    const opening = controlled<string>();
    const closed: string[] = [];
    const opened = openUnder(first, {
      open: () => opening.promise,
      release: async (value) => void closed.push(`release ${value}`),
      abandon: async (value) => void closed.push(`abandon ${value}`),
    });
    let taken = false;
    const taking = tab()
      .hold({ steal: true })
      .then(() => (taken = true));
    await tick();
    expect(taken).toBe(false);
    opening.resolve("vault");
    await expect(opened).rejects.toBeInstanceOf(TabLostError);
    await taking;
    expect(closed).toEqual(["release vault"]);
  });

  test("taken by force while opening: abandoned once it opens", async () => {
    const { tab } = browser(10);
    const first = tab();
    await first.hold({ steal: false });
    const opening = controlled<string>();
    const closed: string[] = [];
    first.onRelease(() => new Promise(() => {}));
    const opened = openUnder(first, {
      open: () => opening.promise,
      release: async (value) => void closed.push(`release ${value}`),
      abandon: async (value) => void closed.push(`abandon ${value}`),
    });
    await tab().hold({ steal: true });
    opening.resolve("vault");
    await expect(opened).rejects.toBeInstanceOf(TabLostError);
    expect(closed).toEqual(["abandon vault"]);
  });

  test("does not start opening once the lock is going", async () => {
    const { tab } = browser();
    const first = tab();
    await first.hold({ steal: false });
    await tab().hold({ steal: true });
    let started = false;
    await expect(
      openUnder(first, {
        open: async () => void (started = true),
        release: async () => {},
        abandon: async () => {},
      }),
    ).rejects.toBeInstanceOf(TabLostError);
    expect(started).toBe(false);
  });

  test("an open that keeps the lock resolves and closes nothing", async () => {
    const { tab } = browser();
    const lock = tab();
    await lock.hold({ steal: false });
    let closed = false;
    const opened = await openUnder(lock, {
      open: async () => "vault",
      release: async () => void (closed = true),
      abandon: async () => void (closed = true),
    });
    expect(opened).toBe("vault");
    expect(closed).toBe(false);
  });
});
