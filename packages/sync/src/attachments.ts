import type { Store } from "@lydie/store";

import { isApiError } from "./http.ts";
import type { ApiClient } from "./http.ts";
import { sideBySide } from "./side-by-side.ts";
import { createObservable, jsonEqual } from "./types.ts";
import type { BlobPort, ErrorBody, FetchLike, Observable } from "./types.ts";

export type UploadTarget = { method: "PUT"; url: string; headers: Record<string, string> };

// Sends bytes to a signed URL, reporting progress; rejects with a `StorageError` when it was answered with
// anything but success. The default uses fetch, which says nothing until all is sent (`xhrPut`, browser.ts).
export type PutTransport = (
  target: UploadTarget,
  data: Uint8Array,
  onProgress: (loaded: number, total: number) => void,
  signal?: AbortSignal,
) => Promise<void>;

export type AttachmentProgress = Readonly<Record<string, { loaded: number; total: number }>>;

// A file that will not be sent, and why, in words for the person.
export type RefusedUpload = {
  id: string;
  workspaceId: string;
  documentId: string | null;
  filename: string;
  reason: ErrorBody;
};

type AttachmentRow = {
  id: string;
  filename: string;
  workspaceId: string;
  documentId: string | null;
  contentType: string;
  size: number;
  sha256: string;
};

export type AttachmentSyncOptions = {
  api: ApiClient;
  store: Pick<Store, "uploads" | "ports" | "oplog">;
  // Where the bytes are on this device (the runtime's blob port).
  blob: BlobPort;
  put?: PutTransport;
  fetch?: FetchLike;
  onRefused?: (upload: RefusedUpload) => void;
  // Sent after all (its refusal may have been told before).
  onUploaded?: (id: string) => void;
};

// Storage answered, and not with success.
export class StorageError extends Error {
  constructor(
    readonly status: number,
    text = "",
  ) {
    super(`Upload failed: ${status}${text ? ` ${text}` : ""}`);
  }
}

// A refusal can be a signed address that ran out on a slow connection: each try has a new one.
const REFUSALS = 3;
// Their bytes are in memory while they are sent.
const FILES_AT_ONCE = 3;
const isRefusal = (error: unknown) =>
  error instanceof StorageError &&
  error.status >= 400 &&
  error.status < 500 &&
  error.status !== 408 &&
  error.status !== 429;

export type AttachmentSync = {
  // Bytes being sent right now, by attachment id.
  readonly progress: Observable<AttachmentProgress>;
  // Uploads every attachment whose bytes have not reached the server, the one tried longest ago first.
  // Resumes after a restart: the state lives in the store's `attachment_uploads` table. A file that
  // fails does not keep the others: they are sent, then the first failure is thrown. An error of the
  // API itself (no connection, signed out, a build too old) is thrown at once, and the rest waits for
  // the next run. Bytes the server will never take are "rejected" and not tried again.
  run(
    signal?: AbortSignal,
  ): Promise<{ uploaded: number; waiting: number; failed: number; rejected: number }>;
  // A URL for `<img src>`: a signed download URL (valid an hour), cached until shortly before it
  // expires.
  downloadUrl(id: string): Promise<string>;
  // Fetches the bytes into the local blob store (offline access); verifies the SHA-256.
  download(id: string): Promise<Uint8Array>;
};

