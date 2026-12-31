import { HocuspocusProvider, HocuspocusProviderWebsocket } from "@hocuspocus/provider";
import { Awareness } from "y-protocols/awareness";
import * as Y from "yjs";

import { AbortedError, backoffDelay, sleep } from "../backoff.ts";
import type { BackoffOptions } from "../backoff.ts";
import { requireSecure } from "../connector.ts";
import { isApiError, messageOf } from "../http.ts";
import type { ApiClient } from "../http.ts";
import { wordsOf } from "../pages/text.ts";
import { createObservable, jsonEqual } from "../types.ts";
import type { AppLifecycle, Observable } from "../types.ts";
import { yjsListener } from "../yjs-listener.ts";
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
  // This device cannot store what was typed, and the server does not have it: it is only in memory.
  // It is tried again until it succeeds.
  isUnsafe: boolean;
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
  // Whether the page says anything (words, an image, an embed), as it is written.
  readonly hasText: Observable<boolean>;
  // Its words, one paragraph per block.
  text(): string;
  // Resolves when the server has every local change (status "synced"); rejects when the document
  // becomes unavailable or the timeout passes.
  whenSynced(timeoutMs?: number): Promise<void>;
  // Drops this handle. The connection closes when the last handle is released; unsynced changes
  // stay on the device and are pushed the next time the document (or `pushPending`) connects.
  release(): void;
};

// Blocks and marks of a line that say nothing while they are empty.
const SILENT = new Set(["paragraph", "heading", "codeBlock", "hardBreak"]);

function saysSomething(type: Y.XmlFragment | Y.XmlText): boolean {
  if (type instanceof Y.XmlText) {
    return (type.toDelta() as { insert: unknown }[]).some(
      ({ insert }) => typeof insert !== "string" || insert.trim() !== "",
    );
  }
  if (type.length === 0) return type instanceof Y.XmlElement && !SILENT.has(type.nodeName);
  return (type.toArray() as (Y.XmlElement | Y.XmlText)[]).some(saysSomething);
}

// `CollabDocument.hasText` of any page body.
export function textIn(ydoc: Y.Doc): Observable<boolean> {
  const get = () => saysSomething(ydoc.getXmlFragment("default"));
  return {
    get,
    subscribe(listener) {
      const changed = () => listener(get());
      ydoc.on("update", changed);
      return () => ydoc.off("update", changed);
    },
  };
}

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
  // An open page forgets its deleted lines once nothing was typed in it for this long. Default 10 min.
  clearDeletedMs?: number;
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
  // A web page: `pageLifecycle` (browser.ts), or the last half second of typing is lost with the tab.
  lifecycle?: AppLifecycle;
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
  // An open document has had changes for a moment that the server has not confirmed.
  readonly hasUnsentText: Observable<boolean>;
  // The document of a page that is open and has its body, to read; does not open it.
  peek(docId: string): Y.Doc | null;
  setUser(user: CollabUser): void;
  // Connects every document with unacknowledged local edits (from earlier sessions too) until the
  // server has them. Resolves with what was pushed and what is still pending.
  pushPending(timeoutMs?: number): Promise<{ pushed: string[]; pending: string[] }>;
  // Called when the last handle of a document is released with changes the server has not taken (not
  // for those `pushPending` opened itself). Returns what stops it.
  onLeftUnsent(listener: (docId: string) => void): () => void;
  // Forgets the stored copy of each document that `readable` leaves out of those it is asked about:
  // this user may no longer read it (sync removed it, or the access to it). Not one that is open here
  // or holds edits the server has not acknowledged (those find out when they connect). Resolves with
  // the documents forgotten.
  forgetUnreadable(
    readable: (docIds: readonly string[]) => Promise<ReadonlySet<string>>,
  ): Promise<string[]>;
  // Forgets the copy kept for a document's unsent changes (`keptUnsent`).
  discard(docId: string): Promise<void>;
  // Writes what still waits in memory to the device now. `lifecycle` does this by itself; an app without
  // one calls it when it goes to the background.
  flush(): Promise<void>;
  // Connects again at once, after the app was suspended: the socket may have died without saying
  // so, and a retry may be sitting out its delay.
  wake(): void;
  close(): Promise<void>;
};

type Token = { url: string; token: string; expiresAt: number };

