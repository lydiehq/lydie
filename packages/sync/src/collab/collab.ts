import { HocuspocusProvider, HocuspocusProviderWebsocket } from "@hocuspocus/provider";
import { Awareness } from "y-protocols/awareness";
import * as Y from "yjs";

import { backoffDelay } from "../backoff.ts";
import type { BackoffOptions } from "../backoff.ts";
import { requireSecure } from "../connector.ts";
import { isApiError, messageOf } from "../http.ts";
import type { ApiClient } from "../http.ts";
import { createObservable, jsonEqual } from "../types.ts";
import type { Observable } from "../types.ts";
import type { YjsPersistence } from "./persistence.ts";

// Close code (and close reasons) the collab server uses when access is revoked or the document is
// purged. Over a multiplexed socket the server closes one document with a CLOSE message, which the
// provider surfaces as code 1000 with the reason; a dedicated socket would see code 4403.
export const ACCESS_REVOKED_CODE = 4403;
const UNAVAILABLE_REASONS = new Set(["forbidden", "deleted", "not_found"]);

export type CollabDocStatus =
  // Reading the local copy.
  | "loading"
  // Editable from the local copy; changes are kept on this device until the server is reachable.
  | "offline"
  | "connecting"
  // Connected; local changes are on their way.
  | "syncing"
  // Connected and the server has every local change.
  | "synced"
  // Access was revoked, the document was deleted, or it never was accessible. Not retried.
  | "unavailable"
  // The session expired: sign in again.
  | "auth-expired";

export type CollabDocState = {
  status: CollabDocStatus;
  // Editing is not possible (view/comment access, or the page is in the trash).
  readOnly: boolean;
  // view | comment | edit | full, once known.
  level: string | null;
  // Local changes the server has not acknowledged.
  unsyncedChanges: number;
  // This device has changes the server never took, also from before a restart. On a document that
  // became read-only it will not take them.
  unsent: boolean;
  // Why it is unavailable ("forbidden", "deleted", "not_found") or the last connection problem.
  reason: string | null;
  lastSyncedAt: string | null;
  // Unavailable while it had local changes the server never took. The copy on this device is kept
  // for them, and tried again when the document is next opened or pushed, until `discard`.
  keptUnsent: boolean;
};

export type CollabUser = { name: string; color: string };

export type CollabDocument = {
  readonly id: string;
  // Bind the editor to this (TipTap Collaboration `document`, field "default").
  readonly ydoc: Y.Doc;
  // Presence: `user` ({ name, color }) is set for you; cursors go in through the editor's caret
  // extension (it writes the `cursor` field).
  readonly awareness: Awareness;
  readonly state: Observable<CollabDocState>;
  // Resolves when the local copy is in `ydoc` (bind the editor after this, or show a spinner).
  readonly loaded: Promise<void>;
  // Whether the body is here: this device had a copy, or the server's has arrived. Before that
  // `ydoc` is empty although the page may not be.
  hasBody(): boolean;
  // Resolves when the body is here, or will not come (unavailable, released).
  readonly body: Promise<void>;
  // Resolves when the server has every local change (status "synced"); rejects when the document
  // becomes unavailable or the timeout passes.
  whenSynced(timeoutMs?: number): Promise<void>;
  // Drops this handle. The connection closes when the last handle is released; unsynced changes
  // stay on the device and are pushed the next time the document (or `pushPending`) connects.
  release(): void;
};

export type CollabConnection = "idle" | "connecting" | "connected" | "offline" | "auth-expired";

export type CollabPoolStatus = {
  connection: CollabConnection;
  documents: Readonly<Record<string, CollabDocState>>;
};

// What `/v1/collab/token` returns.
export type CollabToken = { url: string; token: string; expiresAt: string };

