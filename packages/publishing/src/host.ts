import type { AnyConnector, AssetRef, ConnectorContext, Credentials } from "@lydie/connectors-sdk";
import type { ActorRef } from "@lydie/contract";
import type { Blob, Clock, Ids } from "@lydie/runtime";

import type {
  Connection,
  ItemPatch,
  ItemState,
  NewItem,
  Publication,
  PublicationItem,
  Run,
  RunStatus,
  RunStep,
  ScopeDoc,
} from "./rows";

// The host port is domain-level on purpose: the engine never sees SQL, files or secrets. The
// hosted core implements it over Postgres and collab, a folder workspace over its own storage.
//
// Members marked optional are capabilities a host may lack; the engine falls back to slower
// generic code (`items.updateMany`) or skips the work with a step (`assets.linkUrl`).

// Who a run's document changes are made as: the requester's access, written as the publication
// (`actorRef` is `system:publication.<id>`). `name` may be empty.
export type RunActor = { userId: string; name: string; email: string; actorRef: ActorRef };

// The outcome of `documents.mergeBody`. On "conflict" and "unknown_base" nothing was written.
export type BodyMerge =
  | { status: "unchanged"; markdown: string }
  | { status: "applied"; markdown: string; merged: boolean }
  | { status: "conflict" }
  | { status: "unknown_base" };

export type RunFinish = {
  run: Run;
  publication: Publication;
  status: RunStatus;
  summary: Record<string, number> | null;
  error: Record<string, unknown> | null;
  steps: readonly RunStep[];
  at: string;
  // When the run read the documents: edits made after it are the next run's. Null when it
  // stopped before reading them.
  readAt: string | null;
};

export type RunRetry = {
  run: Run;
  publication: Publication;
  retryAt: string;
  steps: readonly RunStep[];
  error: Record<string, unknown>;
};

export type ConnectionContextInput = {
  connector: AnyConnector;
  connection: Connection;
  credentials: Credentials;
  author: { name: string; email: string };
  signal?: AbortSignal;
  log(step: string, detail?: Record<string, unknown>): void;
  onRequest(entry: { method: string; url: string; status: number; ms: number }): void;
};

export type NewDocument = {
  workspaceId: string;
  parentId: string;
  title: string;
  properties: Record<string, unknown>;
  markdown?: string;
};

