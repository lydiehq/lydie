import type { UploadResult } from "@lydie/contract";

import { backoffDelay, sleep } from "./backoff.ts";
import type { BackoffOptions } from "./backoff.ts";
import { ApiError, isApiError } from "./http.ts";
import type { ApiClient } from "./http.ts";
import type { AppliedOperation, ErrorBody } from "./types.ts";

// The server's limit per request.
export const MAX_BATCH = 500;
// Request size a batch stays under (JSON of its entries), so a queue of large bodies is not one
// huge POST that a proxy refuses or a slow connection never finishes. A larger entry goes alone.
export const MAX_BATCH_BYTES = 4 * 1024 * 1024;

export type { UploadResult };

// An operation the server refused. It is gone from the upload queue; the optimistic rows it wrote
// are replaced by the server's state on the next sync. The UI shows these to the user.
export type RejectedChange = {
  operationId: string;
  operation: string;
  input: unknown;
  workspaceId: string | null;
  createdAt: string;
  reason: ErrorBody;
  rejectedAt: string;
  // Of the page it was about, before the change. Null: that page no longer exists. Absent: not
  // known, or not about one page.
  pageTitle?: string | null | undefined;
};

export type UploadWarning = {
  operationId: string;
  operation: string;
  warnings: string[];
  at: string;
};

// The part of the store's operation log the uploader needs (`store.oplog` satisfies it).
export type OplogPort = {
  list(options?: { limit?: number }): Promise<AppliedOperation[]>;
  remove(ids: readonly string[]): Promise<void>;
  // Whether the queue is empty, without reading an entry. Without it, `list({ limit: 1 })`.
  isEmpty?(): Promise<boolean>;
};

export type UploaderOptions = {
  api: ApiClient;
  oplog: OplogPort;
  // ≤ 500.
  batchSize?: number;
  // Request size per batch (JSON characters of the entries). Default MAX_BATCH_BYTES.
  batchBytes?: number;
  // Waited for before they leave the queue. After a crash in between they come once more.
  onRejected?: (changes: readonly RejectedChange[]) => unknown;
  onWarnings?: (warnings: readonly UploadWarning[]) => void;
  // Called with how many entries left the queue after each batch.
  onProgress?: (progress: { uploaded: number; rejected: number }) => void;
  // Every batch's raw results (duplicates included).
  onResults?: (results: readonly UploadResult[]) => void;
  // Retries of one batch within one drain on network errors and 5xx. Default 4 (5 tries).
  retries?: number;
  backoff?: BackoffOptions;
};

export type DrainResult = { uploaded: number; rejected: number; batches: number };

export type Uploader = {
  // Sends one batch as is and returns the server's results. Throws ApiError.
  send(entries: readonly AppliedOperation[], signal?: AbortSignal): Promise<UploadResult[]>;
  // Uploads the operation log until it is empty, oldest first. Throws ApiError when the server
  // stays unreachable (after retries) or the session expired (401, no retry).
  drain(signal?: AbortSignal): Promise<DrainResult>;
};

export function createUploader(options: UploaderOptions): Uploader {
  const batchSize = Math.min(options.batchSize ?? MAX_BATCH, MAX_BATCH);
  const batchBytes = options.batchBytes ?? MAX_BATCH_BYTES;
  const retries = options.retries ?? 4;

  async function send(entries: readonly AppliedOperation[], signal?: AbortSignal) {
    const { results } = await options.api.post<{ results: UploadResult[] }>(
      "/v1/sync/upload",
      { operations: entries },
      signal ? { signal } : {},
    );
    if (!Array.isArray(results)) {
      throw new ApiError("server", "Upload response has no results");
    }
    return results;
  }

  async function sendWithRetry(entries: readonly AppliedOperation[], signal?: AbortSignal) {
    for (let attempt = 0; ; attempt++) {
      try {
        return await send(entries, signal);
      } catch (error) {
        const isFinal = !isApiError(error) || !error.retryable || attempt >= retries;
        if (isFinal || failedChange(error, entries)) throw error;
        await sleep(backoffDelay(attempt, options.backoff), signal);
      }
    }
  }

  // How often in a row the server failed on a change, by operation id.
  const failures = new Map<string, number>();

  // Takes what the server answered for out of the queue. A crash before that sends it once more, and
  // the server answers `duplicate` with the first outcome (dedupe by operation id).
  async function take(
    entries: readonly AppliedOperation[],
    results: readonly UploadResult[],
    total: DrainResult,
  ) {
    options.onResults?.(results);
    const outcome = settle(entries, results);
    if (outcome.rejected.length > 0) await options.onRejected?.(outcome.rejected);
    await options.oplog.remove(outcome.done);
    for (const id of outcome.done) failures.delete(id);
    const uploaded = outcome.done.length - outcome.rejected.length;
    total.uploaded += uploaded;
    total.rejected += outcome.rejected.length;
    if (outcome.warnings.length > 0) options.onWarnings?.(outcome.warnings);
    options.onProgress?.({ uploaded, rejected: outcome.rejected.length });
    if (outcome.done.length < entries.length) {
      // The server answered for fewer entries than sent. Never spin on the remainder.
      throw new ApiError(
        "server",
        `Lydie Cloud handled ${outcome.done.length} of ${entries.length} changes. The rest are still waiting.`,
      );
    }
    return uploaded;
  }

  // Sends entries oldest first. One the server fails on every time is passed over, and leaves the queue,
  // as refused, once a later one got through. Until then it may be the server that is broken, and
  // several in a row say that it is: then all of them stay.
  async function sendAll(
    batches: readonly (readonly AppliedOperation[])[],
    total: DrainResult,
    signal?: AbortSignal,
  ) {
    let passedOver: AppliedOperation[] = [];
    let failure: unknown;
    const setAside = async () => {
      const entries = passedOver;
      passedOver = [];
      if (entries.length > 0) await take(entries, entries.map(refusal(CHANGE_FAILED)), total);
    };
    for (const batch of batches) {
      let rest = batch;
      let size = rest.length;
      while (rest.length > 0) {
        signal?.throwIfAborted();
        const part = rest.slice(0, size);
        try {
          const results = await sendWithRetry(part, signal);
          const uploaded = await take(part, results, total);
          rest = rest.slice(part.length);
          if (uploaded > 0) await setAside();
          total.batches++;
        } catch (error) {
          if (isApiError(error) && error.status === 413) {
            // In smaller parts all but the change that is too large by itself get through.
            size = Math.ceil(part.length / 2);
            if (part.length > 1) continue;
            await take(part, part.map(refusal(TOO_LARGE)), total);
            rest = rest.slice(1);
            continue;
          }
          const failed = failedChange(error, part);
          if (!failed) throw error;
          failure = error;
          const before = part.slice(0, failed.results.length);
          if ((await take(before, failed.results, total)) > 0) await setAside();
          rest = rest.slice(before.length);
          const count = (failures.get(failed.entry.id) ?? 0) + 1;
          failures.set(failed.entry.id, count);
          const isSuspect = passedOver.length >= BROKEN_AFTER;
          if (!isSuspect && count <= retries) {
            await sleep(backoffDelay(count - 1, options.backoff), signal);
            continue;
          }
          // It may pass (a lock, a timeout): the next runs try as well before it is passed over.
          if (failed.retry && count <= retries * 3) throw error;
          passedOver.push(failed.entry);
          rest = rest.slice(1);
          if (passedOver.length >= LOOK_AHEAD) throw error;
        }
      }
    }
    if (passedOver.length >= BROKEN_AFTER) throw failure;
    await setAside();
  }

  return {
    send,
    async drain(signal) {
      const total: DrainResult = { uploaded: 0, rejected: 0, batches: 0 };
      for (;;) {
        signal?.throwIfAborted();
        const listed = await options.oplog.list({ limit: batchSize });
        if (listed.length === 0) return total;
        // Nothing but this drain removes entries (it holds the upload mutex), so the listed ones
        // go out oldest first in batches that stay under the size cap.
        await sendAll(bySize(listed, batchBytes), total, signal);
      }
    },
  };
}