export type CollabOptions = {
  // Where tokens come from: `/v1/collab/token` through this authenticated client, or `token` (the
  // Electron renderer asks the main process, which holds the session). One of the two.
  api?: ApiClient;
  token?: () => Promise<CollabToken>;
  persistence: YjsPersistence;
  // Overrides the websocket URL the token endpoint returns.
  url?: string;
  user?: CollabUser;
  // Node without a global WebSocket (Electron main has one since Node 22; Bun has one).
  WebSocketPolyfill?: unknown;
  // Socket reconnect backoff (Hocuspocus' own retry). Defaults: 1 s doubling to 30 s, jittered.
  // When given, token retries follow it too (default: 500 ms doubling to 30 s).
  reconnect?: { delayMs?: number; maxDelayMs?: number };
  // Compact a document's stored updates into one after this many appends. Default 200.
  compactEvery?: number;
  // Updates are written merged, one write at most this often per document. Default 500 ms.
  flushMs?: number;
  // Close the socket this long after the last document is released. Default 30 s.
  idleDisconnectMs?: number;
  // Resolves once the server has the document and this user's access to it (hosted: the page's
  // access row has synced down). Until then the document is edited and persisted locally only, so
  // a page created offline, or a moment ago, is never refused and none of its edits are dropped.
  // Without it documents connect at once.
  gate?: (docId: string, signal: AbortSignal) => Promise<void>;
  // Whether the session that tokens come from is signed in. With it, a refused token stops the
  // retries until it is true again (signed in again), and then every document reconnects. Without
  // it, a document keeps retrying with backoff.
  signedIn?: Observable<boolean>;
};

export type Collab = {
  open(docId: string): CollabDocument;
  // Fetches a document ahead of its being opened and keeps it open for `holdMs` (default 10 s), so
  // an `open` within that time finds it loaded. Returns nothing when its body is already here
  // (stored on this device, or synced), else a promise for when it is (or will not come: the
  // document is unavailable or was let go). A document the server does not have yet never
  // resolves it before then: callers bound the wait.
  warm(docId: string, holdMs?: number): void | Promise<void>;
  readonly status: Observable<CollabPoolStatus>;
  setUser(user: CollabUser): void;
  // Connects every document with unacknowledged local edits (from earlier sessions too) until the
  // server has them. Resolves with what was pushed and what is still pending.
  pushPending(timeoutMs?: number): Promise<{ pushed: string[]; pending: string[] }>;
  // Forgets the stored copy of each document `readable` says this user may no longer read (sync
  // removed it, or the access to it), unless it is open here or holds edits the server has not
  // acknowledged (those find out when they connect). Resolves with the documents forgotten.
  forgetUnreadable(readable: (docId: string) => Promise<boolean>): Promise<string[]>;
  // Forgets the copy kept for a document's unsent changes (`keptUnsent`).
  discard(docId: string): Promise<void>;
  // Writes what still waits in memory to the device now. A page does this by itself when it is
  // hidden; an app that gets no such event calls it when it goes to the background.
  flush(): Promise<void>;
  // Connects again at once, after the app was suspended: the socket may have died without saying
  // so, and a retry may be sitting out its delay.
  wake(): void;
  close(): Promise<void>;
};

type Token = { url: string; token: string; expiresAt: number };

// Origin of updates applied from local persistence: they are not new edits.
const FROM_DISK = Symbol("lydie.collab.disk");

// What a document entry is doing; its display status is derived from this and the connection.
//   loading: reading the local copy. open: edited here, connecting when its gate opens.
//   loadFailed: the local copy could not be read; read-only and not connected, so nothing written
//   now can replace the stored updates. unavailable: refused by the server. closing: released.
type Lifecycle = "loading" | "open" | "loadFailed" | "unavailable" | "closing";

