import { isLydieError } from "@lydie/contract";
import type { ServiceHandlers } from "@lydie/platform";
import type { LiveQueryName, TransactionOps } from "@lydie/plugin-api/core";
import { uuid } from "@lydie/runtime";

import type { LocalBackend } from "./local.ts";
import type { BackendContract, LiveEvent, Result, RowSegment, WireError } from "./service.ts";

export function toWireError(error: unknown): WireError {
  if (isLydieError(error)) {
    return {
      code: error.code,
      message: error.message,
      ...(error.hint ? { hint: error.hint } : {}),
      ...(error.details !== undefined ? { details: error.details } : {}),
    };
  }
  return { code: "internal", message: error instanceof Error ? error.message : String(error) };
}

async function result<T>(fn: () => Promise<T> | T): Promise<Result<T>> {
  try {
    return { ok: true, value: await fn() };
  } catch (error) {
    return { ok: false, error: toWireError(error) };
  }
}

// Encodes `next` against `previous`: runs of rows that are the same objects become `[start, n]`.
export function encodeRows(previous: readonly unknown[], next: readonly unknown[]): RowSegment[] {
  const index = new Map<unknown, number>();
  previous.forEach((row, i) => index.set(row, i));
  const out: RowSegment[] = [];
  let run: [number, number] | null = null;
  for (const row of next) {
    const at = index.get(row);
    if (at === undefined) {
      run = null;
      out.push({ v: row });
    } else if (run && run[0] + run[1] === at) {
      run[1]++;
    } else {
      run = [at, 1];
      out.push(run);
    }
  }
  return out;
}

// A transaction the renderer began. Closed ones stay a while so a late txExec or txEnd hears why.
type Transaction =
  | {
      kind: "open";
      ops: TransactionOps;
      release(ok: boolean): void;
      // The transaction's commit, which only finishes after `release`.
      done(): Promise<unknown>;
      timer: ReturnType<typeof setTimeout>;
    }
  | { kind: "closing" }
  | { kind: "closed"; reason: Error; timer: ReturnType<typeof setTimeout> };

