// The relay between a hosted page's document in the app and the replica the native view edits.
// Both hold the whole page; only Yjs and awareness updates cross, as base64, so neither side can
// overwrite the other.
import { fromBase64, toBase64 } from "@lydie/store";
import {
  applyAwarenessUpdate,
  encodeAwarenessUpdate,
  removeAwarenessStates,
} from "y-protocols/awareness";
import type { Awareness } from "y-protocols/awareness";
import * as Y from "yjs";

import type { CollabUser } from "../collab/collab.ts";
import { yjsListener } from "../yjs-listener.ts";

export type ReplicaConfig = {
  // The page's whole state, a base64 Yjs update; or the updates it was stored as, which may be behind.
  state?: string;
  updates?: string[];
  user: CollabUser;
  editable: boolean;
};

// What the engine says beside its own fields (`YjsOutput` in @lydie/plume-yjs/host).
export type ReplicaAnswer = {
  yjs: string[];
  awareness: string[];
  editable: boolean;
  reason: string | null;
  // `reason` for a program (`LockCode` in @lydie/plume-yjs/host): what is acted on.
  code?: string | null;
  gap: boolean;
};

// The page inside the native view. Each call goes to the engine function of the same name, on the
// thread the text view is on; calls are made one at a time.
export type Replica = {
  // `openYjs`, whose answer is not editable, with the reason, while the page could not be edited there
  // without losing any of it. A replica that was closed can be opened again.
  open(config: ReplicaConfig): Promise<ReplicaAnswer>;
  applyUpdates(updates: string[]): Promise<ReplicaAnswer>;
  applyAwareness(update: string): Promise<ReplicaAnswer>;
  tick(): Promise<ReplicaAnswer>;
  stateVector(): Promise<string>;
  // What a document with this state vector lacks of the replica.
  state(vector: string): Promise<string>;
  close(): Promise<ReplicaAnswer>;
};

const FROM_REPLICA = Symbol("lydie.replica");
// Engines and views from before `code` say it in these words only.
const CHANGED_BY_READING = "reading the page changed it";
const isChangedByReading = ({ code, reason }: ReplicaAnswer) =>
  code ? code === "changed-by-reading" : reason === CHANGED_BY_READING;
// The others forget a client that is silent for 30 seconds.
const TICK_MS = 10_000;
// A native view on its way out may never answer; nothing waits longer for it than this.
export const LEAVE_MS = 2_000;

export type RelayOptions = {
  ydoc: Y.Doc;
  awareness: Awareness;
  user: CollabUser;
  replica: Replica;
  editable: boolean;
  // The page's updates as this phone has them stored: they need no encoding of the loaded document.
  stored?: Promise<Uint8Array[]>;
  // Something `state()` says has changed.
  onChange(): void;
};

export type RelayState =
  // The replica holds the page. `unsupported`: it is read-only for what it cannot show.
  | { kind: "open"; unsupported: string | null }
  | { kind: "opening" }
  // The native side failed. What its replica still held is fetched once more (`flush` waits for it).
  | { kind: "failed"; message: string }
  | { kind: "closed" };

export type Relay = {
  state(): RelayState;
  // An answer the native view got to something the person did, sent as an event.
  received(answer: ReplicaAnswer): void;
  // The native view cannot go on.
  failed(message: string): void;
  setEditable(editable: boolean): void;
  // Says again who is here: the server forgot when the connection went.
  announce(): void;
  // Fetches whatever the app's document lacks of the replica, also when its event was lost.
  flush(): Promise<void>;
  close(): Promise<void>;
};

