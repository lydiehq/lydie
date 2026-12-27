// A collection screen's driver over a real store and runtime, for the recordings. Ids and the clock
// are counted, so that a script records the same every time.
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { operations } from "@lydie/contract";
import type { Operations } from "@lydie/contract";
import { collectionScreen, createViewChoices } from "@lydie/contract/screens";
import type {
  CollectionContext,
  Gate,
  Harness,
  LiveEntry,
  LiveRows,
  Script,
  Writer,
} from "@lydie/contract/screens";
import { coreHandlers, createRuntime } from "@lydie/runtime";
import { liveDefinition, queries } from "@lydie/store";
import type { LiveQuery } from "@lydie/store";
import { openNodeStore } from "@lydie/store/node";

export const WORKSPACE = "00000000-0000-7000-8000-000000000001";
const NOW = new Date("2027-01-05T12:00:00.000Z");
const PATIENCE_MS = 15_000;

const handled = Object.fromEntries(
  Object.entries(operations).filter(([id]) => id in coreHandlers),
) as unknown as Operations;

const counted = (block: string) => {
  let count = 0;
  return () => `00000000-0000-7000-${block}-${(++count).toString(16).padStart(12, "0")}`;
};

function filled(value: unknown, n: number): unknown {
  if (typeof value === "string")
    return value.replaceAll("{nnnn}", String(n).padStart(4, "0")).replaceAll("{n}", String(n));
  if (Array.isArray(value)) return value.map((each) => filled(each, n));
  if (typeof value !== "object" || value === null) return value;
  return Object.fromEntries(
    Object.entries(value).map(([key, each]) => [filled(key, n) as string, filled(each, n)]),
  );
}

type Watched = { live: LiveQuery<unknown>; again: () => LiveQuery<unknown>; gate: Gate };

const pause = () => new Promise((resolve) => setTimeout(resolve, 1));

// What a query answers, or why it cannot.
async function answered(live: LiveQuery<unknown>): Promise<string> {
  const deadline = Date.now() + PATIENCE_MS;
  while (live.state.isLoading) {
    if (Date.now() > deadline) throw new Error("A query did not answer");
    await pause();
  }
  return live.state.error?.message ?? JSON.stringify(live.state.data);
}