export function createAttachmentSync(options: AttachmentSyncOptions): AttachmentSync {
  const progress = createObservable<AttachmentProgress>({}, jsonEqual);
  const put = options.put ?? defaultPut(options.fetch);
  const urls = new Map<string, { url: string; expiresAt: number }>();
  const refusals = new Map<string, number>();

  const setProgress = (id: string, value: { loaded: number; total: number } | null) => {
    const next = { ...progress.get() };
    if (value) next[id] = value;
    else delete next[id];
    progress.set(next);
  };

  async function rowOf(id: string): Promise<AttachmentRow | null> {
    return options.store.ports.db.read(async (tx) => {
      const row = await tx.attachments?.get(id);
      return row ?? null;
    });
  }

  async function reject(row: AttachmentRow, kept: string, reason: ErrorBody) {
    const { id, workspaceId, documentId, filename } = row;
    refusals.delete(id);
    await options.store.uploads.set(id, "rejected", kept);
    options.onRefused?.({ id, workspaceId, documentId, filename, reason });
    return "rejected" as const;
  }

  // An Error: this file was not sent now, which says nothing about the next one.
  async function uploadOne(
    id: string,
    signal?: AbortSignal,
  ): Promise<"uploaded" | "waiting" | "rejected" | Error> {
    const row = await rowOf(id);
    if (!row) {
      // Purged before its bytes were sent: nothing left to upload.
      await options.store.uploads.remove(id);
      return "uploaded";
    }
    const data = await options.blob.get(row.sha256);
    if (!data) {
      const message = "the file is not on this device";
      return reject(row, message, { code: "missing", message });
    }
    await options.store.uploads.set(id, "uploading");
    let prepared: { upload: UploadTarget | null };
    try {
      prepared = await options.api.post("/v1/attachments/uploads", {
        workspaceId: row.workspaceId,
        documentId: row.documentId,
        contentType: row.contentType,
        size: row.size,
        sha256: row.sha256,
      });
    } catch (error) {
      if (isApiError(error) && error.kind === "client" && !error.outdated) {
        if (error.code === "not_found") {
          // With nothing left to send, the document's operation was refused: it never arrives.
          if (await options.store.oplog.isEmpty()) {
            const message = "the page never reached the server";
            return reject(row, message, { code: "not_found", message });
          }
          // The document has not reached the server yet (its operation is still queued).
          await options.store.uploads.set(id, "local");
          return "waiting";
        }
        return reject(
          row,
          error.message,
          error.body ?? { code: error.code, message: error.message },
        );
      }
      await options.store.uploads.set(id, "failed", String((error as Error).message ?? error));
      throw error;
    }
    if (prepared.upload) {
      setProgress(id, { loaded: 0, total: data.byteLength });
      try {
        await put(
          prepared.upload,
          data,
          (loaded, total) => setProgress(id, { loaded, total }),
          signal,
        );
      } catch (error) {
        const failure = error instanceof Error ? error : new Error(String(error));
        if (isRefusal(failure)) {
          const count = (refusals.get(id) ?? 0) + 1;
          refusals.set(id, count);
          if (count >= REFUSALS) {
            const message = `storage refused the file (${(failure as StorageError).status})`;
            return await reject(row, message, { code: "storage_refused", message });
          }
        }
        await options.store.uploads.set(id, "failed", failure.message);
        if (signal?.aborted) throw failure;
        return failure;
      } finally {
        setProgress(id, null);
      }
    }
    refusals.delete(id);
    await options.store.uploads.set(id, "uploaded");
    options.onUploaded?.(id);
    return "uploaded";
  }

  return {
    progress,
    async run(signal) {
      const pending = await options.store.uploads.list({ state: "pending" });
      const result = { uploaded: 0, waiting: 0, failed: 0, rejected: 0 };
      const failures: Error[] = [];
      const send = async ({ id }: { id: string }) => {
        signal?.throwIfAborted();
        const outcome = await uploadOne(id, signal);
        if (outcome instanceof Error) failures.push(outcome);
        else result[outcome]++;
      };
      // The first says whether there is a connection at all.
      if (pending[0]) await send(pending[0]);
      await sideBySide(pending.slice(1), FILES_AT_ONCE, send);
      if (failures[0]) throw failures[0];
      result.failed = (await options.store.uploads.list({ state: "failed" })).length;
      return result;
    },
    async downloadUrl(id) {
      const cached = urls.get(id);
      if (cached && cached.expiresAt - 60_000 > Date.now()) return cached.url;
      const { url, expiresAt } = await options.api.get<{ url: string; expiresAt: string }>(
        `/v1/attachments/${encodeURIComponent(id)}/download-url`,
      );
      urls.set(id, { url, expiresAt: Date.parse(expiresAt) });
      return url;
    },
    async download(id) {
      const row = await rowOf(id);
      const get = async () => (options.fetch ?? fetch)(await this.downloadUrl(id));
      let response = await get();
      if (response.status === 401 || response.status === 403) {
        // Expired by the storage's clock, which need not be this device's.
        urls.delete(id);
        response = await get();
      }
      if (!response.ok) throw new Error(`Download of ${id} failed: ${response.status}`);
      const data = new Uint8Array(await response.arrayBuffer());
      if (row) {
        if ((await sha256Hex(data)) !== row.sha256) throw new Error(`Download of ${id} is corrupt`);
        await options.blob.put(row.sha256, data, row.contentType);
      }
      return data;
    },
  };
}

export async function sha256Hex(data: Uint8Array): Promise<string> {
  const digest = await crypto.subtle.digest("SHA-256", data as Uint8Array<ArrayBuffer>);
  return Array.from(new Uint8Array(digest), (b) => b.toString(16).padStart(2, "0")).join("");
}

function defaultPut(fetchImpl?: FetchLike): PutTransport {
  return async (target, data, onProgress, signal) => {
    const response = await (fetchImpl ?? fetch)(target.url, {
      method: target.method,
      headers: target.headers,
      body: data as Uint8Array<ArrayBuffer>,
      ...(signal ? { signal } : {}),
    });
    if (!response.ok) {
      throw new StorageError(response.status, await response.text().catch(() => ""));
    }
    onProgress(data.byteLength, data.byteLength);
  };
}
