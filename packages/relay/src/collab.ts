import { applyAwarenessUpdate, Awareness, removeAwarenessStates } from "y-protocols/awareness";
import * as Y from "yjs";

import { REMOTE } from "./client.ts";
import type { ClientEvent, SyncClient } from "./client.ts";
import { decodePresence, encodePresence } from "./cursor.ts";
import type { Presence } from "./cursor.ts";
import { Writer } from "./protocol.ts";

// The shapes the app takes from a collab pool, restated: this package may not depend on the one they
// come from. `apps/web/src/relay.ts` passes one for the other, so it type checks only while they agree.
export type Observable<T> = { get(): T; subscribe(listener: (value: T) => void): () => void };

export type RelayUser = { name: string; color: string };

export type RelayDocState = {
  // unavailable: access was lost, or the person is not in the workspace. auth-expired: signed out.
  status:
    "loading" | "offline" | "connecting" | "syncing" | "synced" | "unavailable" | "auth-expired";
  readOnly: boolean;
  // What the relay said this person may do with the page; null while it has not.
  level: string | null;
  unsyncedChanges: number;
  unsent: boolean;
  // Why it is unavailable or read-only: "forbidden", "too-old" when the page needs a newer app, or
  // "unreadable" when something in it is damaged.
  reason: string | null;
  lastSyncedAt: string | null;
  // Unavailable with changes the relay has not taken, which stay on this device.
  keptUnsent: boolean;
  // This device cannot store what was typed, and the relay does not have it: it is only in memory.
  isUnsafe: boolean;
  // The page's document here was replaced, because the relay refused a change in it or took it back
  // to an earlier state. `ydoc` is dead: release this and open the page again.
  replaced: boolean;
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
  connection: "idle" | "connecting" | "connected" | "offline" | "auth-expired" | "no-access";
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
  // Who this is, to themselves. Others see the name `person` has for them there.
  user?: RelayUser;
  // How to show the person a cursor comes from, by the id the relay knows them by. Default: that id.
  person?: (id: string) => RelayUser;
  // A cursor is sent at most this often. Default 100 ms.
  presenceMs?: number;
};