// Taking the mark "unsent" off waits for this long without typing: it was put back at the next letter.
const SENT_MARK_MS = 2_000;

// What is typed is confirmed well within this: to say each letter is on its way would only flicker.
const UNSENT_GRACE_MS = 1_000;

// Writes in a row that fail before it is said: one may fail for reasons that pass at once.
const UNSAFE_AFTER = 3;

// How long `close` keeps trying to write text that is nowhere else.
const CLOSE_GRACE_MS = 5_000;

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
  // What was stored is in `ydoc`. Before that, nothing may take its place.
  isRead: boolean;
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
  // Writes that failed since the last one that did not.
  failedWrites: number;
  flushTimer: ReturnType<typeof setTimeout> | null;
  // The same page, closed just now, has written what it had to, and so has the one before that: it may
  // have said that all was sent, and what is typed here must be marked after it.
  before: Promise<void>;
  // Takes the mark off the stored copy once nothing was typed for a while.
  sentTimer: ReturnType<typeof setTimeout> | null;
  // Forgets the deleted lines once the page is quiet.
  quietTimer: ReturnType<typeof setTimeout> | null;
  dirty: boolean;
  // The stored copy says it is dirty; null when that is not known, as after a write that failed.
  marked: boolean | null;
  // The last handle was `pushPending`'s.
  isPush: boolean;
  tokenRetries: number;
  retryTimer: ReturnType<typeof setTimeout> | null;
  // Past its gate, but the socket could not be had because the session had ended: attached when
  // the session is back.
  waitingForSession: boolean;
  offUpdate: () => void;
  // Aborted when the entry is disposed (stops waiting for the gate).
  abort: AbortController;
  // Set as it is disposed. `tried`: its last write was tried; `done`: the write is there, or was given
  // up. `writes` is false for one that was still being read, which has nothing to write.
  gone: { tried: Promise<void>; done: Promise<void>; writes: boolean } | null;
};

