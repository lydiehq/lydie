import { operations } from "@lydie/contract";
import type { AnyOperation, OperationId } from "@lydie/contract";

import { findings } from "./findings.ts";
import { visible } from "./fuzz/compare.ts";
import { load, memoryHost } from "./host.ts";
import { operationTrials } from "./operations.ts";
import { createPlayer } from "./play.ts";
import { firstDifference, keyOf } from "./recording.ts";
import type { Action, Expect, Recording, Seed, State, Table } from "./recording.ts";
import { impliedRefusals } from "./refusals.ts";
import { regressions } from "./regressions.ts";
import type { Checked, Must } from "./regressions.ts";
import { workspaceSeed } from "./seeds.ts";
import { stories } from "./stories.ts";
import type { Script } from "./stories.ts";

export type Suite = { seeds: Seed[]; recordings: Map<string, Recording> };

const fileOf = (name: string) =>
  name
    .toLowerCase()
    .replace(/[^a-z0-9.]+/g, "-")
    .slice(0, 70)
    .replace(/-+$/, "");

// Where a value lacks something it must have; more than that it may have.
function lacks(must: unknown, has: unknown, path: string): string | null {
  if (must === null || must === undefined)
    return has === null || has === undefined ? null : `${path} is ${JSON.stringify(has)}`;
  if (typeof must !== "object") return firstDifference(must, has, path);
  if (Array.isArray(must) && (!Array.isArray(has) || has.length !== must.length))
    return `${path} is ${JSON.stringify(has)}`;
  for (const [key, value] of Object.entries(must)) {
    const found = lacks(value, (has as Record<string, unknown> | null)?.[key], `${path}.${key}`);
    if (found) return found;
  }
  return null;
}

function unmet(must: Must, expect: Expect, states: Required<State>[]): string | null {
  const now = states.at(-1)!;
  if (!must.error && expect.error) return `refused: ${JSON.stringify(expect.error)}`;
  if (must.like !== undefined) {
    const found = firstDifference(visible(states[must.like + 1]!), visible(now));
    if (found) return `not like step ${must.like}: ${found}`;
  }
  if (must.because && !expect.error?.message?.endsWith(`: ${must.because}`))
    return `refused with ${JSON.stringify(expect.error?.message)}`;
  const rows = Object.fromEntries(
    Object.keys(must.rows ?? {}).map((table) => [
      table,
      Object.fromEntries(now[table as Table].map((row) => [keyOf(table as Table, row), row])),
    ]),
  );
  return (
    lacks(must.error, expect.error, "error") ??
    lacks(must.output, must.output === undefined ? undefined : expect.output, "output") ??
    lacks(must.rows ?? {}, rows, "rows")
  );
}

export async function record(
  script: Omit<Script, "steps"> & { steps: Checked[] },
  seed: Seed | null,
): Promise<Recording> {
  const mode = script.mode ?? "local";
  const host = memoryHost(mode);
  if (seed) await load(host, seed.state);
  const player = await createPlayer(host);
  const steps = [];
  const states = [await player.state()];
  for (const [step, { must, ...written }] of script.steps.entries()) {
    const action = JSON.parse(JSON.stringify(written)) as Action;
    const expect = await player.step(action);
    steps.push({ ...action, expect });
    states.push(await player.state());
    const wrong = must ? unmet(must, expect, states) : null;
    if (wrong) throw new Error(`"${script.name}", step ${step}: ${wrong}`);
  }
  return {
    name: script.name,
    ...(script.about ? { about: script.about } : {}),
    mode,
    seed: seed?.name ?? null,
    steps,
  };
}

// Every recording as the core of today makes it, by the name of its file.
export async function recordSuite(): Promise<Suite> {
  const made = await workspaceSeed();
  const { seed } = made;
  const recordings = new Map<string, Recording>();
  const run = (operation: string, input: unknown): Action => ({ do: "execute", operation, input });

  for (const [id, trial] of Object.entries(operationTrials(made))) {
    const op = operations[id as OperationId] as AnyOperation;
    const undone: Action[] = op.undo === "inverse" ? [{ do: "undo" }, { do: "redo" }] : [];
    const before = (trial.before ?? []).map((c): Action => ({ do: "execute", ...c }));
    const takes = trial.takes.flatMap((input) => [run(id, input), ...undone]);
    const script: Script = { name: id, mode: "hosted", steps: [...before, ...takes] };
    recordings.set(`operations/${id}`, await record(script, seed));
    const refused = [
      ...before,
      ...(trial.refuses ?? []).map((input) => run(id, input)),
      ...impliedRefusals(op, trial.takes[0] as Record<string, unknown>),
    ];
    recordings.set(
      `refusals/${id}`,
      await record({ name: `${id}: refused`, steps: refused }, seed),
    );
  }
  for (const story of [...stories(made.ids), ...regressions(made.ids)]) {
    const file = `stories/${fileOf(story.name)}`;
    if (recordings.has(file)) throw new Error(`Two recordings are called ${file}`);
    recordings.set(file, await record(story, story.seed === null ? null : seed));
  }
  for (const finding of findings(made.ids))
    recordings.set(`found/${finding.name}`, await record(finding, seed));
  return { seeds: [seed], recordings };
}
