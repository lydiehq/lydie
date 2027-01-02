import { isStorageFull } from "@lydie/contract";
import { syncStateOf } from "@lydie/store";
import type { Store, StoreStatus } from "@lydie/store";
import type { SyncStatus as SyncStatusOfPowerSync } from "@powersync/common";

import { createAttachmentSync } from "./attachments.ts";
import type { AttachmentProgress, AttachmentSync, PutTransport } from "./attachments.ts";
import { AbortedError, backoffDelay, createMutex } from "./backoff.ts";
import type { BackoffOptions } from "./backoff.ts";
import { createConnector } from "./connector.ts";
import type { LydieConnector } from "./connector.ts";
import { createDownloadWatch } from "./download.ts";
import type { DownloadState } from "./download.ts";
import { isApiError, messageOf } from "./http.ts";
import type { ApiClient } from "./http.ts";
import type { SessionState } from "./session.ts";
import { createObservable, jsonEqual } from "./types.ts";
import type { BlobPort, Observable } from "./types.ts";
import { createUploader } from "./upload.ts";
import type { RejectedChange, UploadWarning } from "./upload.ts";

// ---- Status

export type SyncPhase =
  | "signed-out"
  // The session's token was refused. Local edits keep queueing; sign in again to send them.
  | "auth-expired"
  | "offline"
  | "connecting"
  | "syncing"
  | "synced"
  | "error";

// Why the state is "error", or "auth-expired" with a session that is good; null in every other.
export type SyncReason =
  // The core refuses this build as too old.
  | "outdated"
  // PowerSync did not start: most often another tab of this browser is in the way.
  | "stalled"
  // This device has no room left for what comes down.
  | "storage-full"
  // The service refuses also a token made just now.
  | "token-refused"
  // Changes or files could not be sent, though the server was reached.
  | "upload"
  // The download failed again and again, though the server can be reached.
  | "download"
  // The changes were sent, and the server was not told what this device waits for.
  | "checkpoint";

export type SyncStatus = {
  state: SyncPhase;
  reason: SyncReason | null;
  // Operations applied on this device and not yet confirmed by the server.
  pendingOperations: number;
  // Attachments whose bytes have not reached the server.
  pendingUploads: number;
  // Bytes being sent right now.
  uploading: AttachmentProgress;
  // Documents flagged with a conflict (store `doc_conflicts`).
  conflicts: number;
  // Changes the server refused (see `rejected`).
  rejected: number;
  lastSyncedAt: string | null;
  error: string | null;
  // When the next upload attempt runs after a failure.
  retryAt: string | null;
  // Signed in, and this engine's first full download has not finished yet: a workspace with no
  // rows on this device may just not have arrived (a new workspace, a new device).
  awaitingFirstSync: boolean;
  // PowerSync's connect has not returned: its workers are stuck, often behind another tab of
  // this browser that stopped answering. Reloading the browser's tabs frees them.
  stalled: boolean;
  // The core refuses this build as too old. Changes stay queued here until the app is updated.
  outdated: boolean;
};

// `BackendStatus` from @lydie/plugin-api, which has no "signed-out"/"auth-expired" states yet:
// both map to "error" with `error` set to that phase.
export type BackendStatusShape = {
  sync: "local-only" | "offline" | "connecting" | "syncing" | "synced" | "error";
  pendingOperations: number;
  pendingUploads: number;
  conflicts: number;
  lastSyncedAt: string | null;
  error: string | null;
  awaitingFirstSync: boolean;
  rejected: Pick<
    RejectedChange,
    "operationId" | "operation" | "reason" | "rejectedAt" | "pageTitle"
  >[];
};

export function toBackendStatus(
  status: SyncStatus,
  rejected: readonly RejectedChange[],
): BackendStatusShape {
  const sync =
    status.state === "signed-out" || status.state === "auth-expired" ? "error" : status.state;
  return {
    sync,
    pendingOperations: status.pendingOperations,
    pendingUploads: status.pendingUploads,
    conflicts: status.conflicts,
    lastSyncedAt: status.lastSyncedAt,
    error: sync === "error" && status.state !== "error" ? status.state : status.error,
    awaitingFirstSync: status.awaitingFirstSync,
    // Without what was written, which can be a whole page.
    rejected: rejected.map(({ operationId, operation, reason, rejectedAt, pageTitle }) => ({
      operationId,
      operation,
      reason,
      rejectedAt,
      pageTitle,
    })),
  };
}

