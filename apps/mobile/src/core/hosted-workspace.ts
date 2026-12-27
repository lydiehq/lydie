// A hosted workspace on this phone: the signed-in person's synced database beside the local one,
// which it never touches. Free of React Native, so the tests run it on the Node driver.
import { LYDIE_VERSION, LydieError } from "@lydie/contract";
import type { Operations, SearchHit } from "@lydie/contract";
import { coreHandlers, createRuntime } from "@lydie/runtime";
import type { Handlers, Runtime } from "@lydie/runtime";
import { createPageTexts, queries } from "@lydie/store";
import type { PageTexts, Store } from "@lydie/store";
import {
  colourFor,
  createHostedBackendParts,
  createSignedOutUsers,
  forgetSignedOutUsers,
  hasUnsyncedChanges,
} from "@lydie/sync";
import type { KeyValueStorage, Observable, RejectedChange, Session, SyncStatus } from "@lydie/sync";

import { openHostedBody } from "./hosted-body";
import type { HostedBody } from "./hosted-body";
import { createImageResolver } from "./hosted-images";
import type { ImageAnswer, ImageRequest } from "./hosted-images";
import { createHostedPhotos } from "./hosted-photos";
import type { AccountFiles, HostedPhotos } from "./hosted-photos";
import { createPrefetch } from "./hosted-prefetch";
import { plainText } from "./hosted-text";
import { createInbox } from "./inbox";
import type { Inbox } from "./inbox";
import { handledOperations } from "./local-workspace";
import { createTextIndex } from "./search-hosted-index";
import type { TextIndex } from "./search-hosted-index";

export type HostedWorkspace = {
  store: Store;
  runtime: Runtime<Operations>;
  workspaceId: string;
  status: Observable<SyncStatus>;
  // Changes the server refused, until dismissed.
  rejected: Observable<readonly RejectedChange[]>;
  dismissRejected(): void;
  // Someone else signed in under it: sync has stopped and it must be closed.
  needsReopen: Observable<boolean>;
  // Pages by their text on the server.
  search(query: string, limit: number, signal?: AbortSignal): Promise<SearchHit[]>;
  // Pages by their text as this phone has it: those that were opened here or fetched ahead.
  searchHere(query: string, limit: number): Promise<SearchHit[]>;
  // What is for the person who is signed in.
  inbox: Inbox;
  // This page is about to be opened: call it as a finger goes down on its row.
  prepare(documentId: string): void;
  // Whether the page's document is in memory, open or kept a little longer.
  isHeld(documentId: string): boolean;
  // Pages that may be opened next, likeliest first: their text is fetched when it is not here.
  prefetch(documentIds: readonly string[]): void;
  // The text of a page. Close it when its screen goes.
  openBody(documentId: string): HostedBody;
  resolveImage: (request: ImageRequest) => Promise<ImageAnswer>;
  // Adding photos to pages; absent without `files`.
  photos?: HostedPhotos;
  // What was written here on pages that are gone from this phone and never reached the server.
  // Kept until `discardText`; a page that comes back takes it up again.
  keptTexts(): Promise<KeptText[]>;
  discardText(documentId: string): Promise<void>;
  // Called when a page goes and leaves such a text.
  onKept(listener: () => void): () => void;
  // Connects; the screens read the database meanwhile.
  start(): Promise<void>;
  // The app is leaving the foreground: resolves when what was typed is stored on this phone.
  pause(): Promise<void>;
  // It is back: connects again and sends what waits, without sitting out the retry delay.
  resume(): void;
  close(): Promise<void>;
};

export type KeptText = { documentId: string; text: string };

export type OpenSyncedStore = (options: { dbFilename: string; mode: "synced" }) => Promise<Store>;

export function bodiesBlocked(): LydieError {
  return new LydieError("forbidden", "A hosted page's text is not written as Markdown here");
}

// A hosted body is a shared document (hosted-body.ts) and the server makes its Markdown. The
// database here has none, so to these operations every page looks empty, and an uploaded Markdown
// body would replace what is there. Composite operations reach bodies through these handlers too.
const withoutBodies: Handlers<Operations> = {
  "doc.updateBody": () => Promise.reject(bodiesBlocked()),
  "doc.restoreVersion": () => Promise.reject(bodiesBlocked()),
  "doc.create": (ctx, input) =>
    input.markdown === undefined
      ? coreHandlers["doc.create"]!(ctx, input)
      : Promise.reject(bodiesBlocked()),
};