// Request and stream handlers serving `backend` to `createRemoteBackend` over a ServiceChannel.
// Register them with the host: `channel.register(backendService, serveBackend(backend))`.
export function serveBackend(
  backend: LocalBackend,
  options: { transactionTimeoutMs?: number } = {},
): ServiceHandlers<BackendContract> {
  const transactions = new Map<string, Transaction>();
  const timeoutMs = options.transactionTimeoutMs ?? 30_000;
  const close = (id: string, reason: Error) => {
    const tx = transactions.get(id);
    if (tx?.kind !== "open") return;
    clearTimeout(tx.timer);
    const forget = setTimeout(() => {
      if (transactions.get(id)?.kind === "closed") transactions.delete(id);
    }, timeoutMs);
    transactions.set(id, { kind: "closed", reason, timer: forget });
    tx.release(false);
  };
  const notOpen = (id: string) => {
    const tx = transactions.get(id);
    return tx?.kind === "closed" ? tx.reason : new Error("Transaction is not open");
  };
  const progress = new Map<string, (event: { done: number; total: number }) => void>();

  return {
    requests: {
      info: () => backend.info,
      status: () => backend.status.get(),
      execute: ({ id, input, options: opOptions }) => {
        const { progress: token, ...rest } = opOptions ?? {};
        // Looked up per event: the subscription may arrive after the request.
        const withProgress = token
          ? {
              ...rest,
              onProgress: (event: { done: number; total: number }) => progress.get(token)?.(event),
            }
          : opOptions;
        return result(() => backend.execute(id as never, input as never, withProgress));
      },
      txBegin: ({ label, options: opOptions }) =>
        result(
          () =>
            new Promise<string>((resolveBegin, rejectBegin) => {
              const id = uuid();
              const done: Promise<unknown> = backend.transaction(
                label,
                (ops) =>
                  new Promise<null>((resolve, reject) => {
                    const timer = setTimeout(
                      () => close(id, new Error(`Transaction timed out after ${timeoutMs} ms`)),
                      timeoutMs,
                    );
                    transactions.set(id, {
                      kind: "open",
                      ops,
                      done: () => done,
                      timer,
                      release: (ok) => (ok ? resolve(null) : reject(new Error("Rolled back"))),
                    });
                    resolveBegin(id);
                  }),
                opOptions,
              );
              // Before the callback ran this fails the begin; while open it closes the transaction.
              done.catch((error: unknown) => {
                rejectBegin(error);
                close(id, error instanceof Error ? error : new Error(String(error)));
              });
            }),
        ),
      txExec: ({ tx, id, input }) =>
        result(() => {
          const open = transactions.get(tx);
          if (open?.kind !== "open") throw notOpen(tx);
          const [ns, method] = id.split(".") as [string, string];
          const fn = (open.ops as unknown as Record<string, Record<string, unknown>>)[ns]?.[
            method
          ] as ((input: unknown) => Promise<unknown>) | undefined;
          if (!fn) throw new Error(`Unknown operation: ${id}`);
          return fn(input);
        }),
      txEnd: ({ tx, ok }) =>
        result(async () => {
          const open = transactions.get(tx);
          if (open?.kind !== "open") {
            const reason = notOpen(tx);
            if (open?.kind === "closed") {
              clearTimeout(open.timer);
              transactions.delete(tx);
            }
            if (ok) throw reason;
            return null;
          }
          clearTimeout(open.timer);
          transactions.set(tx, { kind: "closing" });
          open.release(ok);
          try {
            await open.done();
          } catch (error) {
            if (ok) throw error;
          } finally {
            transactions.delete(tx);
          }
          return null;
        }),
      undo: ({ scope }) => result(() => backend.history.undo(scope)),
      redo: ({ scope }) => result(() => backend.history.redo(scope)),
      historyState: ({ scope }) => backend.history.state(scope),
      query: ({ name, params }) => result(() => backend.query(name, params as never)),
      attachmentAdd: ({ input, options: opOptions }) =>
        result(() => backend.attachments.add(input, opOptions)),
      attachmentRead: ({ id }) => result(() => backend.readAttachment(id)),
      attachmentRemoteUrl: ({ id }) => result(() => backend.remoteAttachmentUrl(id)),
      remoteImageUrl: ({ url }) =>
        backend.attachments.remoteImageUrl
          ? result(async () => (await backend.attachments.remoteImageUrl?.(url)) ?? null)
          : null,
      dismissRejected: ({ operationIds }) => {
        backend.status.dismissRejected?.(operationIds);
        return null;
      },
      layoutLoad: ({ id }) => result(() => backend.layouts.load(id)),
      layoutSave: ({ id, layout }) =>
        result(async () => {
          await backend.layouts.save(id, layout);
          return null;
        }),
    },
    streams: {
      live({ name, params }, emit) {
        let handle;
        try {
          handle = backend.live(name as LiveQueryName, params as never);
        } catch (error) {
          emit({ t: "state", isLoading: false, error: toWireError(error) });
          return () => {};
        }
        let previous: readonly unknown[] | null = null;
        let scheduled = false;
        const send = () => {
          scheduled = false;
          const state = handle.getSnapshot();
          const event: LiveEvent = {
            t: previous === null ? "snapshot" : state.data === previous ? "state" : "diff",
            isLoading: state.isLoading,
            ...(state.error ? { error: toWireError(state.error) } : {}),
          };
          if (event.t === "snapshot") event.rows = state.data.map((v) => ({ v }));
          else if (event.t === "diff") event.rows = encodeRows(previous!, state.data);
          previous = state.data;
          emit(event);
        };
        const off = handle.subscribe(() => {
          if (scheduled) return;
          scheduled = true;
          queueMicrotask(send);
        });
        send();
        return off;
      },
      history(_params, emit) {
        return backend.history.subscribe((scope) =>
          emit({ scope, state: backend.history.state(scope) }),
        );
      },
      status(_params, emit) {
        emit(backend.status.get());
        return backend.status.subscribe(() => emit(backend.status.get()));
      },
      progress({ token }, emit) {
        progress.set(token, emit);
        return () => progress.delete(token);
      },
    },
  };
}
