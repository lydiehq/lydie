import {
  applyAwarenessUpdate,
  Awareness,
  encodeAwarenessUpdate,
  removeAwarenessStates,
} from "y-protocols/awareness";
import * as Y from "yjs";

import { REMOTE } from "./client.ts";
import type { ClientEvent, SyncClient } from "./client.ts";
import { squeeze, unsqueeze } from "./seal.ts";

// The shapes the app takes from a collab pool, restated: this package may not depend on the one they
// come from. `apps/web/src/relay.ts` passes one for the other, so it type checks only while they agree.
export type Observable<T> = { get(): T; subscribe(listener: (value: T) => void): () => void };

export type RelayUser = { name: string; color: string };

export type RelayDocState = {
  status: "loading" | "offline" | "connecting" | "syncing" | "synced" | "unavailable";
  // The relay refused a change made here. It says so only then, not as the page opens.
  readOnly: boolean;
  level: string | null;
  unsyncedChanges: number;
  unsent: boolean;
  reason: string | null;
  lastSyncedAt: string | null;
  keptUnsent: boolean;
};

export type RelayDocument = {
  readonly id: string;
  readonly ydoc: Y.Doc;
  readonly awareness: Awareness;
  readonly state: Observable<RelayDocState>;
  readonly loaded: Promise<void>;
  hasBody(): boolean;
  readonly body: Promise<void>;
  // Resolves when the relay has every local change; rejects when it will not take them, the document
  // becomes unavailable or the time is up.
  whenSynced(timeoutMs?: number): Promise<void>;
  release(): void;
};

export type RelayPoolStatus = {
  connection: "idle" | "connecting" | "connected" | "offline";
  documents: Readonly<Record<string, RelayDocState>>;
};

export type RelayCollab = {
  open(docId: string): RelayDocument;
  // Every page is on the device already.
  warm(docId: string): void;
  readonly status: Observable<RelayPoolStatus>;
  setUser(user: RelayUser): void;
  // Takes this device's cursors away from everyone, for a page that is about to go. One that lives
  // on shows them again.
  leave(): void;
  // Lets go of every document. The client stays connected: it is the caller's.
  close(): void;
};

export type RelayCollabOptions = {
  client: SyncClient;
  user?: RelayUser;
  // A cursor is sent at most this often. Default 100 ms.
  presenceMs?: number;
};

// released: no handle is left, but the relay has not taken every change yet.
type Entry = {
  id: string;
  lifecycle: "open" | "released" | "unavailable";
  ydoc: Y.Doc;
  awareness: Awareness;
  state: ReturnType<typeof observable<RelayDocState>>;
  refs: number;
  hasBody: boolean;
  body: Promise<void>;
  endWait: () => void;
  timer: ReturnType<typeof setTimeout> | null;
};

function observable<T>(initial: T) {
  let value = initial;
  const listeners = new Set<(value: T) => void>();
  return {
    get: () => value,
    set(next: T) {
      value = next;
      for (const listener of [...listeners]) if (listeners.has(listener)) listener(value);
    },
    subscribe(listener: (value: T) => void) {
      listeners.add(listener);
      return () => void listeners.delete(listener);
    },
  };
}

