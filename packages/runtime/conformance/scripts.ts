import { operations } from "@lydie/contract";
import type { AnyOperation, OperationId } from "@lydie/contract";

import { findings } from "./findings.ts";
import { load, memoryHost } from "./host.ts";
import { operationTrials } from "./operations.ts";
import { createPlayer } from "./play.ts";
import type { Action, Recording, Seed } from "./recording.ts";
import { impliedRefusals } from "./refusals.ts";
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

export async function record(script: Script, seed: Seed | null): Promise<Recording> {
  const mode = script.mode ?? "local";
  const host = memoryHost(mode);
  if (seed) await load(host, seed.state);
  const player = await createPlayer(host);
  const steps = [];
  for (const written of script.steps) {
    const action = JSON.parse(JSON.stringify(written)) as Action;
    steps.push({ ...action, expect: await player.step(action) });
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
    const before = (trial.before ?? []).map((c) => run(c.operation, c.input));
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
  for (const story of stories(made.ids)) {
    const file = `stories/${fileOf(story.name)}`;
    if (recordings.has(file)) throw new Error(`Two recordings are called ${file}`);
    recordings.set(file, await record(story, story.seed === null ? null : seed));
  }
  for (const finding of findings(made.ids))
    recordings.set(`found/${finding.name}`, await record(finding, seed));
  return { seeds: [seed], recordings };
}