// released: no handle is left, but the relay has not taken every change yet. reloading: a change was
// refused, and the relay's copy is on its way. replaced: it is here, in another entry.
type Entry = {
  id: string;
  lifecycle: "open" | "released" | "reloading" | "replaced" | "unavailable";
  ydoc: Y.Doc;
  awareness: Awareness;
  state: ReturnType<typeof observable<RelayDocState>>;
  refs: number;
  hasBody: boolean;
  body: Promise<void>;
  endWait: () => void;
  // The connections whose cursors are shown, and how often each was heard.
  peers: Map<number, number>;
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
  const person = options.person ?? ((name) => ({ name, color: "#888888" }));
  let user = options.user ?? null;
  let isClosed = false;
  const entries = new Map<string, Entry>();
  // Access was lost while this pool lives; the client forgets the document.
  const gone = new Set<string>();
  const status = observable<RelayPoolStatus>({ connection: "idle", documents: {} });

  function connectionNow(): RelayPoolStatus["connection"] {
    if (isClosed) return "idle";
    if (client.state === "online") return "connected";
    return client.state === "signed-out" ? "auth-expired" : client.state;
  }

  function publish() {
    const documents: Record<string, RelayDocState> = {};
    for (const [id, entry] of entries) documents[id] = entry.state.get();
    status.set({ connection: connectionNow(), documents });
  }

  // A device that never reached the relay does not know yet which pages there are, and may be
  // about to hear that it may only read this one.
  const isFirstContact = (id: string) =>
    client.state === "connecting" && client.seen === 0 && client.level(id) === null;

  function statusOf(id: string, lifecycle: Entry["lifecycle"], unsent: number) {
    if (lifecycle === "unavailable" || client.state === "no-access") return "unavailable";
    if (client.state === "signed-out") return "auth-expired";
    if (isFirstContact(id)) return "loading";
    if (client.state !== "online") return client.state;
    return unsent > 0 || lifecycle === "reloading" ? "syncing" : "synced";
  }

  function stateOf(id: string, lifecycle: Entry["lifecycle"], before?: RelayDocState) {
    const unsyncedChanges = lifecycle === "unavailable" ? 0 : client.unsent(id);
    const isLive = lifecycle === "open" || lifecycle === "released";
    const next: RelayDocState = {
      status: statusOf(id, lifecycle, unsyncedChanges),
      readOnly: !isLive || client.state === "no-access" || !client.mayWrite(id),
      level: lifecycle === "unavailable" ? null : client.level(id),
      unsyncedChanges,
      unsent: unsyncedChanges > 0,
      reason: null,
      lastSyncedAt: before?.lastSyncedAt ?? null,
      keptUnsent: client.state === "no-access" && unsyncedChanges > 0,
      isUnsafe: lifecycle !== "unavailable" && client.isUnsafe(id),
      replaced: lifecycle === "replaced",
    };
    if (next.status === "unavailable") next.reason = "forbidden";
    else if (client.tooOldFor(id) !== null) next.reason = "too-old";
    else if (client.isUnreadable(id)) next.reason = "unreadable";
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
    client.presence(entry.id, encodePresence(entry.awareness.getLocalState() as Presence));
  }

  // Others see this device leave and come anew, and answer with their own cursors.
  function rejoin(entry: Entry) {
    const { awareness } = entry;
    const state = awareness.getLocalState();
    awareness.setLocalState(null);
    awareness.setLocalState(state ?? {});
  }

  function forgetOthers({ awareness, peers }: Entry) {
    removeAwarenessStates(awareness, [...peers.keys()], REMOTE);
    peers.clear();
  }

  // The awareness takes states by a client's id. Here that is the number of their connection, so
  // nobody can speak for another.
  function hear(entry: Entry, peer: number, author: string, bytes: Uint8Array) {
    const { awareness, peers } = entry;
    let presence: Presence;
    try {
      presence = decodePresence(bytes);
    } catch (error) {
      console.warn("relay: a cursor could not be read", error);
      return;
    }
    if (!presence) return forgetPeer(entry, peer);
    const isNew = !peers.has(peer);
    // Above every clock it was heard or forgotten at.
    const clock = Math.max(peers.get(peer) ?? 0, awareness.meta.get(peer)?.clock ?? 0) + 1;
    peers.set(peer, clock);
    const state = JSON.stringify({ user: person(author), cursor: presence.cursor });
    const update = new Writer().uint(1).uint(peer).uint(clock).string(state).done();
    applyAwarenessUpdate(awareness, update, REMOTE);
    // Someone new does not know who was here before them.
    if (isNew) awareness.setLocalState(awareness.getLocalState());
  }

  function forgetPeer({ awareness, peers }: Entry, peer: number) {
    if (peers.delete(peer)) removeAwarenessStates(awareness, [peer], REMOTE);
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
      peers: new Map(),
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
    detach(entry, "unavailable");
    return entry;
  }

  // The client has dropped the entry's document.
  function detach(entry: Entry, lifecycle: "reloading" | "replaced" | "unavailable") {
    if (entry.timer) clearTimeout(entry.timer);
    entry.timer = null;
    entry.lifecycle = lifecycle;
    if (lifecycle !== "reloading") entry.endWait();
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
    } else if (entry.lifecycle === "unavailable") entry.ydoc.destroy();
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
          if (entry) detach(entry, "unavailable");
        }
        publish();
        break;
      case "refused":
        for (const refusal of event.refusals) {
          const entry = refusal.kind === "document" && entries.get(refusal.doc);
          if (entry && entry.lifecycle !== "unavailable") detach(entry, "reloading");
        }
        publish();
        break;
      case "reload":
        for (const id of event.docs) {
          gone.delete(id);
          const entry = entries.get(id);
          if (!entry) continue;
          entries.delete(id);
          detach(entry, "replaced");
        }
        publish();
        break;
      case "level":
      case "too-old":
      case "unreadable":
        for (const entry of entries.values()) refresh(entry);
        publish();
        break;
      case "presence": {
        const entry = entries.get(event.doc);
        if (entry?.lifecycle === "open") hear(entry, event.peer, event.author, event.state);
        break;
      }
      case "left": {
        const entry = entries.get(event.doc);
        if (entry?.lifecycle === "open") forgetPeer(entry, event.peer);
        break;
      }
    }
  }
  const off = client.subscribe(onEvent);
  publish();

  // The body is on the device from the start, but see `isFirstContact`.
  function whenLoaded({ state }: Entry): Promise<void> {
    if (state.get().status !== "loading") return Promise.resolve();
    return new Promise((resolve) => {
      const stop = state.subscribe(({ status: now }) => {
        if (now === "loading") return;
        stop();
        resolve();
      });
    });
  }

  function whenSynced(entry: Entry, timeoutMs = 30_000): Promise<void> {
    return new Promise((resolve, reject) => {
      const settle = (outcome: () => void) => {
        clearTimeout(timer);
        stop();
        outcome();
      };
      const check = (state: RelayDocState) => {
        const isLive = entry.lifecycle === "open" || entry.lifecycle === "released";
        if (isLive && state.status === "synced") settle(resolve);
        else if (!isLive || state.status === "unavailable") {
          const why = state.reason ?? "refused";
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
        loaded: whenLoaded(opened),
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
