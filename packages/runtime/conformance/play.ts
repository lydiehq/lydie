import { isLydieError } from "@lydie/contract";
import type { LydieEvent, Registry } from "@lydie/contract";
import { unzipSync } from "fflate";

import { createMemoryPorts } from "../src/memory/index.ts";
import { createRuntime } from "../src/runtime.ts";
import type { ExecuteOptions, Runtime } from "../src/runtime.ts";
import { createSnapshotVersions } from "../src/versions.ts";
import type { Host } from "./host.ts";
import { canonical, changesBetween, mintedId, settled, START, USER } from "./recording.ts";
import type { Action, As, Call, Expect, State } from "./recording.ts";

// The runtime under test, for a harness that plants bugs in a copy of it.
export type Core = {
  createRuntime: typeof createRuntime;
  createSnapshotVersions: typeof createSnapshotVersions;
};

export type Player = {
  runtime: Runtime;
  state(): Promise<Required<State>>;
  step(action: Action): Promise<Expect>;
};

const SECOND = 1000;

export async function createPlayer(
  host: Host,
  core: Core = { createRuntime, createSnapshotVersions },
): Promise<Player> {
  let now = START;
  let minted = 0;
  let events: LydieEvent[] = [];
  let exported: Record<string, string | number> | undefined;
  const ids = { uuid: () => mintedId(++minted) };
  const runtime = core.createRuntime({
    db: host.db,
    search: host.search,
    blob: createMemoryPorts().blob,
    versions: core.createSnapshotVersions(host.versions, { ids }),
    actor: USER,
    ids,
    clock: { now: () => new Date(now) },
    events: { publish: (batch) => void events.push(...batch) },
    exports: {
      async save({ filename, data }) {
        exported = unpack(new Uint8Array(await new Response(data).arrayBuffer()));
        return { url: `memory:${filename}`, expiresAt: null };
      },
    },
    onEventError(error) {
      throw error;
    },
  });

  let before = canonical(await host.dump());
  let stack = { undo: null as string | null, redo: null as string | null };

  return {
    runtime,
    state: async () => canonical(await host.dump()),
    async step(action) {
      events = [];
      exported = undefined;
      now += action.do === "wait" ? action.ms : SECOND;
      const expect: Expect = {};
      try {
        const output = await perform(runtime, action);
        if (output !== undefined) expect.output = output;
      } catch (error) {
        const code = isLydieError(error) || hasCode(error) ? error.code : "thrown";
        const message = error instanceof Error ? error.message : String(error);
        expect.error = {
          code,
          ...(code !== "thrown" && saysItsOwn(runtime.registry, action) ? { message } : {}),
        };
      }
      const after = canonical(await host.dump());
      const changes = changesBetween(before, after);
      before = after;
      if (Object.keys(changes).length) expect.changes = changes;
      if (events.length) expect.events = events;
      const { undoLabel, redoLabel } = runtime.history.state(stackOf(action));
      if (undoLabel !== stack.undo || redoLabel !== stack.redo) {
        stack = { undo: undoLabel, redo: redoLabel };
        expect.stack = stack;
      }
      if (exported) expect.exported = exported;
      return settled(JSON.parse(JSON.stringify(expect))) as Expect;
    },
  };
}

// A copy of the core throws its own class of error.
const hasCode = (error: unknown): error is { code: never } =>
  error instanceof Error && error.name === "LydieError" && "code" in error;

function stackOf(action: Action): string | undefined {
  if ("as" in action) return action.as?.stack;
  return "stack" in action ? action.stack : undefined;
}

function options(as: As = {}): ExecuteOptions {
  const { actor, scopes, session, stack, history, activity, coalesce, replay } = as;
  return {
    ...(actor ? { actor } : {}),
    ...(scopes ? { scopes } : {}),
    ...(session ? { sessionId: session } : {}),
    ...(stack ? { scope: stack } : {}),
    ...(history === false ? { history } : {}),
    ...(activity === false ? { activity } : {}),
    ...(coalesce ? { coalesce } : {}),
    ...(replay ? { replay } : {}),
  };
}

type Loose = (operation: string, input: unknown, options: ExecuteOptions) => Promise<unknown>;

async function perform(runtime: Runtime, action: Action): Promise<unknown> {
  switch (action.do) {
    case "wait":
      return undefined;
    case "undo":
    case "redo":
      return runtime.history[action.do](action.stack);
    case "execute": {
      const execute = runtime.execute as unknown as Loose;
      return comparable(action, await execute(action.operation, action.input, options(action.as)));
    }
    case "transaction":
      return runtime.transaction(
        action.label,
        async (ops) => {
          const outputs: unknown[] = [];
          for (const call of action.operations) {
            const [group, name] = split(call.operation);
            const group_ = (ops as Record<string, Record<string, (input: unknown) => unknown>>)[
              group
            ];
            outputs.push(comparable(call, await group_![name]!(call.input)));
          }
          return outputs;
        },
        options(action.as),
      );
  }
}

function split(operation: string): [string, string] {
  const dot = operation.indexOf(".");
  return [operation.slice(0, dot), operation.slice(dot + 1)];
}

// Whether a refusal's words are the core's: not where the schema refused the input.
function saysItsOwn(registry: Registry, action: Action): boolean {
  const calls =
    action.do === "execute" ? [action] : action.do === "transaction" ? action.operations : [];
  return calls.every((c) => registry[c.operation]?.input.safeParse(c.input).success ?? true);
}

// Outputs without what a store may answer in its own way: the rank and excerpts of a search.
function comparable({ operation }: Call, output: unknown): unknown {
  const value = JSON.parse(JSON.stringify(output)) as never;
  switch (operation) {
    case "doc.search": {
      const { hits } = value as { hits: { id: string; title: string }[] };
      return { hits: hits.map(({ id, title }) => ({ id, title })).sort(byJson) };
    }
    case "doc.unlinkedMentions": {
      const { mentions } = value as { mentions: { source: unknown }[] };
      return { mentions: mentions.map(({ source }) => ({ source })) };
    }
    // Links of one page come in no promised order.
    case "doc.backlinks":
    case "doc.blockBacklinks":
      return { backlinks: (value as { backlinks: unknown[] }).backlinks.sort(byJson) };
    case "doc.unresolvedLinks":
      return { links: (value as { links: unknown[] }).links.sort(byJson) };
    // The file is named after the day by the system's clock.
    case "workspace.export": {
      const { url, filename, ...rest } = value as { url: string; filename: string };
      const undated = (text: string) => text.replace(/\d{4}-\d{2}-\d{2}/, "<today>");
      return { ...rest, url: undated(url), filename: undated(filename) };
    }
    default:
      return value;
  }
}

const byJson = (a: unknown, b: unknown) => (JSON.stringify(a) < JSON.stringify(b) ? -1 : 1);

function unpack(zip: Uint8Array): Record<string, string | number> {
  const files = Object.entries(unzipSync(zip)).sort(([a], [b]) => (a < b ? -1 : 1));
  return Object.fromEntries(
    files.map(([path, data]) => [
      path,
      /\.(md|base|json|yaml)$/.test(path) ? new TextDecoder().decode(data) : data.length,
    ]),
  );
}