// The engine knows of rows and files only: this has a status say "syncing" for "synced" while a page's
// text is not with the server either. What waits for the rows alone reads the engine's own.
export function withPageText<T>(
  status: { get(): T; subscribe(listener: () => void): () => void },
  hasUnsentText: Observable<boolean>,
  toSyncing: (status: T) => T,
): Observable<T> {
  let last: { from: T; value: T } | null = null;
  const get = () => {
    const from = status.get();
    if (!hasUnsentText.get()) return from;
    if (last?.from !== from) last = { from, value: toSyncing(from) };
    return last!.value;
  };
  return {
    get,
    subscribe(listener) {
      const offs = [status, hasUnsentText].map((source) => source.subscribe(() => listener(get())));
      return () => offs.forEach((off) => off());
    },
  };
}

type EngineFacts = {
  session: SessionState["status"];
  store: StoreStatus;
  uploadError: { message: string; offline: boolean } | null;
  retryAt: string | null;
  uploading: AttachmentProgress;
  rejected: number;
  started: boolean;
  // PowerSync's connect has not returned within `connectTimeoutMs`. It does not wait for the
  // network, so this means its workers are stuck, e.g. behind another tab's.
  stalled?: boolean;
  // When the engine was created (ms). A `lastSyncedAt` from before it is an earlier session's.
  openedAt: number;
  outdated?: boolean;
  // Whether the core answered since PowerSync reported an error. PowerSync reports a device
  // with no connection the same way as a refusal, so the engine asks the core itself.
  reach?: Reach;
  download?: DownloadState;
  // Whether that error is of the download, and not of the write checkpoint after an upload.
  isDownloadError?: boolean;
};

type Reach = "reachable" | "unreachable";

export const OUTDATED_MESSAGE =
  "This version of Lydie is too old to sync. Update Lydie to send your changes; they are kept on this device until then.";

const REACH_TIMEOUT_MS = 10_000;
const LOG_THROTTLE_MS = 100;

export const STALLED_MESSAGE =
  "Sync is not starting. Another Lydie tab in this browser may have stopped responding.";

export function deriveStatus(facts: EngineFacts): SyncStatus {
  const { store } = facts;
  let state: SyncPhase;
  let error: string | null = null;
  let reason: SyncReason | null = null;
  let stalled = false;
  if (facts.session === "signed-out") state = "signed-out";
  else if (facts.session === "expired") state = "auth-expired";
  else if (!facts.started) state = "offline";
  else if (facts.outdated) {
    state = "error";
    reason = "outdated";
    error = OUTDATED_MESSAGE;
  } else if (facts.uploadError) {
    state = facts.uploadError.offline ? "offline" : "error";
    if (state === "error") reason = "upload";
    error = facts.uploadError.message;
  } else if (facts.download === "refused") {
    state = "auth-expired";
    reason = "token-refused";
    error = store.error;
  } else if (facts.download === "retrying" && facts.reach !== "unreachable") {
    state = "connecting";
  } else if (store.sync === "error") {
    if (facts.reach === "reachable") {
      state = "error";
      reason = isStorageFull(store.error)
        ? "storage-full"
        : facts.isDownloadError === false
          ? "checkpoint"
          : "download";
      error = store.error;
    } else if (facts.reach === "unreachable") {
      state = "offline";
      error = store.error;
    } else {
      state = "connecting";
    }
  } else if (store.sync === "local-only") {
    state = "offline";
  } else {
    state = store.sync;
    if (state === "synced" && (store.pendingOperations > 0 || store.pendingUploads > 0)) {
      state = "syncing";
    }
    // Workers another tab keeps alive may still sync for this one; otherwise say so, instead
    // of "offline" for good.
    if (facts.stalled && state !== "synced" && state !== "syncing") {
      state = "error";
      reason = "stalled";
      error = STALLED_MESSAGE;
      stalled = true;
    }
  }
  return {
    state,
    reason,
    pendingOperations: store.pendingOperations,
    pendingUploads: store.pendingUploads,
    uploading: facts.uploading,
    conflicts: store.conflicts,
    rejected: facts.rejected,
    lastSyncedAt: store.lastSyncedAt,
    error,
    retryAt: facts.retryAt,
    // Not the phase alone: "offline" is also the moment before connecting, and "synced" comes
    // from an earlier session's sync until the first checkpoint. PowerSync keeps its download
    // error until a sync succeeds, whether the server refused or could not be reached, and then
    // nothing is coming soon.
    awaitingFirstSync:
      facts.session === "signed-in" &&
      state !== "error" &&
      store.sync !== "error" &&
      !syncedSince(store.lastSyncedAt, facts.openedAt),
    stalled,
    outdated: facts.session === "signed-in" && facts.started && facts.outdated === true,
  };
}

