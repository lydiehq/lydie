import type { AnyConnector, AssetRef, ConnectorContext, Credentials } from "@lydie/connectors-sdk";
import type { ActorRef } from "@lydie/contract";
import type { Blob, Clock, Ids } from "@lydie/runtime";

import type {
  Connection,
  ItemPatch,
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
  runs: {
    // Atomic: a queued or running run becomes running with attempt + 1, error cleared, startedAt
    // kept if set. A run whose publication is gone becomes cancelled, and null is returned; a
    // missing or finished run also returns null. Runs of one publication never execute at the
    // same time: that is the host's scheduler's job, not claim's.
    claim(runId: string): Promise<{ run: Run; publication: Publication } | null>;
    saveSteps(runId: string, steps: readonly RunStep[]): Promise<void>;
    // Atomic: the run's end (status, summary, error, steps, finishedAt = at), the publication's
    // lastRunAt and its activity record, which a run gets once (a retry does not finish).
    finish(input: RunFinish): Promise<void>;
    // Atomic: the run back to queued at `retryAt` with these steps and error, and the request to
    // execute it then.
    retry(input: RunRetry): Promise<void>;
  };

  connector(id: string): AnyConnector | null;

  connections: {
    // Live connections only.
    get(id: string): Promise<Connection | null>;
    // The only way to the secrets. Refreshes an OAuth token about to expire first, and keeps the
    // new one.
    credentials(connection: Connection, connector: AnyConnector): Promise<Credentials>;
    setStatus(
      id: string,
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
    // Current bodies, not taken as merge bases. Missing ids are left out.
    bodies(ids: readonly string[]): Promise<Map<string, string>>;
    // Titles of the live children of a document.
    childTitles(parentId: string): Promise<string[]>;
    // Every live document of the workspace, for link targets, ordered by (createdAt, id): the
    // first title wins.
    linkTargets(workspaceId: string): Promise<Array<{ id: string; title: string }>>;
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
    // Durable when it resolves (the publish markers rely on it). Stamps updatedAt.
    update(id: string, patch: ItemPatch): Promise<void>;
    // Several updates, durable together when it resolves. Without it: update() one by one.
    updateMany?(updates: ReadonlyArray<{ id: string; patch: ItemPatch }>): Promise<void>;
    // Items still draft, scheduled or publishing become failed with this error.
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
