// What one device did, undid and did again, uploaded to a server that keeps its rows as Postgres does.
// Nobody else writes there, so it may refuse nothing as changed since, whatever its clock says.
import { DatabaseConfig, isLydieError, PropertyConfig, ViewConfig } from "@lydie/contract";
import type { AppliedOperation } from "@lydie/contract";

import { createMemoryPorts } from "../../src/memory/index.ts";
import { createRuntime } from "../../src/runtime.ts";
import { load, memoryHost } from "../host.ts";
import type { Action, Row } from "../recording.ts";
import { nameOf, start } from "./compare.ts";
import type { Case, Failure, Run, Side, Source } from "./compare.ts";

// jsonb: keys by length, then by bytes; a nested value the same.
export function asJsonb(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(asJsonb);
  if (!value || typeof value !== "object") return value;
  const keys = Object.keys(value).sort((a, b) => a.length - b.length || (a < b ? -1 : 1));
  return Object.fromEntries(keys.map((key) => [key, asJsonb((value as Row)[key])]));
}

// Settings from before every key had a default, with one that is gone since.
function asOldSettings(schema: { parse(value: unknown): object }, config: unknown): unknown {
  const standard = schema.parse({}) as Row;
  const kept = Object.entries(config as Row).filter(
    ([key, value]) => JSON.stringify(value) !== JSON.stringify(standard[key]),
  );
  return asJsonb({ ...Object.fromEntries(kept), retired: "records" });
}

type State = ReturnType<typeof createMemoryPorts>["state"];
export function asPostgres(state: State): void {
  const each = <T extends object>(rows: Map<string, T>, change: (row: T) => Partial<T>) => {
    for (const [id, row] of rows) rows.set(id, { ...row, ...change(row) });
  };
  each(state.docs, (doc) => ({ properties: asJsonb(doc.properties) as typeof doc.properties }));
  each(state.databases, (row) => ({ config: asOldSettings(DatabaseConfig, row.config) as never }));
  each(state.properties, (row) => ({ config: asOldSettings(PropertyConfig, row.config) as never }));
  each(state.views, (row) => ({ config: asOldSettings(ViewConfig, row.config) as never }));
}

// How far a server's clock is ahead of the device's: a phone may be set wrong by hand, or by a time zone.
const AHEAD_MS = [0, 10 * 60_000, -10 * 86_400_000];

export async function runUploaded(
  side: Side,
  setting: Pick<Case, "mode" | "seed">,
  source: Source,
  isKnown: (failure: Failure) => boolean = () => false,
): Promise<Run> {
  const device = await start(side, { ...setting, mode: "hosted" });
  const servers = await Promise.all(
    AHEAD_MS.map(async (ahead) => {
      const ports = createMemoryPorts();
      if (setting.seed) await load(memoryHost("hosted", ports), setting.seed.state);
      asPostgres(ports.state);
      let now = 0;
      const actor = { type: "user", id: "server" } as const;
      const runtime = createRuntime({ ...ports, actor, clock: { now: () => new Date(now) } });
      return { ports, runtime, setTime: (at: string) => (now = Date.parse(at) + ahead), ahead };
    }),
  );
  const actions: Action[] = [];
  let world = await device.state();
  let sent = world.uploads.length;
  for (let step = 0; ; step++) {
    const action = source(world, step);
    if (!action) return { actions, failure: null };
    actions.push(action);
    await device.step(action);
    world = await device.state();
    const entries = world.uploads.slice(sent) as unknown as AppliedOperation[];
    sent = world.uploads.length;
    for (const { operation, input, actor, createdAt } of entries)
      for (const { ports, runtime, setTime, ahead } of servers) {
        setTime(createdAt);
        try {
          await runtime.execute(operation as "doc.create", input as never, {
            actor,
            replay: true,
            history: false,
          });
        } catch (error) {
          if (!isLydieError(error) || !(error.details as Row | undefined)?.changedSince) continue;
          const what = `${operation} refused: ${error.message}, ${ahead / 60_000} minutes ahead: ${JSON.stringify(input)}`;
          const failure: Failure = { kind: "uploaded", step, operation: nameOf(action), what };
          if (!isKnown(failure)) return { actions, failure };
        } finally {
          asPostgres(ports.state);
        }
      }
  }
}
