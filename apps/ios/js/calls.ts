// What the app may ask, by name. Arguments and answers are JSON. A script adds its own: the app's core.ts, the
// measurements' bench.ts, the recordings' replay.ts.
export type Calls = Record<string, (input: never) => Promise<unknown>>;
const calls: Calls = {};
export const addCalls = (more: Calls) => void Object.assign(calls, more);

type Entry = {
  call(id: number, name: string, json: string): void;
  done(id: number, error: string | null, json: string | null): void;
};
const scope = globalThis as unknown as { __core: Entry };
scope.__core = {
  call(id, name, json) {
    const run = calls[name] as ((input: unknown) => Promise<unknown>) | undefined;
    const finish = (error: string | null, value: string | null) =>
      scope.__core.done(id, error, value);
    if (!run) return finish(`No call ${name}`, null);
    run(json ? JSON.parse(json) : undefined).then(
      (value) => finish(null, JSON.stringify(value ?? null)),
      (error: unknown) => {
        const words = error instanceof Error ? error.message : String(error);
        // Nobody waits for an answer to what was only sent.
        if (id === 0) console.error(`${name} failed`, error);
        finish(words, null);
      },
    );
  },
  // Replaced by Swift.
  done() {},
};