export async function openHostedWorkspace(options: {
  // Loaded: signed in, or expired (what is on the phone still opens).
  session: Session;
  workspaceId: string;
  openStore: OpenSyncedStore;
  // Where this account's photos are kept until they are sent.
  files?: AccountFiles;
  // Tests only: a WebSocket that can be slowed down and cut.
  webSocket?: unknown;
}): Promise<HostedWorkspace> {
  const { session, workspaceId } = options;
  const bodies = new Set<HostedBody>();
  const isBusy = () => [...bodies].some((body) => body.status.get().kind === "loading");
  let texts: PageTexts | undefined;
  let index: TextIndex | undefined;
  const parts = await createHostedBackendParts({
    scope: { kind: "hosted", workspaceId },
    baseUrl: session.baseUrl,
    version: LYDIE_VERSION,
    session,
    // Used only without a `session`.
    secrets: { get: async () => null, set: async () => {}, delete: async () => {} },
    openStore: options.openStore,
    ...(options.files ? { blob: options.files } : {}),
    yjs(_user, store) {
      texts = createPageTexts(store.db);
      index = createTextIndex({ yjs: store.yjs, texts, isBusy });
      return index.storage;
    },
    ...(options.webSocket ? { WebSocketPolyfill: options.webSocket } : {}),
    createRuntime: ({ store, actor, versions }) =>
      createRuntime<Operations>({
        ...store.ports,
        registry: handledOperations(),
        handlers: withoutBodies,
        versions,
        actor,
      }),
  });
  const { user, store } = parts;
  const collab = parts.collab!;
  const remoteImage = createImageResolver({ api: session.api, store, workspaceId });
  const photos = options.files
    ? createHostedPhotos({ store, runtime: parts.runtime, workspaceId }, options.files)
    : undefined;
  const inbox = createInbox({
    store,
    workspaceId,
    userId: user.id,
    isReady: () => !parts.status.get().awaitingFirstSync,
  });
  const flushBodies = async () => {
    await Promise.all([...bodies].map((body) => body.flush()));
    await collab.flush();
  };
  const prefetch = createPrefetch({
    collab,
    stored: () => store.yjs.stored(),
    isBusy,
  });
  // Once each time the app comes to the foreground, when the list of pages is up to date.
  let isSeeded = false;
  const seed = () => {
    const { state, awaitingFirstSync } = parts.status.get();
    if (isSeeded || state !== "synced" || awaitingFirstSync) return;
    isSeeded = true;
    likelyPages(store, workspaceId).then(prefetch.add, () => {
      isSeeded = false;
    });
    index?.catchUp().catch((error: unknown) => console.warn("Indexing pages", error));
  };
  const offSeed = parts.status.subscribe(seed);
  return {
    store,
    runtime: parts.runtime,
    workspaceId,
    status: parts.status,
    rejected: parts.sync.rejected,
    dismissRejected: () => parts.sync.dismissRejected(),
    needsReopen: parts.needsReopen,
    search: (query, limit, signal) => parts.search({ workspaceId, query, limit }, signal),
    searchHere: async (query, limit) => (await texts?.search(workspaceId, query, { limit })) ?? [],
    inbox,
    prepare: prefetch.prepare,
    isHeld: (documentId) => documentId in collab.status.get().documents,
    prefetch: prefetch.add,
    openBody(documentId) {
      const body = openHostedBody({
        documentId,
        collab,
        store,
        user: { name: user.name || user.email, color: colourFor(user.id) },
      });
      bodies.add(body);
      const off = body.status.subscribe(prefetch.next);
      return {
        ...body,
        async close() {
          off();
          await body.close();
          bodies.delete(body);
          prefetch.next();
        },
      };
    },
    resolveImage: (request) =>
      photos ? photos.resolve(request, remoteImage) : remoteImage(request),
    ...(photos ? { photos } : {}),
    async keptTexts() {
      const kept: KeptText[] = [];
      for (const documentId of await store.yjs.dirty()) {
        // Still a page of this person's: it is sent when there is a connection.
        if ((await store.query(queries.myAccess(documentId))).length > 0) continue;
        const text = plainText(await store.yjs.load(documentId));
        if (text) kept.push({ documentId, text });
      }
      return kept;
    },
    discardText: (documentId) => collab.discard(documentId),
    onKept(listener) {
      const told = new Set<string>();
      return collab.status.subscribe(({ documents }) => {
        for (const [id, { keptUnsent }] of Object.entries(documents)) {
          if (!keptUnsent || told.has(id)) continue;
          told.add(id);
          listener();
        }
      });
    },
    start: () => parts.start(),
    pause() {
      prefetch.pause();
      index?.pause();
      return flushBodies();
    },
    resume() {
      collab.wake();
      prefetch.resume();
      index?.resume();
      isSeeded = false;
      seed();
      void parts.sync.flush().catch(() => {});
    },
    async close() {
      offSeed();
      prefetch.close();
      photos?.close();
      await inbox.close();
      // Before the pool: it lets go of the documents the views still write to.
      await Promise.all([...bodies].map((body) => body.close()));
      await index?.close();
      await parts.close();
    },
  };
}