type Entry = {
  id: string;
  lifecycle: Lifecycle;
  ydoc: Y.Doc;
  awareness: Awareness;
  state: ReturnType<typeof createObservable<CollabDocState>>;
  provider: HocuspocusProvider | null;
  refs: number;
  loaded: Promise<void>;
  // The body is here: this device had a copy, or the server's has arrived. `gotBody` says so;
  // `stopWaiting` resolves `body` without it (the entry is going away).
  hasBody: boolean;
  body: Promise<void>;
  gotBody: () => void;
  stopWaiting: () => void;
  writes: Promise<void>;
  appended: number;
  // Updates not written yet, and the timer that writes them.
  unwritten: Uint8Array[];
  // A write failed. The stored copy lacks it, and what builds on it cannot be read without it, so
  // the next write is the whole state.
  behind: boolean;
  // The stored copy was cleared on purpose: a write that fails late must not bring it back.
  dropped: boolean;
  flushTimer: ReturnType<typeof setTimeout> | null;
  dirty: boolean;
  tokenRetries: number;
  retryTimer: ReturnType<typeof setTimeout> | null;
  // Past its gate, but the socket could not be had because the session had ended: attached when
  // the session is back.
  waitingForSession: boolean;
  offUpdate: () => void;
  // Aborted when the entry is disposed (stops waiting for the gate).
  abort: AbortController;
  // Set as it is disposed: resolves when its last write is done. `writes` is false for one that was
  // still being read, which has nothing to write.
  gone: { done: Promise<void>; writes: boolean } | null;
};

class Socket extends HocuspocusProviderWebsocket {
  // Takes the connection for dead, as the socket does itself after half a minute of silence, and
  // connects again.
  replace() {
    if (this.status === "connected") {
      this.emit("close", { event: { code: 4408, reason: "resumed" } });
    }
    void this.connect();
  }
}