// The documents an editor has open, over a relay client: each with its Yjs document, who else is in
// it, and a state to show.
export function createRelayCollab(options: RelayCollabOptions): RelayCollab {
  const { client, presenceMs = 100 } = options;
  let user = options.user ?? null;
  let isClosed = false;
  const entries = new Map<string, Entry>();
  // Access was lost while this pool lives; the client forgets the document.
  const gone = new Set<string>();
  const status = observable<RelayPoolStatus>({ connection: "idle", documents: {} });

  function publish() {
    const documents: Record<string, RelayDocState> = {};
    for (const [id, entry] of entries) documents[id] = entry.state.get();
    const connection = client.state === "online" ? "connected" : client.state;
    status.set({ connection: isClosed ? "idle" : connection, documents });
  }

  function stateOf(id: string, lifecycle: Entry["lifecycle"], before?: RelayDocState) {
    const isGone = lifecycle === "unavailable";
    const isRefused = !isGone && client.refused(id);
    const unsyncedChanges = isGone ? 0 : client.unsent(id);
    const online = unsyncedChanges > 0 ? "syncing" : "synced";
    const current = client.state === "online" ? online : client.state;
    const next: RelayDocState = {
      status: isGone ? "unavailable" : current,
      readOnly: isGone || isRefused,
      level: isRefused ? "view" : null,
      unsyncedChanges,
      unsent: unsyncedChanges > 0,
      reason: isGone ? "forbidden" : null,
      lastSyncedAt: before?.lastSyncedAt ?? null,
      keptUnsent: false,
    };
    if (next.status === "synced" && before?.status !== "synced") {
      next.lastSyncedAt = new Date().toISOString();
    }
    return next;
  }

  function refresh(entry: Entry) {
    const before = entry.state.get();
    const next = stateOf(entry.id, entry.lifecycle, before);
    if (JSON.stringify(next) !== JSON.stringify(before)) entry.state.set(next);
  }

  function send(entry: Entry) {
    if (entry.timer) clearTimeout(entry.timer);
    entry.timer = null;
    if (entry.lifecycle !== "open" || !client.has(entry.id)) return;
    const { awareness } = entry;
    client.presence(entry.id, squeeze(encodeAwarenessUpdate(awareness, [awareness.clientID])));
  }

  // Others see this device leave and come anew, and answer with their own cursors.
  function rejoin(entry: Entry) {
    const { awareness } = entry;
    const state = awareness.getLocalState();
    awareness.setLocalState(null);
    awareness.setLocalState(state ?? {});
  }

  function forgetOthers({ awareness }: Entry) {
    const others = [...awareness.getStates().keys()].filter((id) => id !== awareness.clientID);
    removeAwarenessStates(awareness, others, REMOTE);
  }

  function hear(entry: Entry, bytes: Uint8Array) {
    const { awareness } = entry;
    const known = new Set(awareness.getStates().keys());
    try {
      applyAwarenessUpdate(awareness, unsqueeze(bytes).update, REMOTE);
    } catch (error) {
      console.warn("relay: a cursor could not be read", error);
      return;
    }
    // Someone new does not know who was here before them. The clock moves on, or they may ignore it.
    const isNew = [...awareness.getStates().keys()].some((id) => !known.has(id));
    if (isNew) awareness.setLocalState(awareness.getLocalState());
  }

  function createEntry(id: string, hasBody = client.has(id), ydoc = client.doc(id)): Entry {
    const awareness = new Awareness(ydoc);
    awareness.setLocalState(user ? { user } : {});
    let endWait = () => {};
    const body = new Promise<void>((resolve) => (endWait = resolve));
    if (hasBody) endWait();
    const state = observable(stateOf(id, "open"));
    const entry: Entry = {
      id,
      lifecycle: "open",
      ydoc,
      awareness,
      state,
      refs: 0,
      hasBody,
      body,
      endWait,
      timer: null,
    };
    awareness.on("update", (_change: unknown, origin: unknown) => {
      if (origin !== "local") return;
      if (awareness.getLocalState() === null) send(entry);
      else entry.timer ??= setTimeout(() => send(entry), presenceMs);
    });
    entry.timer = setTimeout(() => send(entry), 0);
    return entry;
  }

  function createUnavailable(id: string): Entry {
    const entry = createEntry(id, false, new Y.Doc());
    makeUnavailable(entry);
    return entry;
  }

  function makeUnavailable(entry: Entry) {
    if (entry.timer) clearTimeout(entry.timer);
    entry.timer = null;
    entry.lifecycle = "unavailable";
    entry.endWait();
    refresh(entry);
  }

  function letGo(entry: Entry) {
    if (entry.refs > 0 || entries.get(entry.id) !== entry) return;
    entry.endWait();
    if (entry.lifecycle === "open") {
      entry.awareness.setLocalState(null);
      forgetOthers(entry);
      entry.lifecycle = "released";
    }
    if (entry.lifecycle === "released") {
      if (client.unsent(entry.id)) return;
      client.close(entry.id);
    } else entry.ydoc.destroy();
    entries.delete(entry.id);
    publish();
  }

  function onEvent(event: ClientEvent) {
    switch (event.type) {
      case "state":
        for (const entry of entries.values()) {
          if (entry.lifecycle === "open") {
            if (event.state === "online") rejoin(entry);
            else forgetOthers(entry);
          }
          refresh(entry);
        }
        publish();
        break;
      case "remote":
        for (const id of event.docs) {
          gone.delete(id);
          const entry = entries.get(id);
          if (!entry || entry.lifecycle === "unavailable") continue;
          entry.hasBody = true;
          entry.endWait();
        }
        break;
      case "unsent":
        for (const id of event.docs) {
          const entry = entries.get(id);
          if (!entry) continue;
          refresh(entry);
          if (entry.lifecycle === "released") letGo(entry);
        }
        publish();
        break;
      case "gone":
        for (const id of event.docs) {
          gone.add(id);
          const entry = entries.get(id);
          if (entry) makeUnavailable(entry);
        }
        publish();
        break;
      case "presence": {
        const entry = entries.get(event.doc);
        if (entry?.lifecycle === "open") hear(entry, event.state);
        break;
      }
    }
  }
  const off = client.subscribe(onEvent);
  publish();

  function whenSynced(entry: Entry, timeoutMs = 30_000): Promise<void> {
    return new Promise((resolve, reject) => {
      const settle = (outcome: () => void) => {
        clearTimeout(timer);
        stop();
        outcome();
      };
      const check = (state: RelayDocState) => {
        if (state.status === "synced") settle(resolve);
        else if (state.readOnly) {
          const why = state.reason ?? "read-only";
          settle(() => reject(new Error(`Document ${entry.id} will not sync (${why})`)));
        }
      };
      const timer = setTimeout(
        () => settle(() => reject(new Error(`Timed out waiting for ${entry.id} to sync`))),
        timeoutMs,
      );
      const stop = entry.state.subscribe(check);
      check(entry.state.get());
    });
  }

  return {
    status,
    warm() {},
    open(id) {
      if (isClosed) throw new Error("Collab is closed");
      let entry = entries.get(id);
      if (entry?.lifecycle === "unavailable" && !gone.has(id)) entry = undefined;
      if (!entry) {
        entry = gone.has(id) ? createUnavailable(id) : createEntry(id);
        entries.set(id, entry);
        publish();
      } else if (entry.lifecycle === "released") {
        entry.lifecycle = "open";
        entry.awareness.setLocalState(user ? { user } : {});
      }
      const opened = entry;
      opened.refs++;
      let isReleased = false;
      return {
        id,
        ydoc: opened.ydoc,
        awareness: opened.awareness,
        state: opened.state,
        loaded: Promise.resolve(),
        hasBody: () => opened.hasBody,
        body: opened.body,
        whenSynced: (timeoutMs) => whenSynced(opened, timeoutMs),
        release() {
          if (isReleased) return;
          isReleased = true;
          opened.refs--;
          // Later: the editor over it may still have something to write as it goes.
          setTimeout(() => letGo(opened), 0);
        },
      };
    },
    setUser(next) {
      user = next;
      for (const { lifecycle, awareness } of entries.values()) {
        if (lifecycle === "open") awareness.setLocalStateField("user", next);
      }
    },
    leave() {
      for (const entry of entries.values()) if (entry.lifecycle === "open") rejoin(entry);
    },
    close() {
      if (isClosed) return;
      isClosed = true;
      off();
      for (const entry of [...entries.values()]) {
        entry.refs = 0;
        letGo(entry);
        // One with unsent changes stays open in the client, which still sends them.
        if (entry.lifecycle === "released") entry.awareness.destroy();
      }
      entries.clear();
      publish();
    },
  };
}