// PowerSync's timestamps can be whole seconds, so the comparison is too.
function syncedSince(lastSyncedAt: string | null, since: number): boolean {
  return lastSyncedAt !== null && Date.parse(lastSyncedAt) >= Math.floor(since / 1000) * 1000;
}

// ---- Engine

export type HostedSyncOptions = {
  // A store opened in "synced" mode.
  store: Store;
  // Authenticated API client and the session state it belongs to (`createSession`).
  api: ApiClient;
  session: Observable<SessionState>;
  // Local attachment bytes (the runtime's blob port). Without it attachments are not uploaded.
  blob?: BlobPort;
  put?: PutTransport;
  backoff?: BackoffOptions;
  // Passed to PowerSync's connect; false: do not connect PowerSync (uploads only; tests, tools).
  // connectTimeoutMs: how long connect may take before the status says sync is stuck (30 s).
  powersync?:
    { retryDelayMs?: number; crudUploadThrottleMs?: number; connectTimeoutMs?: number } | false;
  // Keep at most this many rejected changes for the UI. Default 200.
  rejectedLimit?: number;
  // The session's `outdated` (the core refuses this build).
  outdated?: Observable<boolean>;
};

export type HostedSync = {
  readonly connector: LydieConnector;
  readonly attachments: AttachmentSync | null;
  readonly status: Observable<SyncStatus>;
  // Changes the server refused, newest last. Dismiss them once the user has seen them.
  readonly rejected: Observable<readonly RejectedChange[]>;
  readonly warnings: Observable<readonly UploadWarning[]>;
  dismissRejected(operationIds?: readonly string[]): void;
  // Connects PowerSync and starts uploading. Idempotent.
  start(): Promise<void>;
  // Disconnects; queued operations stay in the log for the next start.
  stop(): Promise<void>;
  // Uploads now (operations, then attachment bytes). Resolves when the queue is empty, rejects
  // with the error otherwise.
  flush(): Promise<void>;
};

export const REJECTED_KEY = "sync_rejected";
// A `RejectedChange` that is a file's bytes and no operation of the contract.
const UPLOAD_OPERATION = "attachment.upload";

const userIdOf = (session: SessionState) =>
  session.status === "signed-out" ? null : session.user.id;

function parseRejected(saved: string | null): RejectedChange[] {
  if (!saved) return [];
  try {
    const list: unknown = JSON.parse(saved);
    if (!Array.isArray(list)) return [];
    return list.filter(
      (r): r is RejectedChange =>
        typeof r === "object" &&
        r !== null &&
        typeof (r as RejectedChange).operationId === "string",
    );
  } catch {
    return [];
  }
}