export function createRelay(options: RelayOptions): Relay {
  const { ydoc, awareness, replica, user } = options;
  let state: RelayState = { kind: "opening" };
  let wanted = options.editable;
  let opened = false;
  // What `wanted` was when the replica was opened.
  let openedFor = false;
  // Whether this replica was opened to be edited, and can be now. Nothing is taken from one that was
  // not, whatever it sends.
  let writable = false;
  // Such a replica is never written from, whatever it answers later.
  let changedByReading: string | null = null;

  // What the next turns do. All of it goes through one loop, so calls never overlap and what
  // piles up behind a slow one goes as one batch.
  const updates: Uint8Array[] = [];
  const presence = new Set<number>();
  let reopen = true;
  // One that cannot be read is none: the document has the page.
  let kept = options.stored?.catch(() => []);
  let difference = false;
  let pull = false;
  let tick = false;
  let working: Promise<void> | null = null;
  // Something came since the last look at what there is to do.
  let asked = false;
  const flushed: (() => void)[] = [];
  // Letting go of the replica, once the relay is over.
  let ending: Promise<void> | null = null;

  // The replica's own client, as the others see this person.
  const mine = new Set<number>();
  // A gap that the whole difference did not fill waits for the document to learn more.
  let version = 0;
  let filledAt = -1;

  const set = (next: RelayState) => {
    state = next;
    options.onChange();
  };
  const isOver = () => state.kind === "failed" || state.kind === "closed";
  const incomplete = () => ydoc.store.pendingStructs !== null || ydoc.store.pendingDs !== null;

  const take = (bytes: Uint8Array) => {
    const waited = incomplete();
    Y.applyUpdate(ydoc, bytes, FROM_REPLICA);
    // The server's updates that waited for this one came in with it, and the replica has not
    // seen those.
    if (waited) difference = true;
  };

  function took(answer: ReplicaAnswer) {
    if (isChangedByReading(answer)) changedByReading = answer.reason ?? CHANGED_BY_READING;
    if (changedByReading !== null) writable = false;
    // Also when a page that did not fit the schema fits again: this answer may bring what was kept back.
    else if (answer.editable && openedFor) writable = true;
    if (writable) {
      for (const update of answer.yjs) take(fromBase64(update));
      // One before it was lost.
      if (answer.yjs.length > 0 && incomplete()) pull = true;
    }
    for (const update of isOver() ? [] : answer.awareness) {
      applyAwarenessUpdate(awareness, fromBase64(update), FROM_REPLICA);
    }
    if (answer.gap && filledAt !== version) difference = true;
    if (!answer.editable) writable = false;
    const unsupported = changedByReading ?? answer.reason;
    if (state.kind === "open" && state.unsupported !== unsupported) {
      set({ kind: "open", unsupported });
    }
  }

  async function takeMissing() {
    // A read-only replica has nothing of this person's, and what its engine may have made of the
    // page while reading it must not reach the server.
    if (!opened || !writable) return;
    take(fromBase64(await replica.state(toBase64(Y.encodeStateVector(ydoc)))));
  }

  async function openReplica() {
    if (opened) {
      await takeMissing();
      opened = false;
      took(await replica.close());
    }
    const stored = (await kept) ?? [];
    kept = undefined;
    if (isOver()) return;
    // From here on the state has everything, and what comes later is queued after it. The copy may
    // lack what came since it was written.
    updates.length = 0;
    difference = stored.length > 0;
    openedFor = wanted;
    changedByReading = null;
    // An event for the first key can come before the answer.
    writable = wanted;
    const page = stored.length
      ? { updates: stored.map(toBase64) }
      : { state: toBase64(Y.encodeStateAsUpdate(ydoc)) };
    const answer = await replica.open({ ...page, user, editable: wanted });
    if (!answer.editable) writable = false;
    opened = true;
    if (isOver()) return;
    set({ kind: "open", unsupported: answer.reason });
    took(answer);
    for (const client of awareness.getStates().keys()) {
      if (client !== awareness.clientID && !mine.has(client)) presence.add(client);
    }
  }

  async function step(): Promise<boolean> {
    if (reopen || wanted !== openedFor) {
      reopen = false;
      await openReplica();
    } else if (pull || flushed.length > 0) {
      // Before what others wrote: that goes through the view, which may be on its way out.
      pull = false;
      const waiting = flushed.length;
      await takeMissing();
      for (const done of flushed.splice(0, waiting)) done();
    } else if (difference) {
      difference = false;
      updates.length = 0;
      const vector = fromBase64(await replica.stateVector());
      filledAt = version;
      took(await replica.applyUpdates([toBase64(Y.encodeStateAsUpdate(ydoc, vector))]));
    } else if (updates.length > 0) {
      took(await replica.applyUpdates(updates.splice(0).map(toBase64)));
    } else if (presence.size > 0) {
      const clients = [...presence].filter((client) => awareness.meta.has(client));
      presence.clear();
      took(await replica.applyAwareness(toBase64(encodeAwarenessUpdate(awareness, clients))));
    } else if (tick) {
      tick = false;
      took(await replica.tick());
    } else return false;
    return true;
  }

  function work() {
    asked = true;
    if (working || isOver()) return;
    working = (async () => {
      // Whatever arrives in the same turn goes together.
      await new Promise((resolve) => setTimeout(resolve, 0));
      while (!isOver()) {
        asked = false;
        if (!(await step())) break;
      }
    })()
      .catch((error: unknown) => fail(error instanceof Error ? error.message : String(error)))
      .finally(() => {
        working = null;
        // It came between the last look and here.
        if (asked) work();
      });
  }

  function end(over: RelayState & { kind: "failed" | "closed" }) {
    state = over;
    ydoc.off("update", onUpdate);
    awareness.off("update", onAwareness);
    clearInterval(timer);
    if (mine.size > 0) removeAwarenessStates(awareness, [...mine], FROM_REPLICA);
    ending = letGo(over.kind === "failed").finally(() => {
      for (const done of flushed.splice(0)) done();
    });
  }

  // The replica outlives its view, and stays in memory until it is closed.
  async function letGo(failed: boolean) {
    const settled = working ?? Promise.resolve();
    if (failed) await within(LEAVE_MS, settled.then(takeMissing)).catch(() => {});
    const last = settled.then(() => replica.close());
    const answer = await within(LEAVE_MS, last).catch(() => undefined);
    if (answer && writable) for (const update of answer.yjs) take(fromBase64(update));
  }

  function fail(message: string) {
    if (isOver()) return;
    end({ kind: "failed", message });
    options.onChange();
  }

  const onUpdate = yjsListener(
    "passing on a change",
    (update: Uint8Array, origin: unknown) => {
      version++;
      if (origin === FROM_REPLICA) return;
      updates.push(update);
      work();
    },
    () => {
      // Whatever the replica lacks, this update too.
      difference = true;
      setTimeout(work, 0);
    },
  );

  function handleAwareness(
    { added, updated, removed }: { added: number[]; updated: number[]; removed: number[] },
    origin: unknown,
  ) {
    if (origin === FROM_REPLICA) {
      for (const client of [...added, ...updated]) mine.add(client);
      return;
    }
    // Its own client too, when the connection forgot it: the replica answers that it is here.
    for (const client of [...added, ...updated, ...removed]) {
      if (client !== awareness.clientID) presence.add(client);
    }
    if (presence.size > 0) work();
  }
  // The next one says it again.
  const onAwareness = yjsListener("passing on who is here", handleAwareness, () => {});

  ydoc.on("update", onUpdate);
  awareness.on("update", onAwareness);
  const timer = setInterval(() => {
    tick = true;
    work();
  }, TICK_MS);
  work();

  return {
    state: () => state,
    received(answer) {
      if (isOver()) return;
      took(answer);
      work();
    },
    failed: fail,
    setEditable(next) {
      if (wanted === next) return;
      wanted = next;
      work();
    },
    announce() {
      if (isOver() || mine.size === 0) return;
      removeAwarenessStates(awareness, [...mine], "lydie.announce");
    },
    flush() {
      if (ending) return ending;
      return new Promise((resolve) => {
        flushed.push(resolve);
        work();
      });
    },
    async close() {
      await within(LEAVE_MS, this.flush());
      if (!ending) end({ kind: "closed" });
      await ending;
    },
  };
}

export function within<T>(ms: number, run: Promise<T>): Promise<T | undefined> {
  let timer: ReturnType<typeof setTimeout>;
  const late = new Promise<undefined>((resolve) => {
    timer = setTimeout(() => resolve(undefined), ms);
  });
  return Promise.race([run, late]).finally(() => clearTimeout(timer));
}
