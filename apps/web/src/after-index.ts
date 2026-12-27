import type { Operations } from "@lydie/contract";
import type { Blob as BlobPort, Runtime } from "@lydie/runtime";

type Ops = Runtime<Operations>["ops"];

// Writes wait for the folder's index: indexing compares the database with the folder, and a change
// committed meanwhile could read as out of date and be undone. Reads are answered from the
// database at once.
export function afterIndex(
  runtime: Runtime<Operations>,
  indexed: Promise<unknown>,
): Runtime<Operations> {
  const ready = indexed.then(
    () => {},
    () => {},
  );
  const kinds = runtime.registry as Record<string, { kind: string } | undefined>;
  const reads = (id: string) => kinds[id]?.kind === "query";
  const gated = (ops: Ops): Ops =>
    new Proxy(ops, {
      get(target, ns) {
        const group = Reflect.get(target, ns) as Record<string, (...a: unknown[]) => unknown>;
        if (typeof ns !== "string" || typeof group !== "object" || group === null) return group;
        return new Proxy(group, {
          get(methods, method) {
            const call = Reflect.get(methods, method);
            if (typeof method !== "string" || typeof call !== "function") return call;
            return async (...args: unknown[]) => {
              if (!reads(`${ns}.${method}`)) await ready;
              return call(...args);
            };
          },
        });
      },
    });
  return {
    registry: runtime.registry,
    ops: gated(runtime.ops),
    async execute(id, input, options) {
      if (!reads(id)) await ready;
      return runtime.execute(id, input, options);
    },
    as: (actor, scopes, options) => gated(runtime.as(actor, scopes, options)),
    async transaction(label, fn, options) {
      await ready;
      return runtime.transaction(label, fn, options);
    },
    history: {
      async undo(scope) {
        await ready;
        return runtime.history.undo(scope);
      },
      async redo(scope) {
        await ready;
        return runtime.history.redo(scope);
      },
      canUndo: (scope) => runtime.history.canUndo(scope),
      canRedo: (scope) => runtime.history.canRedo(scope),
      state: (scope) => runtime.history.state(scope),
      subscribe: (listener) => runtime.history.subscribe(listener),
      clear: (scope) => runtime.history.clear(scope),
      record: (step) => runtime.history.record(step),
    },
  };
}

export function blobAfterIndex(blob: BlobPort, indexed: Promise<unknown>): BlobPort {
  const ready = indexed.then(
    () => {},
    () => {},
  );
  const { has, list } = blob;
  return {
    async put(key, data, contentType) {
      await ready;
      return blob.put(key, data, contentType);
    },
    get: (key) => blob.get(key),
    async delete(key) {
      await ready;
      return blob.delete(key);
    },
    ...(has ? { has: (key: string) => has.call(blob, key) } : {}),
    ...(list ? { list: () => list.call(blob) } : {}),
  };
}

let started!: () => void;
const start = new Promise<void>((resolve) => (started = resolve));

// The app's first screen has its data: the folder's index may take the database now.
export function appStarted(): void {
  started();
}

const frame = () =>
  new Promise<void>((resolve) => {
    // A hidden tab gets no frames.
    const timer = setTimeout(resolve, 250);
    requestAnimationFrame(() => {
      clearTimeout(timer);
      resolve();
    });
  });

// Settles once the first screen has its data, or after `limitMs`: the index and the app's queries
// share one database connection, which answers in order. `drain` is a query of its own; a few
// rounds, since what a screen reads first decides what it reads next.
export function firstScreenRead(drain: () => Promise<unknown>, limitMs = 10_000): Promise<void> {
  const read = start.then(async () => {
    for (let round = 0; round < 3; round++) {
      await frame();
      await frame();
      await drain().catch(() => {});
    }
  });
  return Promise.race([read, new Promise<void>((resolve) => setTimeout(resolve, limitMs))]);
}