export function createCollab(options: CollabOptions): Collab {
  const compactEvery = options.compactEvery ?? 200;
  const flushMs = options.flushMs ?? 500;
  const tokenBackoff: BackoffOptions = {
    ...(options.reconnect?.delayMs !== undefined ? { baseMs: options.reconnect.delayMs } : {}),
    ...(options.reconnect?.maxDelayMs !== undefined ? { maxMs: options.reconnect.maxDelayMs } : {}),
  };
  const entries = new Map<string, Entry>();
  // Documents `warm` holds open, each until its timer lets it go.
  const warmed = new Map<string, { doc: CollabDocument; timer: ReturnType<typeof setTimeout> }>();
  let user = options.user ?? null;
  let socket: Socket | null = null;
  let socketUrl = options.url ?? null;
  let connection: CollabConnection = "idle";
  let idleTimer: ReturnType<typeof setTimeout> | null = null;
  let closed = false;
  let closing: Promise<void> | null = null;

  // A document's state object stays the same until it changes, so comparing references is enough.
  const status = createObservable<CollabPoolStatus>(
    { connection: "idle", documents: {} },
    (a, b) => {
      if (a.connection !== b.connection) return false;
      const ids = Object.keys(b.documents);
      return (
        ids.length === Object.keys(a.documents).length &&
        ids.every((id) => a.documents[id] === b.documents[id])
      );
    },
  );
  const publish = () => {
    const documents: Record<string, CollabDocState> = {};
    for (const [id, entry] of entries) documents[id] = entry.state.get();
    status.set({ connection, documents });
  };

  // Tokens (15 min; refreshed a minute early, and at once after the server refuses one)

  let token: Token | null = null;
  let fetching: Promise<Token> | null = null;
  async function getToken(): Promise<Token> {
    if (token && token.expiresAt - 60_000 > Date.now()) return token;
    const fetchToken =
      options.token ??
      (() => {
        if (!options.api) throw new Error("createCollab needs `api` or `token`");
        const { api } = options;
        return api
          .get<CollabToken>("/v1/collab/token")
          .then((made) => ({ ...made, url: requireSecure(made.url, api) }));
      });
    fetching ??= fetchToken()
      .then((t) => {
        token = { url: t.url, token: t.token, expiresAt: Date.parse(t.expiresAt) };
        // Without `signedIn` nothing else says the session is back: a token that comes is it.
        if (!options.signedIn && connection === "auth-expired") resume({ keepToken: true });
        return token;
      })
      .finally(() => {
        fetching = null;
      });
    return fetching;
  }

  // The shared socket (one websocket multiplexes every open document)

  let socketAttempt = 0;
  // The backoff between token attempts; `close` ends it early.
  let socketWait: { timer: ReturnType<typeof setTimeout>; wake: () => void } | null = null;
  let socketReady: Promise<Socket> | null = null;

  function setConnection(next: CollabConnection) {
    if (connection === next) return;
    connection = next;
    for (const entry of entries.values()) refresh(entry, {}, false);
    publish();
  }

  function ensureSocket(): Promise<Socket> {
    if (socket) {
      if (idleTimer) clearTimeout(idleTimer);
      idleTimer = null;
      if (socket.status === "disconnected" && !socket.shouldConnect) void socket.connect();
      return Promise.resolve(socket);
    }
    socketReady ??= (async () => {
      setConnection("connecting");
      for (;;) {
        if (closed) throw new Error("Collab is closed");
        try {
          if (!socketUrl) socketUrl = (await getToken()).url;
          break;
        } catch (error) {
          if (closed) throw new Error("Collab is closed", { cause: error });
          const auth = isApiError(error) && error.kind === "auth";
          if (auth && options.signedIn) {
            setConnection("auth-expired");
            throw error;
          }
          setConnection(auth ? "auth-expired" : "offline");
          await new Promise<void>((resolve) => {
            const wake = () => {
              clearTimeout(timer);
              socketWait = null;
              resolve();
            };
            const timer = setTimeout(wake, backoffDelay(socketAttempt++, tokenBackoff));
            socketWait = { timer, wake };
          });
        }
      }
      if (closed) throw new Error("Collab is closed");
      socketAttempt = 0;
      const created = new Socket({
        url: socketUrl,
        delay: options.reconnect?.delayMs ?? 1000,
        minDelay: options.reconnect?.delayMs ?? 1000,
        maxDelay: options.reconnect?.maxDelayMs ?? 30_000,
        factor: 2,
        jitter: true,
        ...(options.WebSocketPolyfill ? { WebSocketPolyfill: options.WebSocketPolyfill } : {}),
        onStatus: ({ status: s }) => {
          if (connection === "auth-expired" || closed) return;
          setConnection(
            s === "connected"
              ? "connected"
              : s === "connecting"
                ? "connecting"
                : // Disconnected with nothing open: the idle disconnect, not a lost connection.
                  entries.size === 0
                  ? "idle"
                  : "offline",
          );
        },
      });
      socket = created;
      return created;
    })().finally(() => {
      socketReady = null;
    });
    return socketReady;
  }

  // `notify`: republish the pool if the document's state changed (callers refreshing every
  // document publish once themselves).
  function displayStatus(entry: Entry): CollabDocStatus {
    const provider = entry.provider;
    if (entry.lifecycle === "loading" || entry.lifecycle === "unavailable") return entry.lifecycle;
    if (entry.lifecycle === "loadFailed") return "offline";
    if (connection === "auth-expired") return "auth-expired";
    if (!provider || connection === "offline" || connection === "idle") {
      return connection === "connecting" ? "connecting" : "offline";
    }
    if (connection === "connecting" || !provider.isSynced) return "connecting";
    return provider.unsyncedChanges > 0 ? "syncing" : "synced";
  }

  function refresh(entry: Entry, patch: Partial<CollabDocState> = {}, notify = true) {
    // A closing entry keeps the state it had.
    if (entry.lifecycle === "closing") return;
    const current = {
      ...entry.state.get(),
      ...patch,
      status: displayStatus(entry),
      unsent: entry.dirty,
    };
    if (entry.lifecycle === "open") {
      current.unsyncedChanges = entry.provider?.unsyncedChanges ?? current.unsyncedChanges;
    }
    const before = entry.state.get();
    entry.state.set(current);
    if (notify && entry.state.get() !== before) publish();
  }

  function persist(entry: Entry, fn: () => Promise<void>) {
    entry.writes = entry.writes.then(fn).catch(() => {
      // A failed write leaves the update in memory and in the server's copy once synced.
    });
  }

  // Typing makes an update per keystroke and each write is a database transaction, so updates
  // are written merged: at most every `flushMs`, and at once before the document closes, before
  // `whenSynced` resolves, and when the page is hidden or goes away.
  function flush(entry: Entry) {
    if (entry.flushTimer) clearTimeout(entry.flushTimer);
    entry.flushTimer = null;
    if (entry.unwritten.length === 0 && !entry.behind) return;
    const updates = entry.unwritten.splice(0);
    persist(entry, async () => {
      entry.appended++;
      try {
        if (entry.behind || entry.appended >= compactEvery) {
          // The whole state, which holds these updates (and any still unwritten).
          await options.persistence.replace(entry.id, Y.encodeStateAsUpdate(entry.ydoc));
          entry.appended = 0;
          entry.behind = false;
        } else if (updates.length > 0) {
          await options.persistence.append(
            entry.id,
            updates.length === 1 ? updates[0]! : Y.mergeUpdates(updates),
          );
        }
      } catch {
        entry.behind = !entry.dropped;
      }
    });
  }

  const flushAll = () => {
    for (const entry of entries.values()) flush(entry);
  };
  const onVisibility = () => {
    if (globalThis.document?.visibilityState === "hidden") flushAll();
  };
  globalThis.addEventListener?.("pagehide", flushAll);
  globalThis.document?.addEventListener("visibilitychange", onVisibility);

  function makeUnavailable(entry: Entry, reason: string) {
    if (entry.lifecycle !== "open") return;
    entry.lifecycle = "unavailable";
    const provider = entry.provider;
    entry.provider = null;
    provider?.destroy();
    if (entry.retryTimer) clearTimeout(entry.retryTimer);
    entry.retryTimer = null;
    if (entry.dirty) {
      // Nobody else has these changes.
      flush(entry);
    } else {
      if (entry.flushTimer) clearTimeout(entry.flushTimer);
      entry.flushTimer = null;
      entry.unwritten = [];
      entry.behind = false;
      entry.dropped = true;
      // The user lost access (or the page is gone): do not keep a readable copy on the device.
      persist(entry, () => options.persistence.clear(entry.id));
    }
    refresh(entry, { reason, readOnly: true, keptUnsent: entry.dirty });
    entry.gotBody();
  }

  function attach(entry: Entry, ws: HocuspocusProviderWebsocket) {
    if (entry.lifecycle !== "open" || entry.provider || closed) return;
    const provider = new HocuspocusProvider({
      websocketProvider: ws,
      name: entry.id,
      // Each provider is its own session on the server (`documentName\0sessionId`). Without it a
      // document closed and opened again at once raced there: the close is handled after the hooks
      // of the messages before it, the new provider's authentication reached the closing
      // connection and was dropped, and the document never synced.
      sessionAwareness: true,
      document: entry.ydoc,
      awareness: entry.awareness,
      token: async () => (await getToken()).token,
    });
    entry.provider = provider;
    provider.on("authenticated", ({ scope }: { scope: string }) => {
      entry.tokenRetries = 0;
      refresh(entry, { readOnly: scope === "readonly", reason: null });
    });
    provider.on("authenticationFailed", ({ reason }: { reason: string }) => {
      if (UNAVAILABLE_REASONS.has(reason)) return makeUnavailable(entry, reason);
      // "unauthenticated" (stale token) or the token could not be fetched: refresh and retry.
      token = null;
      const delay = backoffDelay(entry.tokenRetries++, tokenBackoff);
      refresh(entry, { reason });
      if (entry.retryTimer) clearTimeout(entry.retryTimer);
      entry.retryTimer = setTimeout(() => {
        entry.retryTimer = null;
        if (!entry.provider || entry.lifecycle !== "open") return;
        getToken().then(
          () => void entry.provider?.sendToken(),
          (error: unknown) => {
            if (isApiError(error) && error.kind === "auth") {
              setConnection("auth-expired");
              // The session ended: wait for the next sign-in (`resume`) instead of asking again.
              if (options.signedIn) return;
            } else refresh(entry, { reason: messageOf(error) });
            // Try again on the next failure callback.
            if (entry.provider && entry.lifecycle === "open") {
              entry.provider.permissionDeniedHandler(messageOf(error));
            }
          },
        );
      }, delay);
    });
    provider.on("synced", () => {
      refresh(entry);
      entry.gotBody();
    });
    provider.on("unsyncedChanges", ({ number }: { number: number }) => {
      if (number === 0 && provider.isSynced) {
        if (entry.dirty) {
          entry.dirty = false;
          persist(entry, () => options.persistence.setDirty(entry.id, false));
        }
        refresh(entry, { lastSyncedAt: new Date().toISOString(), unsyncedChanges: 0 });
      } else {
        refresh(entry, { unsyncedChanges: number });
      }
    });
    provider.on("stateless", ({ payload }: { payload: string }) => {
      let message: { type?: string; level?: string; readOnly?: boolean };
      try {
        message = JSON.parse(payload) as typeof message;
      } catch {
        return;
      }
      if (message.type !== "lydie.access") return;
      if (message.level === "none") return makeUnavailable(entry, "forbidden");
      refresh(entry, { level: message.level ?? null, readOnly: Boolean(message.readOnly) });
    });
    provider.on("close", ({ event }: { event: { code?: number; reason?: string } }) => {
      if (event.code === ACCESS_REVOKED_CODE || UNAVAILABLE_REASONS.has(event.reason ?? "")) {
        makeUnavailable(entry, event.reason || "forbidden");
        return;
      }
      refresh(entry);
      // The server ended this document's session but left the socket, so the socket's own reconnect
      // never asks again: a new token does, or its refusal says that the session is over.
      if (event.reason === "unauthenticated") {
        token = null;
        void provider.authenticate();
      }
    });
    provider.attach();
    if (user) entry.awareness.setLocalStateField("user", user);
    refresh(entry);
  }

  // `previous`: the entry this one takes the place of, whose last write is still on its way.
  function createEntry(docId: string, previous?: Entry): Entry {
    const ydoc = new Y.Doc({ gc: true });
    const awareness = new Awareness(ydoc);
    const state = createObservable<CollabDocState>(
      {
        status: "loading",
        readOnly: false,
        level: null,
        unsyncedChanges: 0,
        reason: null,
        lastSyncedAt: null,
        keptUnsent: false,
        unsent: false,
      },
      jsonEqual,
    );
    let resolveBody = () => {};
    const entry: Entry = {
      id: docId,
      lifecycle: "loading",
      ydoc,
      awareness,
      state,
      provider: null,
      refs: 0,
      loaded: Promise.resolve(),
      hasBody: false,
      body: new Promise<void>((resolve) => (resolveBody = resolve)),
      gotBody: () => {
        entry.hasBody = true;
        resolveBody();
      },
      stopWaiting: () => resolveBody(),
      writes: Promise.resolve(),
      appended: 0,
      unwritten: [],
      behind: false,
      dropped: false,
      flushTimer: null,
      dirty: false,
      tokenRetries: 0,
      retryTimer: null,
      waitingForSession: false,
      offUpdate: () => {},
      abort: new AbortController(),
      gone: null,
    };
    const onUpdate = (update: Uint8Array, origin: unknown) => {
      if (origin === FROM_DISK) return;
      if (entry.lifecycle === "loadFailed") return;
      const local = !(origin instanceof HocuspocusProvider);
      if (entry.lifecycle === "unavailable") {
        if (!local) return;
        // Typed before the editor heard. The copy may be cleared already, so all of it is kept.
        entry.dirty = true;
        persist(entry, async () => {
          await options.persistence.replace(docId, Y.encodeStateAsUpdate(ydoc));
          await options.persistence.setDirty(docId, true);
        });
        refresh(entry, { keptUnsent: true });
        return;
      }
      if (local && !entry.dirty) {
        entry.dirty = true;
        persist(entry, () => options.persistence.setDirty(docId, true));
        refresh(entry);
      }
      entry.unwritten.push(update);
      entry.flushTimer ??= setTimeout(() => flush(entry), flushMs);
    };
    ydoc.on("update", onUpdate);
    entry.offUpdate = () => ydoc.off("update", onUpdate);
    entry.loaded = (async () => {
      let stored: Uint8Array[];
      let dirtyIds: string[];
      if (previous?.gone?.writes) await previous.gone.done;
      try {
        [stored, dirtyIds] = await Promise.all([
          options.persistence.load(docId),
          options.persistence.dirty(),
        ]);
      } catch (error) {
        if (entry.lifecycle === "loading") {
          entry.lifecycle = "loadFailed";
          refresh(entry, { readOnly: true, reason: messageOf(error) });
        }
        throw error;
      }
      if (entry.lifecycle !== "loading") return;
      entry.dirty = dirtyIds.includes(docId);
      entry.appended = stored.length;
      if (stored.length > 0) {
        Y.transact(
          ydoc,
          () => {
            for (const update of stored) Y.applyUpdate(ydoc, update, FROM_DISK);
          },
          FROM_DISK,
        );
        // An update that builds on one this device never got shows nothing: that is no copy.
        const { clients, pendingStructs } = ydoc.store;
        if (clients.size > 0 || pendingStructs === null) entry.gotBody();
      }
      entry.lifecycle = "open";
      refresh(entry);
      const gate = options.gate?.(docId, entry.abort.signal) ?? Promise.resolve();
      gate.then(
        () =>
          ensureSocket().then(
            (ws) => attach(entry, ws),
            () => {
              if (connection === "auth-expired") entry.waitingForSession = true;
              refresh(entry);
            },
          ),
        // Aborted (released before the server had it): stays local; pushed when next opened.
        () => {},
      );
    })();
    // The state says so too; not everyone who opens a document waits for `loaded`.
    entry.loaded.catch(() => {});
    return entry;
  }

  function handle(entry: Entry): CollabDocument {
    entry.refs++;
    let released = false;
    return {
      id: entry.id,
      ydoc: entry.ydoc,
      awareness: entry.awareness,
      state: entry.state,
      loaded: entry.loaded,
      hasBody: () => entry.hasBody,
      body: entry.body,
      whenSynced: (timeoutMs) => whenSynced(entry, timeoutMs),
      release() {
        if (released) return;
        released = true;
        entry.refs--;
        if (entry.refs === 0) void dispose(entry);
      },
    };
  }

  function whenSynced(entry: Entry, timeoutMs = 30_000): Promise<void> {
    return new Promise((resolve, reject) => {
      const check = (s: CollabDocState) => {
        if (s.status === "synced" && s.unsyncedChanges === 0) {
          finish();
          flush(entry);
          entry.writes.then(() => resolve(), resolve);
          return true;
        }
        if (s.status === "unavailable") {
          finish();
          reject(new Error(`Document ${entry.id} is unavailable (${s.reason ?? "unknown"})`));
          return true;
        }
        return false;
      };
      const timer = setTimeout(() => {
        finish();
        reject(new Error(`Timed out waiting for ${entry.id} to sync`));
      }, timeoutMs);
      const off = entry.state.subscribe((s) => void check(s));
      function finish() {
        clearTimeout(timer);
        off();
      }
      check(entry.state.get());
    });
  }

  function dispose(entry: Entry): Promise<void> {
    if (!entry.gone) {
      const writes = entry.lifecycle !== "loading" || entry.unwritten.length > 0;
      entry.gone = { done: letGo(entry), writes };
    }
    return entry.gone.done;
  }

  async function letGo(entry: Entry) {
    entry.lifecycle = "closing";
    entry.stopWaiting();
    entry.abort.abort();
    if (entry.retryTimer) clearTimeout(entry.retryTimer);
    entry.retryTimer = null;
    await entry.loaded.catch(() => {});
    entry.provider?.destroy();
    entry.provider = null;
    entry.offUpdate();
    flush(entry);
    await entry.writes;
    entry.ydoc.destroy();
    if (entries.get(entry.id) === entry) entries.delete(entry.id);
    publish();
    if (entries.size === 0 && socket && !closed) {
      if (idleTimer) clearTimeout(idleTimer);
      idleTimer = setTimeout(() => {
        idleTimer = null;
        if (entries.size === 0) socket?.disconnect();
      }, options.idleDisconnectMs ?? 30_000);
    }
  }

  // Signed in again after the session ended: fresh tokens, and every document that was refused
  // (or never got its socket) connects again.
  function resume({ keepToken = false } = {}) {
    if (closed || connection !== "auth-expired") return;
    if (!keepToken) token = null;
    setConnection(socket ? (socket.status === "connected" ? "connected" : "connecting") : "idle");
    for (const entry of entries.values()) {
      if (entry.lifecycle !== "open") continue;
      entry.tokenRetries = 0;
      if (entry.retryTimer) clearTimeout(entry.retryTimer);
      entry.retryTimer = null;
      if (entry.provider) {
        void entry.provider.sendToken();
      } else if (entry.waitingForSession) {
        entry.waitingForSession = false;
        ensureSocket().then(
          (ws) => attach(entry, ws),
          () => {
            if (connection === "auth-expired") entry.waitingForSession = true;
            refresh(entry);
          },
        );
      }
      refresh(entry, {}, false);
    }
    publish();
  }
  const offSignedIn = options.signedIn?.subscribe((signedIn) => {
    if (signedIn) resume();
  });

  return {
    status,
    open(docId) {
      if (closed) throw new Error("Collab is closed");
      let entry = entries.get(docId);
      if (!entry || entry.lifecycle === "closing") {
        entry = createEntry(docId, entry);
        entries.set(docId, entry);
        publish();
      }
      return handle(entry);
    },
    warm(docId, holdMs = 10_000) {
      if (closed) return;
      const letGo = () => {
        const held = warmed.get(docId);
        if (!held) return;
        warmed.delete(docId);
        held.doc.release();
      };
      const held = warmed.get(docId);
      if (held) clearTimeout(held.timer);
      const doc = held?.doc ?? this.open(docId);
      warmed.set(docId, { doc, timer: setTimeout(letGo, holdMs) });
      const entry = entries.get(docId);
      if (!entry || entry.hasBody) return;
      return entry.body;
    },
    setUser(next) {
      user = next;
      for (const entry of entries.values()) entry.awareness.setLocalStateField("user", next);
    },
    async pushPending(timeoutMs = 30_000) {
      const ids = await options.persistence.dirty();
      const pushed: string[] = [];
      const pending: string[] = [];
      await Promise.all(
        ids.map(async (id) => {
          const doc = this.open(id);
          try {
            await doc.loaded;
            await doc.whenSynced(timeoutMs);
            pushed.push(id);
          } catch {
            pending.push(id);
          } finally {
            doc.release();
          }
        }),
      );
      return { pushed, pending };
    },
    async forgetUnreadable(readable) {
      const [stored, dirty] = await Promise.all([
        options.persistence.stored(),
        options.persistence.dirty(),
      ]);
      const keep = new Set(dirty);
      const forgotten: string[] = [];
      for (const id of stored) {
        if (closed || keep.has(id) || entries.has(id) || (await readable(id))) continue;
        if (entries.has(id)) continue;
        await options.persistence.clear(id);
        forgotten.push(id);
      }
      return forgotten;
    },
    async discard(docId) {
      const entry = entries.get(docId);
      if (!entry) return options.persistence.clear(docId);
      if (entry.lifecycle !== "unavailable") return;
      entry.dirty = false;
      entry.behind = false;
      entry.dropped = true;
      persist(entry, () => options.persistence.clear(docId));
      await entry.writes;
      refresh(entry, { keptUnsent: false });
    },
    async flush() {
      flushAll();
      await Promise.all([...entries.values()].map((entry) => entry.writes));
    },
    wake() {
      if (closed || connection === "auth-expired") return;
      socketWait?.wake();
      if (entries.size > 0) socket?.replace();
    },
    close() {
      closing ??= (async () => {
        closed = true;
        offSignedIn?.();
        globalThis.removeEventListener?.("pagehide", flushAll);
        globalThis.document?.removeEventListener("visibilitychange", onVisibility);
        if (idleTimer) clearTimeout(idleTimer);
        idleTimer = null;
        socketWait?.wake();
        for (const held of warmed.values()) clearTimeout(held.timer);
        warmed.clear();
        await Promise.all([...entries.values()].map((entry) => dispose(entry)));
        socket?.destroy();
        socket = null;
        setConnection("idle");
      })();
      return closing;
    },
  };
}