// So many changes in a row that the server fails on, with none applied in between, are its fault.
const BROKEN_AFTER = 3;
// How many are passed over at most to find one that the server takes.
const LOOK_AHEAD = 10;

// The change a server that is up says it failed on, and its answers for those before it. A server from
// before that says the same of every failure, so nothing may be passed over on its word.
function failedChange(error: unknown, entries: readonly AppliedOperation[]) {
  if (!isApiError(error) || error.code !== "change_failed") return null;
  const { operationId, results, retry } = (error.body?.details ?? {}) as {
    operationId?: unknown;
    results?: unknown;
    retry?: unknown;
  };
  if (!Array.isArray(results)) return null;
  const entry = entries[results.length];
  if (!entry || entry.id !== operationId) return null;
  return { entry, results: results as UploadResult[], retry: retry === true };
}

const refusal =
  (error: ErrorBody) =>
  ({ id, operation }: AppliedOperation): UploadResult => ({
    id,
    operation,
    status: "rejected",
    error,
  });

// Consecutive runs of entries whose JSON stays under `maxBytes` together (at least one each).
export function bySize(
  entries: readonly AppliedOperation[],
  maxBytes: number,
): AppliedOperation[][] {
  const out: AppliedOperation[][] = [];
  let current: AppliedOperation[] = [];
  let size = 0;
  for (const entry of entries) {
    const bytes = JSON.stringify(entry).length + 1;
    if (current.length > 0 && size + bytes > maxBytes) {
      out.push(current);
      current = [];
      size = 0;
    }
    current.push(entry);
    size += bytes;
  }
  if (current.length > 0) out.push(current);
  return out;
}

const TOO_LARGE: ErrorBody = {
  code: "payload_too_large",
  message: "This change is larger than Lydie Cloud takes at once.",
};

const CHANGE_FAILED: ErrorBody = {
  code: "change_failed",
  message: "Lydie Cloud did not accept this change.",
};

const CONFLICT: ErrorBody = {
  code: "conflict",
  message: "Someone else changed the same text of this page. Their text was kept.",
};

// Pairs results with entries (by position, checked against the id) and sorts them into done,
// rejected and warnings.
export function settle(entries: readonly AppliedOperation[], results: readonly UploadResult[]) {
  const byId = new Map<string, UploadResult>();
  for (const result of results) if (result.id) byId.set(result.id, result);
  const now = new Date().toISOString();
  const done: string[] = [];
  const rejected: RejectedChange[] = [];
  const warnings: UploadWarning[] = [];
  entries.forEach((entry, index) => {
    const positional = results[index];
    const result =
      byId.get(entry.id) ?? (positional && positional.id === null ? positional : undefined);
    if (!result) return;
    done.push(entry.id);
    if (result.status === "rejected" || result.conflicts?.length) {
      rejected.push({
        operationId: entry.id,
        operation: entry.operation,
        input: entry.input,
        workspaceId: entry.workspaceId,
        createdAt: entry.createdAt,
        reason:
          result.error ??
          (result.conflicts?.length
            ? CONFLICT
            : { code: "rejected", message: "The server rejected this change" }),
        rejectedAt: now,
      });
    } else if (result.warnings && result.warnings.length > 0) {
      warnings.push({
        operationId: entry.id,
        operation: entry.operation,
        warnings: result.warnings,
        at: now,
      });
    }
  });
  return { done, rejected, warnings };
}
