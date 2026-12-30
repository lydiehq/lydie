// A recording: a store as it starts, what happens step by step, and what a screen shows and asks for
// after each. README.md, "Recordings", says how one is replayed.
import type { Personal } from "./collection/choices.ts";
import { applyPatches, diff } from "./patch.ts";
import type { Patch } from "./patch.ts";
import type { Screen } from "./screen.ts";

// An operation, or `sync`: a row as sync brings it, `{ table, id, set }`. `repeat`: so many times, with {n} in its texts counting from 1 and {nnnn} the same in four digits.
export type SeedStep = { operation: string; input: unknown; repeat?: number };

// What the harness can keep from coming, or make fail, until `release`.
export type Gate = "definition" | "pages" | "writes" | "server";

export type Step =
  | { do: "dispatch"; action: unknown }
  // Someone else writes to the store.
  | { do: "change"; operation: string; input: unknown }
  // Who looks, on which day, and what they may do: the fields that are others.
  | { do: "context"; set: Record<string, unknown> }
  // A sheet over a collection changes how this person sees one of its views; null: as everyone does.
  | { do: "arrange"; view: string; patch: Personal | null }
  | { do: "wait"; ms: number }
  | { do: "hold"; what: Gate }
  | { do: "fail"; what: Gate; message: string }
  | { do: "release" };

export type Script = {
  name: string;
  about: string;
  screen: string;
  // What the screen is opened with.
  open: string;
  context: Record<string, unknown>;
  // What this device remembers: the pages and sections that are open or closed, the pages opened.
  kept?: Record<string, unknown>;
  // What the server answers, where a screen asks it: `search`, hits by the words.
  server?: Record<string, unknown>;
  seed: SeedStep[];
  // Before the screen is opened.
  before?: Step[];
  steps: Step[];
};

export type Recording = Omit<Script, "steps"> & {
  version: number;
  start: { state: unknown; effects: unknown[] };
  // `patches`: from the State before the step to the one after it.
  steps: (Step & { expect: { patches: Patch[]; effects: unknown[] } })[];
};

export type Harness = {
  screen: Screen<unknown, never, unknown>;
  // Every step but `dispatch`.
  act(step: Exclude<Step, { do: "dispatch" }>): Promise<void>;
  // Resolves when nothing is on its way that is not held.
  quiet(): Promise<void>;
  close(): Promise<void>;
};

export type OpenHarness = (script: Omit<Script, "steps">) => Promise<Harness>;

type Moment = { state: unknown; effects: unknown[] };

async function* run(script: Script, open: OpenHarness): AsyncGenerator<Moment> {
  const harness = await open(script);
  const { screen } = harness;
  let effects: unknown[] = [];
  const moment = async (): Promise<Moment> => {
    await harness.quiet();
    const now = { state: JSON.parse(JSON.stringify(screen.state)) as unknown, effects };
    effects = [];
    return now;
  };
  const offs = [
    screen.onEffect((effect) => void effects.push(effect)),
    screen.subscribe(() => void screen.state),
  ];
  try {
    yield await moment();
    for (const step of script.steps) {
      if (step.do === "dispatch") screen.dispatch(step.action as never);
      else await harness.act(step);
      yield await moment();
    }
  } finally {
    for (const off of offs) off();
    screen.close();
    await harness.close();
  }
}

export async function record(
  script: Script,
  version: number,
  open: OpenHarness,
  // Every State in turn, the first one too.
  onState: (state: unknown) => void = () => {},
): Promise<Recording> {
  const { steps, ...rest } = script;
  let start: Moment | null = null;
  let before: unknown;
  const recorded: Recording["steps"] = [];
  for await (const moment of run(script, open)) {
    onState(moment.state);
    if (start)
      recorded.push({
        ...steps[recorded.length]!,
        expect: { patches: diff(before, moment.state), effects: moment.effects },
      });
    else start = moment;
    before = moment.state;
  }
  return { ...rest, version, start: start!, steps: recorded };
}

export type Mismatch = { step: number; what: "state" | "effects"; patches: Patch[]; got: unknown };

// What a driver shows otherwise than recorded; `step` -1 is the start.
export async function replay(recording: Recording, open: OpenHarness): Promise<Mismatch[]> {
  const found: Mismatch[] = [];
  let expected = recording.start.state;
  let step = -1;
  for await (const { state, effects } of run(recording, open)) {
    const { effects: asked } = step === -1 ? recording.start : recording.steps[step]!.expect;
    if (step >= 0) expected = applyPatches(expected, recording.steps[step]!.expect.patches);
    const patches = diff(expected, state);
    if (patches.length > 0) found.push({ step, what: "state", patches, got: state });
    if (JSON.stringify(effects) !== JSON.stringify(asked))
      found.push({ step, what: "effects", patches: diff(asked, effects), got: effects });
    step++;
  }
  return found;
}
