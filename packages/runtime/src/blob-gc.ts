import type { Blob, DbRead } from "./ports.ts";

// Mark and sweep for attachment bytes. Purging an attachment row never deletes its bytes (another
// upload of the same bytes may be reusing them at that moment); `collectBlobs` later deletes the
// keys no attachment row uses (trashed rows included: they can be restored).
//
// Uploads (`addAttachment`: has/put, then attachment.create) and the sweep exclude each other per
// Blob object, so bytes an upload found are not deleted before its row commits. Across processes
// sharing one store the grace period covers the same window.

export const BLOB_GRACE_MS = 10 * 60_000;

type Gate = { uploads: number; sweep: Promise<void> | null; drained: (() => void)[] };
const gates = new WeakMap<Blob, Gate>();

function gateOf(blob: Blob): Gate {
  let gate = gates.get(blob);
  if (!gate) gates.set(blob, (gate = { uploads: 0, sweep: null, drained: [] }));
  return gate;
}

// Runs an upload; any number at once, none while a sweep deletes.
export async function withUpload<T>(blob: Blob, fn: () => Promise<T>): Promise<T> {
  const gate = gateOf(blob);
  while (gate.sweep) await gate.sweep;
  gate.uploads++;
  try {
    return await fn();
  } finally {
    if (--gate.uploads === 0) for (const resolve of gate.drained.splice(0)) resolve();
  }
}

async function withSweep<T>(blob: Blob, fn: () => Promise<T>): Promise<T> {
  const gate = gateOf(blob);
  while (gate.sweep) await gate.sweep;
  let done!: () => void;
  gate.sweep = new Promise<void>((resolve) => (done = resolve));
  try {
    while (gate.uploads > 0) await new Promise<void>((resolve) => gate.drained.push(resolve));
    return await fn();
  } finally {
    gate.sweep = null;
    done();
  }
}

export type CollectBlobsOptions = {
  // Keys stored or released less than this long ago are kept. Default 10 minutes.
  graceMs?: number;
  // Only these keys are candidates (a store shared with databases this one cannot see: only the
  // keys this database released). Default: every key the store lists.
  keys?: Iterable<string>;
  now?: number;
};

export type CollectBlobsResult = {
  // Keys deleted.
  deleted: string[];
  // Unreferenced keys whose delete failed; they are tried again next run.
  failed: string[];
  // Old enough, but an attachment row uses them.
  referenced: string[];
};

// Deletes the stored bytes that no attachment row references and that are older than the grace
// period. `db` is the database whose attachment rows use `blob` (all its workspaces: bytes are
// shared by content). Without `blob.list` or an attachments port it does nothing.
export async function collectBlobs(
  ports: { db: { read<T>(fn: (tx: DbRead) => Promise<T>): Promise<T> }; blob: Blob },
  options: CollectBlobsOptions = {},
): Promise<CollectBlobsResult> {
  const { db, blob } = ports;
  const result: CollectBlobsResult = { deleted: [], failed: [], referenced: [] };
  if (!blob.list) return result;
  const cutoff = (options.now ?? Date.now()) - (options.graceMs ?? BLOB_GRACE_MS);
  const only = options.keys ? new Set(options.keys) : null;
  if (only?.size === 0) return result;
  const old = (await blob.list())
    .filter((e) => e.modifiedAt <= cutoff && (!only || only.has(e.key)))
    .map((e) => e.key);
  if (old.length === 0) return result;
  return withSweep(blob, async () => {
    // Counted with uploads held off, so a row created since the listing is seen.
    const unused = await db.read(async (tx) => {
      if (!tx.attachments) return [];
      const out: string[] = [];
      for (const key of old) {
        if ((await tx.attachments.countBySha256(key)) === 0) out.push(key);
        else result.referenced.push(key);
      }
      return out;
    });
    for (const key of unused) {
      try {
        await blob.delete(key);
        result.deleted.push(key);
      } catch {
        result.failed.push(key);
      }
    }
    return result;
  });
}

// Runs `collectBlobs` now and then every `intervalMs` (default: the grace period) until stopped.
// Errors go to `onError`; a run never overlaps the previous one.
export function scheduleBlobCollection(
  ports: Parameters<typeof collectBlobs>[0],
  options: Omit<CollectBlobsOptions, "keys"> & {
    intervalMs?: number;
    // Called before each run: the candidate keys (see `keys`), or undefined for all.
    keys?: () => Iterable<string> | undefined;
    onResult?: (result: CollectBlobsResult) => void;
    onError?: (error: unknown) => void;
  } = {},
): { run(): Promise<void>; stop(): Promise<void> } {
  const { intervalMs, keys, onResult, onError, ...rest } = options;
  let running: Promise<void> | null = null;
  let stopped = false;
  const run = (): Promise<void> => {
    if (stopped) return Promise.resolve();
    running ??= (async () => {
      try {
        const only = keys?.();
        onResult?.(await collectBlobs(ports, { ...rest, ...(only ? { keys: only } : {}) }));
      } catch (error) {
        if (!stopped) (onError ?? console.error)(error);
      } finally {
        running = null;
      }
    })();
    return running;
  };
  const timer = setInterval(() => void run(), intervalMs ?? options.graceMs ?? BLOB_GRACE_MS);
  (timer as { unref?: () => void }).unref?.();
  void run();
  return {
    run,
    async stop() {
      stopped = true;
      clearInterval(timer);
      await running;
    },
  };
}