// Favorites, what was edited last and the top of the workspace.
const LIKELY = 25;
export async function likelyPages(
  store: Pick<Store, "query">,
  workspaceId: string,
): Promise<string[]> {
  const [favorites, recent, top] = await Promise.all([
    store.query(queries.favorites(workspaceId)),
    store.query(queries.recent(workspaceId, { limit: LIKELY })),
    store.query(queries.firstChildren(workspaceId, null, { limit: LIKELY })),
  ]);
  return [
    ...favorites.slice(0, LIKELY).map(({ documentId }) => documentId),
    ...recent.map(({ id }) => id),
    ...top.map(({ id }) => id),
  ];
}

// The app is leaving the foreground. Storing what was typed comes first; `mark` keeps the account's
// files out of backups and may fail.
export async function leaveForeground(
  hosted: Pick<HostedWorkspace, "pause">,
  mark: () => void,
): Promise<void> {
  try {
    await hosted.pause();
  } finally {
    mark();
  }
}

const plural = (count: number, one: string) => `${count} ${one}${count === 1 ? "" : "s"}`;

// The one line Home shows under a hosted workspace's name.
export function syncLine(status: SyncStatus): string {
  if (status.rejected > 0) return `${plural(status.rejected, "change")} could not be saved`;
  switch (status.state) {
    case "signed-out":
    case "auth-expired":
      return "Sign in again to sync";
    case "offline":
      return status.pendingOperations > 0
        ? `Offline, ${plural(status.pendingOperations, "change")} waiting`
        : "Offline";
    case "error":
      return status.outdated ? "Update Lydie to sync" : "Could not sync";
    case "connecting":
    case "syncing":
      return "Syncing";
    case "synced":
      return "Synced";
  }
}

// The databases of accounts on this phone.
export type AccountCopies = {
  // The accounts that have one, as their databases' names tell.
  list(): Promise<string[]>;
  exists(userId: string): Promise<boolean>;
  open(userId: string): Promise<Store>;
  remove(userId: string): Promise<void>;
};

export class UnsentChangesError extends Error {
  override readonly name = "UnsentChangesError";
  constructor() {
    super("Some changes have not reached Lydie Cloud");
  }
}

async function unsentIn(copies: AccountCopies, userId: string): Promise<boolean> {
  if (!(await copies.exists(userId))) return false;
  const store = await copies.open(userId);
  try {
    return await hasUnsyncedChanges(store, store.yjs);
  } finally {
    await store.close();
  }
}

// Removes what signed-out accounts left here, also after a sign-out that was cut short.
export async function forgetSignedOut(options: {
  session: Session;
  kv: KeyValueStorage;
  copies: AccountCopies;
}): Promise<void> {
  const state = options.session.state.get();
  await forgetSignedOutUsers({
    kv: options.kv,
    currentUserId: state.status === "signed-out" ? null : state.user.id,
    unsynced: (userId) => unsentIn(options.copies, userId),
    remove: (userId) => options.copies.remove(userId),
  });
}

// Nobody is signed in: a database of an account that is not on the list of signed-out ones came with
// a backup restored to this phone. One with changes the server lacks is left for a sign-in.
export async function removeOrphans(options: {
  session: Session;
  copies: AccountCopies;
}): Promise<void> {
  const { session, copies } = options;
  if (session.state.get().status !== "signed-out") return;
  for (const userId of await copies.list()) {
    if (!(await unsentIn(copies, userId))) await copies.remove(userId);
  }
}

// Signs out and removes the account's database and token from the phone. Refuses with
// UnsentChangesError, everything left as it was, when changes would be lost, unless `discard`.
export async function signOut(options: {
  session: Session;
  kv: KeyValueStorage;
  copies: AccountCopies;
  // The open hosted workspace, if one is.
  open: HostedWorkspace | null;
  // Closes it and shows the notes on this phone.
  leave(): Promise<void>;
  discard?: boolean;
}): Promise<void> {
  const { session, kv, copies, open } = options;
  const user = session.user();
  if (!user) return;
  if (!options.discard) {
    await open?.pause();
    const unsent = open
      ? await hasUnsyncedChanges(open.store, open.store.yjs)
      : await unsentIn(copies, user.id);
    if (unsent) throw new UnsentChangesError();
  }
  await options.leave();
  // `deleted`: the copy goes even with changes the server does not have, which was agreed to.
  await createSignedOutUsers(kv).add(user.id, { deleted: options.discard === true });
  await session.signOut();
  await forgetSignedOut({ session, kv, copies });
}