export async function openHarness(script: Omit<Script, "steps">): Promise<Harness> {
  const dir = mkdtempSync(join(tmpdir(), "lydie-screens-"));
  const store = await openNodeStore({ path: join(dir, "workspace.sqlite") });
  const uuid = counted("9000");
  const runtime = createRuntime<Operations>({
    ...store.ports,
    registry: handled,
    actor: { type: "user", id: "local" },
    ids: { uuid },
    clock: { now: () => NOW },
  });
  const execute = (operation: string, input: unknown) =>
    runtime.execute(operation as "doc.create", input as never);
  // In one step, which is many times faster.
  await runtime.transaction("Seed", async (ops) => {
    for (const { operation, input, repeat = 1 } of script.seed) {
      const [area, name] = operation.split(".") as ["doc", "create"];
      for (let n = 1; n <= repeat; n++) await ops[area][name](filled(input, n) as never);
    }
  });

  const watched = new Map<string, Watched>();
  const listeners = new Set<() => void>();
  const gates = new Map<Gate, { error: Error | null; known: Map<string, LiveRows<unknown>> }>();
  let release = () => {};
  let opened = Promise.resolve();
  let writing = 0;
  let heldWrites = 0;

  function entry<T>(key: string, gate: Gate, again: () => LiveQuery<T>): LiveEntry<LiveRows<T>> {
    let found = watched.get(key);
    if (!found) watched.set(key, (found = { live: again(), again, gate }));
    const { live } = found;
    return {
      getSnapshot() {
        const shut = gates.get(gate);
        if (!shut) return live.state as LiveRows<T>;
        let known = shut.known.get(key);
        if (!known) {
          known = { data: [], isLoading: shut.error === null, error: shut.error ?? undefined };
          shut.known.set(key, known);
        }
        return known as LiveRows<T>;
      },
      subscribe(listener) {
        const tell = () => {
          if (!gates.has(gate)) listener();
        };
        const off = live.subscribe(tell);
        listeners.add(listener);
        return () => {
          off();
          listeners.delete(listener);
        };
      },
    };
  }

  // Runs a write of the screen's when the gate lets it.
  async function written<T>(write: () => Promise<T>): Promise<T> {
    const shut = gates.get("writes");
    if (shut?.error) throw shut.error;
    if (shut) {
      heldWrites++;
      await opened;
      heldWrites--;
    }
    writing++;
    try {
      return await write();
    } finally {
      writing--;
    }
  }
  const writer: Writer = {
    execute: (id, input) => written(() => execute(id, input)),
    transaction: (label, run) => written(() => runtime.transaction(label, run)),
  };

  let context = contextOf(script.context);
  const contextListeners = new Set<() => void>();
  let clock = 0;
  const timers = new Set<{ at: number; then: () => void }>();

  const screen = collectionScreen(script.open, {
    definition: (id) => entry(`definition ${id}`, "definition", () => liveDefinition(store, id)),
    templates: (id) =>
      entry(`templates ${id}`, "definition", () => store.live(queries.databaseTemplates(id))),
    views: {
      view: (params) => entry(JSON.stringify(params), "pages", () => store.liveView(params)),
    },
    context: {
      getSnapshot: () => context,
      subscribe(listener) {
        contextListeners.add(listener);
        return () => contextListeners.delete(listener);
      },
    },
    choices: createViewChoices(store),
    writer,
    prefetch() {},
    newId: counted("a000"),
    wait(ms, then) {
      const timer = { at: clock + ms, then };
      timers.add(timer);
      return () => void timers.delete(timer);
    },
  });

  // Whether every open query has what it would answer now.
  async function current(): Promise<boolean> {
    for (const { live, again } of [...watched.values()]) {
      const fresh = again();
      const [now, asked] = [await answered(live), await answered(fresh)];
      await fresh.close();
      if (now !== asked) return false;
    }
    return true;
  }

  const harness: Harness = {
    screen,
    async quiet() {
      const deadline = Date.now() + PATIENCE_MS;
      let still = 0;
      while (still < 2) {
        if (Date.now() > deadline) throw new Error(`${script.name} did not come to rest`);
        const queriesBefore = watched.size;
        await pause();
        const rests = writing === 0 && (await current());
        still = rests && writing === 0 && watched.size === queriesBefore ? still + 1 : 0;
      }
    },
    async act(step) {
      switch (step.do) {
        case "change":
          await execute(step.operation, step.input);
          return;
        case "context":
          context = contextOf({ ...plain(context), ...step.set });
          for (const listener of [...contextListeners]) listener();
          return;
        case "wait":
          clock += step.ms;
          for (const timer of [...timers]) {
            if (timer.at > clock) continue;
            timers.delete(timer);
            timer.then();
          }
          return;
        case "hold":
        case "fail": {
          const known = new Map<string, LiveRows<unknown>>();
          // What is there stays while the next answer is held; a failure is all there is.
          if (step.do === "hold")
            for (const [key, { live, gate }] of watched)
              if (gate === step.what && !live.state.isLoading) known.set(key, live.state);
          gates.set(step.what, {
            error: step.do === "fail" ? new Error(step.message) : null,
            known,
          });
          if (step.do === "hold" && step.what === "writes")
            opened = new Promise((resolve) => {
              release = resolve;
            });
          if (step.what !== "writes") for (const listener of [...listeners]) listener();
          return;
        }
        case "release": {
          gates.clear();
          release();
          for (const listener of [...listeners]) listener();
          while (heldWrites > 0) await pause();
        }
      }
    },
    async close() {
      release();
      for (const { live } of watched.values()) await live.close();
      await store.close();
      rmSync(dir, { recursive: true, force: true });
    },
  };
  for (const step of script.before ?? []) {
    if (step.do === "dispatch") screen.dispatch(step.action as never);
    else await harness.act(step);
  }
  return harness;
}

type PlainContext = Omit<CollectionContext, "names"> & { names: Record<string, string> };

function contextOf(from: Record<string, unknown>): CollectionContext {
  const { names, ...rest } = from as PlainContext;
  return { ...rest, names: new Map(Object.entries(names)) };
}
const plain = ({ names, ...rest }: CollectionContext): Record<string, unknown> => ({
  ...rest,
  names: Object.fromEntries(names),
});