// What of the deleted a page that is open forgets: not its lines, nor what is in one. What someone typed in a line
// before they had it deleted arrives in that, and the editor that wrote the line again carries it over.
const isForgotten = ({ content, parent }: Y.Item) =>
  !(content instanceof Y.ContentType) && !(parent as Y.AbstractType<unknown>)._item?.deleted;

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
  const clearDeletedMs = options.clearDeletedMs ?? 600_000;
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
  // Aborted by `close`: ends the waits between the last writes of documents that are going.
  const leaving = new AbortController();
  const unsentListeners = new Set<(docId: string) => void>();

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
    watchUnsent();
  };

  const hasUnsentText = createObservable(false);
  const unsentSince = new Map<string, number>();
  let unsentTimer: ReturnType<typeof setTimeout> | null = null;
  function watchUnsent() {
    if (unsentTimer) clearTimeout(unsentTimer);
    unsentTimer = null;
    for (const id of unsentSince.keys()) if (!entries.get(id)?.dirty) unsentSince.delete(id);
    if (closed) return;
    const now = Date.now();
    for (const { id, dirty } of entries.values()) {
      if (dirty && !unsentSince.has(id)) unsentSince.set(id, now);
    }
    const left = Math.min(...unsentSince.values()) + UNSENT_GRACE_MS - now;
    hasUnsentText.set(left <= 0);
    if (left > 0 && left < Infinity) unsentTimer = setTimeout(watchUnsent, left);
  }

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
      // The idle connection was closed, or is closing: until that is confirmed it says "connected".
      if (!socket.shouldConnect) socket.replace();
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
          // The provider only watches a connection that has said something: one that dies as it opens
          // would be taken for connected for good.
          if (s === "connected") created.lastMessageReceived = Date.now();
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
      isUnsafe: entry.dirty && entry.behind && entry.failedWrites >= UNSAFE_AFTER,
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
  // `whileTyping`: the stored copy may go on saying "unsent" of text that was just sent.
  function flush(entry: Entry, whileTyping = false) {
    if (entry.flushTimer) clearTimeout(entry.flushTimer);
    entry.flushTimer = null;
    const leavesMark = whileTyping && entry.sentTimer !== null;
    if (!leavesMark) stopSentTimer(entry);
    const isMarkRight = leavesMark || entry.dirty === entry.marked;
    if (entry.unwritten.length === 0 && !entry.behind && isMarkRight) return;
    const updates = entry.unwritten.splice(0);
    persist(entry, async () => {
      entry.appended++;
      try {
        // The stored mark may be gone: another window sent all of its own, or the page was purged and the
        // server gave it back. So it is written again, but after the text, which must not wait for it.
        const isBelieved = entry.dirty && entry.marked === true;
        if (!isBelieved && (!leavesMark || entry.dirty)) await mark(entry);
        if (entry.behind && !entry.isRead) {
          // `ydoc` lacks what is stored, which may have been sent to nobody: that must stay.
          await options.persistence.append(entry.id, Y.encodeStateAsUpdate(entry.ydoc));
          entry.behind = false;
        } else if (entry.behind || entry.appended >= compactEvery) {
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
        if (isBelieved && entry.dirty) {
          entry.marked = null;
          await mark(entry);
        }
        entry.failedWrites = 0;
        refresh(entry);
      } catch {
        writeFailed(entry);
      }
    });
  }

  // Unmarked, the text would lie here and never be sent.
  async function mark(entry: Entry) {
    const { dirty } = entry;
    if (dirty === entry.marked || entry.dropped) return;
    entry.marked = null;
    await options.persistence.setDirty(entry.id, dirty);
    entry.marked = dirty;
  }

  function stopSentTimer(entry: Entry) {
    if (entry.sentTimer) clearTimeout(entry.sentTimer);
    entry.sentTimer = null;
  }

  // Only what the server has: offline, what others typed in those lines may still be on its way.
  function waitForQuiet(entry: Entry) {
    if (entry.quietTimer) clearTimeout(entry.quietTimer);
    entry.quietTimer = setTimeout(() => {
      entry.quietTimer = null;
      if (entry.lifecycle === "closing") return;
      if (displayStatus(entry) !== "synced") return waitForQuiet(entry);
      const { store } = entry.ydoc;
      Y.tryGc(Y.createDeleteSetFromStructStore(store), store, () => true);
    }, clearDeletedMs);
  }

  // Something that Yjs told of was not dealt with: the whole text is written once more, with its mark.
  function writeAnew(entry: Entry) {
    entry.marked = null;
    entry.behind = true;
    entry.flushTimer ??= setTimeout(() => flush(entry), flushMs);
  }

  // `isText`: what is stored lacks something, and not only the mark that it was sent.
  function writeFailed(entry: Entry, isText = true) {
    if (entry.dropped) return;
    entry.behind ||= isText;
    if (entry.lifecycle === "closing") {
      // `letGo` tries again. The page is closed, and its text can still be lost with the app.
      const isUnsafe = isText && entry.dirty && ++entry.failedWrites >= UNSAFE_AFTER;
      if (isUnsafe) entry.state.set({ ...entry.state.get(), isUnsafe });
      return publish();
    }
    const delay = backoffDelay(entry.failedWrites++, { baseMs: flushMs, maxMs: 10_000 });
    refresh(entry);
    entry.flushTimer ??= setTimeout(() => flush(entry, true), delay);
  }

  const flushAll = () => {
    for (const entry of entries.values()) flush(entry);
  };
  const offHidden = options.lifecycle?.onHidden(flushAll);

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
      stopSentTimer(entry);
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
      if (!entry.hasBody && entry.appended === 0 && entry.unwritten.length === 0) {
        // An empty page tells of no change: kept as well, or offline it looks like one that never came.
        entry.unwritten.push(Y.encodeStateAsUpdate(entry.ydoc));
        flush(entry);
      }
      entry.gotBody();
    });
    const onUnsynced = ({ number }: { number: number }) => {
      if (number === 0 && provider.isSynced) {
        if (entry.dirty) {
          entry.dirty = false;
          entry.sentTimer = setTimeout(() => {
            entry.sentTimer = null;
            persist(entry, () => mark(entry).catch(() => writeFailed(entry, entry.dirty)));
          }, SENT_MARK_MS);
        }
        refresh(entry, { lastSyncedAt: new Date().toISOString(), unsyncedChanges: 0 });
      } else {
        refresh(entry, { unsyncedChanges: number });
      }
    };
    provider.on(
      "unsyncedChanges",
      yjsListener("counting unsent changes", onUnsynced, () => writeAnew(entry)),
    );
    provider.on("stateless", ({ payload }: { payload: string }) => {
      let message: { type?: string; level?: string; readOnly?: boolean };
      try {
        message = JSON.parse(payload) as typeof message;
      } catch {
        return;
      }
      if (message.type !== "lydie.access") return;
      if (message.level === "none") return makeUnavailable(entry, "forbidden");
      const wasReadOnly = entry.state.get().readOnly;
      refresh(entry, { level: message.level ?? null, readOnly: Boolean(message.readOnly) });
      // The server dropped what came while the page was read-only, and does not ask for it again.
      if (wasReadOnly && !message.readOnly && entry.dirty) provider.forceSync();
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
        isUnsafe: false,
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
      isRead: false,
      body: new Promise<void>((resolve) => (resolveBody = resolve)),
      gotBody: () => {
        entry.hasBody = true;
        resolveBody();
      },
      stopWaiting: () => resolveBody(),
      writes: Promise.resolve(),
      before: Promise.all([
        previous?.gone?.writes ? previous.gone.tried : null,
        previous?.before,
      ]).then(() => previous?.writes),
      appended: 0,
      unwritten: [],
      behind: false,
      dropped: false,
      failedWrites: 0,
      flushTimer: null,
      sentTimer: null,
      quietTimer: null,
      dirty: false,
      marked: false,
      isPush: false,
      tokenRetries: 0,
      retryTimer: null,
      waitingForSession: false,
      offUpdate: () => {},
      abort: new AbortController(),
      gone: null,
    };
    const handleUpdate = (update: Uint8Array, origin: unknown) => {
      if (origin === FROM_DISK) return;
      if (entry.lifecycle === "loadFailed") return;
      const local = !(origin instanceof HocuspocusProvider);
      if (entry.lifecycle === "unavailable") {
        if (!local) return;
        // Typed before the editor heard. The copy may be cleared already, so all of it is kept.
        entry.dirty = true;
        entry.marked = false;
        entry.dropped = false;
        entry.behind = true;
        flush(entry);
        refresh(entry, { keptUnsent: true });
        return;
      }
      if (local && !entry.dirty) {
        entry.dirty = true;
        stopSentTimer(entry);
        persist(entry, () => mark(entry).catch(() => writeFailed(entry)));
        refresh(entry);
      }
      waitForQuiet(entry);
      entry.unwritten.push(update);
      entry.flushTimer ??= setTimeout(() => flush(entry, true), flushMs);
    };
    const onUpdate = yjsListener("storing a change", handleUpdate, (_update, origin) => {
      if (origin === FROM_DISK || entry.lifecycle === "loadFailed") return;
      if (!(origin instanceof HocuspocusProvider)) {
        stopSentTimer(entry);
        entry.dirty = true;
        entry.dropped = false;
      } else if (entry.lifecycle === "unavailable") return;
      writeAnew(entry);
    });
    ydoc.on("update", onUpdate);
    entry.offUpdate = () => ydoc.off("update", onUpdate);
    entry.loaded = (async () => {
      let stored: Uint8Array[];
      let dirtyIds: string[];
      if (previous) await entry.before;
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
      entry.marked = entry.dirty;
      entry.appended = stored.length;
      if (previous?.behind && previous.dirty) {
        // Its text is only in memory: this document has it from here on.
        Y.applyUpdate(ydoc, Y.encodeStateAsUpdate(previous.ydoc), FROM_DISK);
        previous.dropped = true;
        entry.writes = previous.writes;
        entry.dirty = true;
        entry.behind = true;
        entry.gotBody();
        flush(entry);
      }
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
      // From here on: what was stored is cleared of its deleted lines each time it is read.
      ydoc.gcFilter = isForgotten;
      entry.isRead = true;
      entry.lifecycle = "open";
      refresh(entry);
      const gate = options.gate?.(docId, entry.abort.signal) ?? Promise.resolve();
      // It says nothing about the page, so it need not wait. A failure is met again by the socket.
      if (options.gate && connection !== "auth-expired") getToken().catch(() => {});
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

  function handle(entry: Entry, isPush = false): CollabDocument {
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
      hasText: textIn(entry.ydoc),
      text: () => wordsOf(entry.ydoc),
      whenSynced: (timeoutMs) => whenSynced(entry, timeoutMs),
      release() {
        if (released) return;
        released = true;
        entry.refs--;
        entry.isPush = isPush;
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
      const tried = lastWrite(entry);
      entry.gone = { tried, done: tried.then(() => letGo(entry)), writes };
    }
    return entry.gone.done;
  }

  async function lastWrite(entry: Entry) {
    entry.lifecycle = "closing";
    if (entry.quietTimer) clearTimeout(entry.quietTimer);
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
  }

  // While what was typed is nowhere but here, the document stays and the write is tried again, until
  // it succeeds or the same document, opened again, has taken the text over.
  async function letGo(entry: Entry) {
    // All was sent, and the stored copy does not say so yet. Once the page is open again that is for the
    // new one to say: it may have text that was not.
    const isMarkOld = () =>
      !closed &&
      !entry.dirty &&
      entry.marked !== false &&
      !entry.dropped &&
      entries.get(entry.id) === entry;
    const isOnlyHere = () => entry.behind && entry.dirty && !entry.dropped;
    let giveUpAt = Infinity;
    for (let attempt = 0; isOnlyHere() || isMarkOld(); attempt++) {
      if (closed) giveUpAt = Math.min(giveUpAt, Date.now() + CLOSE_GRACE_MS);
      if (Date.now() >= giveUpAt) {
        console.error(`What was typed last in ${entry.id} could not be stored`);
        break;
      }
      const delay = backoffDelay(attempt, { baseMs: 50, maxMs: closed ? 1_000 : 10_000 });
      await sleep(delay, closed ? undefined : leaving.signal).catch((error: unknown) => {
        if (!(error instanceof AbortedError)) throw error;
        attempt = 0;
      });
      if (!isOnlyHere() && !isMarkOld()) break;
      flush(entry);
      await entry.writes;
    }
    entry.ydoc.destroy();
    if (entries.get(entry.id) === entry) entries.delete(entry.id);
    publish();
    if (entry.dirty && !entry.dropped && !entry.isPush && !closed) {
      for (const listener of unsentListeners) listener(entry.id);
    }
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
    setConnection(socket ? "connecting" : "idle");
    // A new connection: this one may have died without a word while nothing was allowed over it.
    socket?.replace();
    for (const entry of entries.values()) {
      if (entry.lifecycle !== "open") continue;
      entry.tokenRetries = 0;
      if (entry.retryTimer) clearTimeout(entry.retryTimer);
      entry.retryTimer = null;
      if (!entry.provider && entry.waitingForSession) {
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

  function open(docId: string, isPush = false): CollabDocument {
    if (closed) throw new Error("Collab is closed");
    let entry = entries.get(docId);
    if (!entry || entry.lifecycle === "closing") {
      entry = createEntry(docId, entry);
      entries.set(docId, entry);
      publish();
    }
    return handle(entry, isPush);
  }

  return {
    status,
    hasUnsentText,
    open: (docId) => open(docId),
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
      const doc = held?.doc ?? open(docId);
      warmed.set(docId, { doc, timer: setTimeout(letGo, holdMs) });
      const entry = entries.get(docId);
      if (!entry || entry.hasBody) return;
      return entry.body;
    },
    peek(docId) {
      const entry = entries.get(docId);
      return entry?.lifecycle === "open" && entry.hasBody ? entry.ydoc : null;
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
          const doc = open(id, true);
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
    onLeftUnsent(listener) {
      unsentListeners.add(listener);
      return () => unsentListeners.delete(listener);
    },
    async forgetUnreadable(readable) {
      const [stored, dirty] = await Promise.all([
        options.persistence.stored(),
        options.persistence.dirty(),
      ]);
      const isUnsent = new Set(dirty);
      const closedHere = stored.filter((id) => !isUnsent.has(id) && !entries.has(id));
      if (closed || closedHere.length === 0) return [];
      const keep = await readable(closedHere);
      const forgotten: string[] = [];
      for (const id of closedHere) {
        if (keep.has(id)) continue;
        // Opened, and perhaps written in and closed again, since it was asked about.
        if (closed || entries.has(id) || (await options.persistence.dirty()).includes(id)) continue;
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
      stopSentTimer(entry);
      entry.marked = false;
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
        if (unsentTimer) clearTimeout(unsentTimer);
        leaving.abort();
        unsentListeners.clear();
        offSignedIn?.();
        offHidden?.();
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