export type PublishingHost = {
  // Run statuses move only as `runTransitions` allows. `saveSteps`, `finish` and `retry` apply
  // only while the run is running under the claim that handed out `run` (its `attempt`, the
  // lease); otherwise they change nothing and return false: the run was claimed again, cancelled
  // or finished by someone else.
  runs: {
    // Atomic: a queued run whose runAt has come, or a running run (its worker stopped), becomes
    // running with attempt + 1, error cleared, startedAt kept if set. A run whose publication or
    // workspace is gone becomes cancelled, and null is returned; a missing, finished or not yet
    // due run also returns null. Runs of one publication never execute at the same time: that is
    // the host's scheduler's job, not claim's.
    claim(runId: string): Promise<{ run: Run; publication: Publication } | null>;
    saveSteps(run: Run, steps: readonly RunStep[]): Promise<boolean>;
    // Atomic: the run's end (status, summary, error, steps, finishedAt = at), the publication's
    // lastRunAt (readAt, or at without it) and its activity record, which a run gets once (a
    // retry does not finish).
    finish(input: RunFinish): Promise<boolean>;
    // Atomic: the run back to queued at `retryAt` with these steps and error, and the request to
    // execute it then.
    retry(input: RunRetry): Promise<boolean>;
  };

  connector(id: string): AnyConnector | null;

  connections: {
    // Live connections only.
    get(id: string): Promise<Connection | null>;
    // The only way to the secrets. Refreshes an OAuth token about to expire first, and keeps the
    // new one.
    credentials(connection: Connection, connector: AnyConnector): Promise<Credentials>;
    // Only while the connection still has the credentials this run used: a status found with
    // older credentials says nothing about the ones it has now.
    setStatus(
      connection: Connection,
      status: { status: "active" } | { status: "error"; lastError: string },
    ): Promise<void>;
    // The context a connector runs with: the guarded fetch with the connection's throttle,
    // allowLocal/assertUrl and the host's URLs.
    context(input: ConnectionContextInput): ConnectorContext;
  };

  // The run's requester as a document writer; null when they are gone (imports and pulled
  // properties are skipped, commits fall back to a default author).
  actor(run: Run, publication: Publication): Promise<RunActor | null>;

  documents: {
    // The publication's root and, with includeSubpages, its live descendants to depth 50, those
    // `userId` can read, by depth and then (sortKey, id). Readability is checked per document, so
    // a readable one under an unreadable one is included. Not filtered by publication.filter.
    scope(publication: Publication, userId: string): Promise<ScopeDoc[]>;
    // Which of these are in the trash or purged, whoever asks.
    trashed(ids: readonly string[]): Promise<ReadonlySet<string>>;
    // Current bodies, not taken as merge bases. Missing ids are left out.
    bodies(ids: readonly string[]): Promise<Map<string, string>>;
    // Titles of the live children of a document.
    childTitles(parentId: string): Promise<string[]>;
    // Every live document of the workspace, for link targets, ordered by (createdAt, id): the
    // first title wins.
    linkTargets(workspaceId: string): Promise<Array<{ id: string; title: string }>>;
    // Titles of those of these live documents that are in this workspace and that `userId` may read: an
    // id from another workspace of theirs gets none. Without it, what a page names by id is published
    // without a title.
    titles?(
      workspaceId: string,
      ids: readonly string[],
      userId: string,
    ): Promise<Map<string, string>>;
    create(input: NewDocument, as: RunActor): Promise<{ id: string }>;
    setProperties(
      id: string,
      set: Record<string, unknown>,
      unset: readonly string[],
      as: RunActor,
    ): Promise<void>;
    rename(id: string, title: string, as: RunActor): Promise<void>;
    // The only way to write a body. Writes `markdown` merged with the edits made since `base`
    // (null: replace), never over a concurrent edit, and unless it returns "conflict" or
    // "unknown_base" stamps the document as updated by `actorRef`. Takes the publication's
    // actor ref, not a RunActor: a pull writes the body even when the requester is gone.
    mergeBody(
      id: string,
      write: { markdown: string; base: string | null },
      actorRef: ActorRef,
    ): Promise<BodyMerge>;
  };

  items: {
    list(publicationId: string): Promise<PublicationItem[]>;
    // The item of (publication, document), created as a draft when there is none. Concurrent
    // calls return the same row.
    ensure(publication: Publication, documentId: string): Promise<PublicationItem>;
    insert(item: NewItem): Promise<void>;
    // Durable when it resolves (the publish markers rely on it). Stamps updatedAt. A compare and
    // set: only while the item's state is one of `from` (any, without it), and a patch with a
    // state only where `canMoveItem` allows it. Returns whether it wrote.
    update(id: string, patch: ItemPatch, from?: readonly ItemState[]): Promise<boolean>;
    // Several updates, durable together when it resolves, each as update() would. Without it:
    // update() one by one.
    updateMany?(
      updates: ReadonlyArray<{ id: string; patch: ItemPatch; from?: readonly ItemState[] }>,
    ): Promise<boolean[]>;
    // Items still in an `openItemStates` state become failed with this error.
    failOpen(publicationId: string, error: Record<string, unknown>): Promise<void>;
  };

  links: {
    // Document id → URL of the items of other live publications to the same connection that are
    // published, updated_pending or diverged and have a URL.
    publishedUrls(connectionId: string, exceptPublicationId: string): Promise<Map<string, string>>;
  };

  assets: {
    // Ready, live attachments of the workspace; documentId null is a workspace file.
    attachments(workspaceId: string): Promise<Array<AssetRef & { documentId: string | null }>>;
    // Keyed by lowercase hex SHA-256, like the runtime's Blob port.
    blob: Pick<Blob, "get">;
    // What an earlier upload of these bytes to the connection returned, if any.
    uploaded(
      connectionId: string,
      sha256: string,
    ): Promise<{ id: string | null; url: string } | null>;
    // Keeps the first upload: recording one already recorded changes nothing.
    recordUpload(
      connectionId: string,
      sha256: string,
      uploaded: { id: string; url: string },
    ): Promise<void>;
    // A URL the destination can fetch the bytes from (connectors with assets "link"). Without
    // it, or when it returns null, the asset is skipped with a step.
    linkUrl?(asset: AssetRef): string | null;
  };

  policy: { maxAttempts: number; retryBaseMs: number };
  clock?: Clock;
  ids?: Ids;
  // Backoff jitter, in [0, 1).
  random?: () => number;
  log?: { warn(message: string, fields: Record<string, unknown>): void };
};