export function createHostedSync(options: HostedSyncOptions): HostedSync {
  const { store, api } = options;
  const mutex = createMutex();
  const rejectedLimit = options.rejectedLimit ?? 200;
  const rejected = createObservable<readonly RejectedChange[]>([]);
  const warnings = createObservable<readonly UploadWarning[]>([]);
  // Whose changes this queue holds. Another account's session is no session to this engine.
  let owner = userIdOf(options.session.get());
  const sessionStatus = (session: SessionState): SessionState["status"] => {
    owner ??= userIdOf(session);
    return userIdOf(session) === owner ? session.status : "signed-out";
  };
  // PowerSync keeps the error of a write checkpoint it could not ask for until its next upload, also
  // once it asked again and synced: what synced after an error is over it. Uploads that fail are
  // `uploadError` here.
  let failed: { error: unknown; syncedAt: number | undefined } | null = null;
  // The one it had while there was no connection went with that. Connected again, it asks once more, and what
  // comes of that is a new error.
  let cutOff: unknown;
  const storeStatus = (): StoreStatus => {
    const next = store.status.get();
    const { connected, connecting, hasSynced, lastSyncedAt, dataFlowStatus } =
      store.db.currentStatus;
    const { uploadError, ...flow } = {
      downloadError: dataFlowStatus.downloadError,
      uploadError: dataFlowStatus.uploadError,
      downloading: dataFlowStatus.downloading,
      uploading: dataFlowStatus.uploading,
    };
    const syncedAt = lastSyncedAt?.getTime();
    if (!connected || flow.downloadError) cutOff = uploadError;
    if (!uploadError) failed = null;
    else if (failed?.error !== uploadError) failed = { error: uploadError, syncedAt };
    if (!failed || flow.downloadError) return next;
    if (syncedAt === failed.syncedAt)
      return uploadError === cutOff ? { ...next, sync: "connecting", error: null } : next;
    const now = { connected, connecting, hasSynced, dataFlowStatus: flow } as SyncStatusOfPowerSync;
    return { ...next, sync: syncStateOf(store.mode, now), error: null };
  };
  let facts: EngineFacts = {
    session: sessionStatus(options.session.get()),
    store: storeStatus(),
    uploadError: null,
    retryAt: null,
    uploading: {},
    rejected: 0,
    started: false,
    openedAt: Date.now(),
    outdated: options.outdated?.get() ?? false,
  };
  const status = createObservable<SyncStatus>(deriveStatus(facts), jsonEqual);
  const update = (patch: Partial<EngineFacts>) => {
    facts = { ...facts, ...patch };
    status.set(deriveStatus(facts));
  };

  // Rejected changes outlive a restart until the user has seen them (LYD-188). Writes are chained,
  // so the database always ends with the latest list.
  let saving = Promise.resolve();
  const setRejected = (next: readonly RejectedChange[]) => {
    rejected.set(next);
    update({ rejected: next.length });
    const saved = saving.then(() => store.meta.set(REJECTED_KEY, JSON.stringify(next)));
    saving = saved.catch(() => {});
    return saved;
  };
  const dismiss = (ids: readonly string[] | undefined) =>
    void setRejected(ids ? rejected.get().filter((r) => !ids.includes(r.operationId)) : []).catch(
      () => {},
    );
  // The saved list goes before anything rejected since this engine started.
  let isRestored = false;
  const restored = store.meta
    .get(REJECTED_KEY)
    .then((saved) => {
      isRestored = true;
      const current = rejected.get();
      const seen = new Set(current.map((r) => r.operationId));
      const earlier = parseRejected(saved).filter((r) => !seen.has(r.operationId));
      if (earlier.length > 0) return setRejected([...earlier, ...current].slice(-rejectedLimit));
    })
    .catch(() => {});

  const uploader = createUploader({
    api,
    oplog: store.oplog,
    async onRejected(refused) {
      const titles = await store.oplog.titles(refused.map((change) => change.operationId));
      const changes = refused.map((change) => {
        const title = titles.get(change.operationId) ?? null;
        const isOfPage = title !== null || change.operation.startsWith("doc.");
        return isOfPage ? { ...change, pageTitle: title } : change;
      });
      // Not saved: this fails, the changes stay in the queue, and the server says the same once more.
      const ids = new Set(changes.map((change) => change.operationId));
      const others = rejected.get().filter((change) => !ids.has(change.operationId));
      return setRejected([...others, ...changes].slice(-rejectedLimit));
    },
    onWarnings(list) {
      warnings.set([...warnings.get(), ...list].slice(-rejectedLimit));
    },
    ...(options.backoff ? { backoff: options.backoff } : {}),
  });

  const attachments = options.blob
    ? createAttachmentSync({
        api,
        store,
        blob: options.blob,
        ...(options.put ? { put: options.put } : {}),
        // Among the changes the server refused, under the file's id: that is where each app says so.
        onRefused({ id, workspaceId, documentId, filename, reason }) {
          const now = new Date().toISOString();
          const refused: RejectedChange = {
            operationId: id,
            operation: UPLOAD_OPERATION,
            input: { id, documentId, filename },
            workspaceId,
            createdAt: now,
            reason: { ...reason, message: `“${filename}” was not sent: ${reason.message}` },
            rejectedAt: now,
          };
          const others = rejected.get().filter((r) => r.operationId !== id);
          void setRejected([...others, refused].slice(-rejectedLimit)).catch(() => {});
        },
        onUploaded(id) {
          if (rejected.get().some((r) => r.operationId === id)) dismiss([id]);
        },
      })
    : null;
  // Lives as long as the engine (both are dropped together).
  attachments?.progress.subscribe((uploading) => update({ uploading }));

  function noteError(error: unknown) {
    if (error instanceof AbortedError) return;
    if (isApiError(error) && error.kind === "auth") {
      // The session observable flips to "expired" through the API client's onUnauthorized.
      update({ uploadError: null });
      return;
    }
    update({
      uploadError: {
        message: messageOf(error),
        offline: isApiError(error) && error.kind === "network",
      },
    });
  }

  let tokenEndsAt: number | null = null;
  const connector = createConnector({
    api,
    uploader,
    oplog: store.oplog,
    mutex,
    onToken: (endsAt) => (tokenEndsAt = Number.isNaN(endsAt) ? null : endsAt),
    onUploadError: noteError,
    onUploaded: () => update({ uploadError: null, retryAt: null }),
  });

  // One run per start(): what it subscribed, its abort signal and its retry timer. Work started by
  // a run applies its result only while that run is current.
  type Run = {
    abort: AbortController;
    offs: Array<() => void>;
    pumping: Promise<void> | null;
    again: boolean;
    attempt: number;
    retryTimer: ReturnType<typeof setTimeout> | null;
    lastPending: string;
    reach: { asking: boolean; attempt: number; timer: ReturnType<typeof setTimeout> | null };
  };
  type Lifecycle =
    | { kind: "idle" }
    | { kind: "running"; run: Run }
    | { kind: "stopping"; done: Promise<void> }
    | { kind: "stopped" };
  let lifecycle: Lifecycle = { kind: "idle" };
  const isCurrent = (run: Run) => lifecycle.kind === "running" && lifecycle.run === run;

  const download = createDownloadWatch({
    tokenEndsAt: () => tokenEndsAt,
    renew() {
      if (lifecycle.kind !== "running" || facts.session !== "signed-in") return;
      const { run } = lifecycle;
      void connect(run).catch((error: unknown) => {
        if (isCurrent(run)) noteError(error);
      });
    },
    onChange() {
      if (!isHearing) update({ download: download.state });
    },
  });
  let isHearing = false;

  async function pumpOnce(signal: AbortSignal) {
    await connector.drain(signal);
    if (attachments) {
      const result = await mutex.run(() => attachments.run(signal));
      // Bytes waiting for their document: try again after the next drain.
      if (result.waiting > 0 && store.status.get().pendingOperations === 0) {
        throw new Error(`${result.waiting} attachment(s) are waiting for the server`);
      }
    }
  }

  function pump(run: Run) {
    if (!isCurrent(run) || facts.session !== "signed-in") return;
    if (run.pumping) {
      run.again = true;
      return;
    }
    if (run.retryTimer) {
      clearTimeout(run.retryTimer);
      run.retryTimer = null;
    }
    run.pumping = (async () => {
      do {
        run.again = false;
        try {
          await pumpOnce(run.abort.signal);
          if (!isCurrent(run)) return;
          run.attempt = 0;
          update({ uploadError: null, retryAt: null });
        } catch (error) {
          if (!isCurrent(run) || run.abort.signal.aborted) return;
          noteError(error);
          if (error instanceof AbortedError) return;
          if (isApiError(error) && error.kind === "auth") return;
          const delay = backoffDelay(run.attempt++, options.backoff);
          update({ retryAt: new Date(Date.now() + delay).toISOString() });
          run.retryTimer = setTimeout(() => {
            run.retryTimer = null;
            pump(run);
          }, delay);
          return;
        }
      } while (run.again && isCurrent(run));
    })().finally(() => {
      run.pumping = null;
      // It came after the last look, and nothing else would send it.
      if (run.again && !run.retryTimer) pump(run);
    });
  }

  // The status only says how many are waiting: one sent and one made between two counts look like
  // nothing new. PowerSync wakes only for changes that wrote a synced row.
  const hasNewFile = async () =>
    attachments !== null && (await store.uploads.list({ state: "local" })).length > 0;
  async function pumpNew(run: Run) {
    if (run.retryTimer || !isCurrent(run)) return;
    // Files that failed wait for their retry.
    const isNew = !(await store.oplog.isEmpty()) || (await hasNewFile());
    if (isNew) pump(run);
  }

  // Asks the core whether it can be reached, for as long as PowerSync reports an error: that
  // error alone does not say whether sync is failing or this device is offline.
  function checkReach(run: Run) {
    if (!isCurrent(run)) return;
    const { reach } = run;
    if (facts.store.sync !== "error" || facts.session !== "signed-in") {
      if (reach.timer) clearTimeout(reach.timer);
      reach.timer = null;
      reach.attempt = 0;
      if (facts.reach !== undefined) update({ reach: undefined });
      return;
    }
    if (reach.asking || reach.timer) return;
    reach.asking = true;
    void api
      .get("/health", { auth: false, signal: run.abort.signal, timeoutMs: REACH_TIMEOUT_MS })
      .then(
        (): Reach => "reachable",
        (error: unknown): Reach =>
          isApiError(error) && error.kind === "network" ? "unreachable" : "reachable",
      )
      .then((answer) => {
        reach.asking = false;
        if (!isCurrent(run) || run.abort.signal.aborted) return;
        if (facts.store.sync !== "error" || facts.session !== "signed-in") return checkReach(run);
        // One question that got no answer may have been cut off with the rest, as the app was suspended.
        if (answer === "reachable" || reach.attempt > 0) update({ reach: answer });
        reach.timer = setTimeout(
          () => {
            reach.timer = null;
            checkReach(run);
          },
          backoffDelay(reach.attempt++, options.backoff),
        );
      });
  }

  // In one update: a stream that ended to be taken up again would be "offline" between two.
  function hear(run: Run) {
    if (!isCurrent(run)) return;
    isHearing = true;
    if (facts.session === "signed-in") download.see(store.db.currentStatus);
    isHearing = false;
    update({
      store: storeStatus(),
      download: download.state,
      isDownloadError: Boolean(store.db.currentStatus.dataFlowStatus.downloadError),
    });
    checkReach(run);
  }

  // Which connect call is current: a stuck one that returns after a later one must not clear
  // that one's watchdog.
  let connecting = 0;

  async function connect(run: Run) {
    if (options.powersync === false || !isCurrent(run)) return;
    const call = ++connecting;
    const watchdog = setTimeout(() => {
      if (call === connecting && isCurrent(run)) update({ stalled: true });
    }, options.powersync?.connectTimeoutMs ?? 30_000);
    try {
      await store.db.connect(connector, {
        ...(options.powersync?.retryDelayMs !== undefined
          ? { retryDelayMs: options.powersync.retryDelayMs }
          : {}),
        ...(options.powersync?.crudUploadThrottleMs !== undefined
          ? { crudUploadThrottleMs: options.powersync.crudUploadThrottleMs }
          : {}),
      });
      // Stopped while connecting: the stop's disconnect may have run before this connect did.
      if (!isCurrent(run) && lifecycle.kind !== "running") {
        await store.db.disconnect().catch(() => {});
      }
    } finally {
      clearTimeout(watchdog);
      if (call === connecting && facts.stalled) update({ stalled: false });
    }
  }

  async function startRun() {
    const run: Run = {
      abort: new AbortController(),
      offs: [],
      pumping: null,
      again: false,
      attempt: 0,
      retryTimer: null,
      lastPending: "",
      reach: { asking: false, attempt: 0, timer: null },
    };
    lifecycle = { kind: "running", run };
    // An error from before a stop is not this run's.
    update({
      started: true,
      session: sessionStatus(options.session.get()),
      uploadError: null,
      reach: undefined,
    });
    run.offs.push(
      store.status.subscribe((next) => {
        if (!isCurrent(run)) return;
        hear(run);
        // Both, not their sum: one file more and one operation less is news.
        const pending = `${next.pendingOperations} ${next.pendingUploads}`;
        const isWaiting = next.pendingOperations + next.pendingUploads > 0;
        if (isWaiting && pending !== run.lastPending) pump(run);
        run.lastPending = pending;
      }),
      store.db.onChange(
        // Closing: what is in the log goes with the next start.
        { onChange: () => pumpNew(run).catch(() => {}) },
        { tables: ["operation_log", "attachment_uploads"], throttleMs: LOG_THROTTLE_MS },
      ),
      store.db.registerListener({
        statusChanged: () => hear(run),
      }),
      options.session.subscribe((session) => {
        if (!isCurrent(run)) return;
        const was = facts.session;
        const is = sessionStatus(session);
        update({ session: is });
        checkReach(run);
        if (is === "signed-in" && was !== "signed-in") {
          download.reset();
          // Signed in again: PowerSync needs fresh credentials, and the queue can move.
          void connect(run).catch((error: unknown) => {
            if (isCurrent(run)) noteError(error);
          });
          pump(run);
        } else if (is !== "signed-in" && was === "signed-in") {
          download.reset();
          if (options.powersync !== false) void store.db.disconnect();
        }
      }),
    );
    if (options.outdated) {
      run.offs.push(
        options.outdated.subscribe((outdated) => {
          if (!isCurrent(run)) return;
          update({ outdated });
          if (!outdated) pump(run);
        }),
      );
    }
    checkReach(run);
    if (facts.session === "signed-in") {
      // Uploads go to the API, not through PowerSync: they need not wait for it to connect.
      pump(run);
      await connect(run);
    }
  }

  async function stopRun(run: Run) {
    run.abort.abort();
    if (run.retryTimer) clearTimeout(run.retryTimer);
    run.retryTimer = null;
    if (run.reach.timer) clearTimeout(run.reach.timer);
    run.reach.timer = null;
    for (const off of run.offs.splice(0)) off();
    await run.pumping?.catch(() => {});
    connecting++;
    download.reset();
    if (options.powersync !== false) await store.db.disconnect();
    update({ started: false, retryAt: null, stalled: false, reach: undefined });
  }

  const engine: HostedSync = {
    connector,
    attachments,
    status,
    rejected,
    warnings,
    dismissRejected(ids) {
      dismiss(ids);
      // A dismissal while the saved list loads applies to that list too.
      if (!isRestored) void restored.then(() => dismiss(ids));
    },
    async start() {
      while (lifecycle.kind === "stopping") await lifecycle.done;
      if (lifecycle.kind === "running") return;
      await startRun();
    },
    async stop() {
      if (lifecycle.kind === "stopping") return lifecycle.done;
      if (lifecycle.kind !== "running") return;
      const { run } = lifecycle;
      let finish!: () => void;
      lifecycle = { kind: "stopping", done: new Promise<void>((resolve) => (finish = resolve)) };
      try {
        await stopRun(run);
      } finally {
        lifecycle = { kind: "stopped" };
        finish();
      }
    },
    async flush() {
      // A stopped engine's queue may belong to another account than the session's now.
      if (lifecycle.kind === "stopping" || lifecycle.kind === "stopped") {
        throw new Error("Sync is stopped");
      }
      if (sessionStatus(options.session.get()) !== "signed-in") throw new Error("Not signed in");
      const signal = lifecycle.kind === "running" ? lifecycle.run.abort.signal : undefined;
      if (lifecycle.kind === "running") {
        const { run } = lifecycle;
        if (run.reach.timer) clearTimeout(run.reach.timer);
        run.reach.timer = null;
        checkReach(run);
        download.look();
      }
      await connector.drain(signal);
      if (attachments) await mutex.run(() => attachments.run(signal));
      update({ uploadError: null, retryAt: null });
    },
  };
  return engine;
}
