// Random play for the screens (model-based testing): legal and illegal Actions, other devices, slow and
// failing stores, held to the rules in play.ts. What breaks one is cut down to the steps it needs and kept
// under found/, which screens.test.ts plays again.
//
//   bun run screens:fuzz [screen] [--runs 200] [--seed 1] [--keep]     --keep writes what is found
import { mkdirSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";

import type { SeedStep, Step } from "@lydie/contract/screens";

import { mixSeed, Random } from "../../../packages/runtime/conformance/fuzz/random.ts";
import { contracts } from "../contracts.ts";
import { scripts } from "../recordings.ts";
import { WORKSPACE } from "../written.ts";
import { elsewhere, otherwise } from "./elsewhere.ts";
import { play } from "./play.ts";
import type { Broken, Ending, Situation, World } from "./play.ts";

export const FOUND = join(import.meta.dir, "../found");

export type Found = World & {
  steps: Step[];
  ending: Ending;
  broke: Omit<Broken, "step">;
  // Why it is still so: a bug that is not the screens' to fix.
  known?: string;
};

// The live query of a level (`firstChildren` in @lydie/store) can miss that a page has left it, since its
// guard adds up the counters of the pages that are in it now. See found/, `known`.
const isKnown = ({ rule, detail }: Omit<Broken, "step">) =>
  rule === "restless" && /did not come to rest: children /.test(detail);
// A hosted trash asks for the access of each page in it on its own: the store has no question for many.
const GROWS = new Set(["trash hosted"]);

const GATES = ["definition", "pages", "writes", "server"] as const;

// The recordings' scripts are where the screens start from.
function worldsOf(screen: string): World[] {
  return scripts
    .filter((script) => script.screen === screen)
    .map((script) => {
      const { name, about, open, context, kept, server, seed } = script;
      return {
        name,
        about,
        screen,
        open,
        context,
        ...(kept ? { kept } : {}),
        ...(server ? { server } : {}),
        seed,
      };
    });
}

// What a script is about: a view of the collection, or something slow.
const leadOf = ({ screen, name }: World): Step | undefined =>
  scripts
    .find((script) => script.screen === screen && script.name === name)
    ?.steps.find(
      (step) =>
        step.do === "hold" ||
        (step.do === "dispatch" && (step.action as { type: string }).type === "openView"),
    );

// Now and then the store is slow or out of order before the screen is there.
function opening(random: Random, world: World): World {
  if (!random.chance(0.2)) return world;
  const what = random.pick(GATES);
  const message = "Broken first";
  return {
    ...world,
    before: [random.chance(0.5) ? { do: "hold", what } : { do: "fail", what, message }],
  };
}

function chooser(random: Random, world: World, most: number) {
  let made = 0;
  const lead = leadOf(world);
  return async ({ offered, refused, gate, watch }: Situation): Promise<Step | null> => {
    if (made++ >= most) return null;
    if (made === 1 && lead) return lead;
    const action = (from: readonly { type: string }[]): Step | null => {
      if (from.length === 0) return null;
      // By type first, or a long list would be all that is pressed.
      const type = random.pick([...new Set(from.map((each) => each.type))]);
      return { do: "dispatch", action: random.pick(from.filter((each) => each.type === type)) };
    };
    const kind = random.weighted([
      [58, "offered"],
      [10, "refused"],
      [14, "elsewhere"],
      [4, "context"],
      [8, "gate"],
      [6, "wait"],
    ] as const);
    const step = {
      offered: () => action(offered.map((offer) => offer.action)),
      refused: () => action(refused),
      elsewhere: () => elsewhere(random, watch, world, made + 1000),
      context: () => otherwise(random, world),
      gate: (): Step =>
        gate
          ? { do: "release" }
          : random.chance(0.5)
            ? { do: "hold", what: random.pick(GATES) }
            : { do: "fail", what: random.pick(GATES), message: `Broken ${made}` },
      wait: (): Step => ({ do: "wait", ms: random.pick([200, 1500]) }),
    }[kind];
    return (await step()) ?? { do: "wait", ms: 100 };
  };
}

async function replay(world: World, steps: readonly Step[], ending: Ending) {
  let i = 0;
  // A step the store refuses is passed over.
  return play(world, () => steps[i++] ?? null, ending);
}
export async function stillBroken({
  steps,
  ending,
  broke: _,
  known: __,
  ...world
}: Found): Promise<Broken | null> {
  return (await replay(world, steps, ending)).broken;
}

// The same rule broken with as little as it takes, of the steps and then of what was there before.
async function shrink(world: World, steps: Step[], ending: Ending, broken: Broken): Promise<Found> {
  const breaks = async (from: World, some: readonly Step[]) => {
    try {
      const now = (await replay(from, some, ending)).broken;
      return now?.rule === broken.rule;
    } catch {
      return false;
    }
  };
  async function fewer<T>(list: readonly T[], test: (some: readonly T[]) => Promise<boolean>) {
    let left = [...list];
    for (
      let size = Math.ceil(left.length / 2);
      size >= 1;
      size = size === 1 ? 0 : Math.ceil(size / 2)
    )
      for (let at = 0; at < left.length;) {
        const some = [...left.slice(0, at), ...left.slice(at + size)];
        if (await test(some)) left = some;
        else at += size;
      }
    return left;
  }
  const kept = await fewer(steps.slice(0, broken.step + 1), (some) => breaks(world, some));
  const seed = await fewer<SeedStep>(world.seed, (some) =>
    breaks({ ...world, seed: [...some] }, kept),
  );
  const small = { ...world, seed };
  const { rule, detail } = (await replay(small, kept, ending)).broken ?? broken;
  return { ...small, steps: kept, ending, broke: { rule, detail } };
}

export type Run = { runs: number; found: Found[]; taken: Map<string, Set<string>> };

export async function fuzz(options: {
  screens?: readonly string[];
  runs: number;
  seed: number;
  length?: number;
  // Stops at the first of a screen, as it was found.
  first?: boolean;
  onFound?: (found: Found) => void;
}): Promise<Run> {
  const { runs, seed, length = 14, first = false, onFound } = options;
  const found: Found[] = [];
  const taken = new Map<string, Set<string>>();
  for (const [at, screen] of (options.screens ?? contracts.map(({ name }) => name)).entries()) {
    const worlds = worldsOf(screen);
    const did = new Set<string>();
    taken.set(screen, did);
    const known = new Set<string>();
    for (let run = 0; run < runs; run++) {
      const random = new Random(mixSeed(seed * 1000 + at, run));
      const world = opening(random, worlds[run % worlds.length]!);
      const ending: Ending = random.chance(0.35) ? "close" : "rest";
      const played = await play(world, chooser(random, world, length), ending);
      for (const type of played.taken) did.add(type);
      if (!played.broken || isKnown(played.broken)) continue;
      const last = played.steps[played.broken.step];
      const about =
        last?.do === "dispatch" ? (last.action as { type: string }).type : (last?.do ?? "end");
      const kind = `${played.broken.rule} ${about}`;
      if (known.has(kind)) continue;
      known.add(kind);
      const { rule, detail } = played.broken;
      const small = first
        ? { ...world, steps: played.steps, ending, broke: { rule, detail } }
        : await shrink(world, played.steps, ending, played.broken);
      found.push(small);
      onFound?.(small);
      if (first) break;
    }
  }
  return { runs, found, taken };
}

const EXTRA = 120;
const extraId = "00000000-0000-7000-c000-00000000{nnnn}";

// The same workspace with much more in it, none of it where the steps go.
function grown(world: World): World {
  const databases = world.seed.filter(({ operation }) => operation === "database.create");
  const extra: SeedStep[] = [
    {
      operation: "doc.create",
      input: { workspaceId: WORKSPACE, id: extraId, title: "Extra {n}" },
      repeat: EXTRA,
    },
    ...databases.map(({ input }, i) => ({
      operation: "database.createRow",
      input: {
        databaseId: (input as { id: string }).id,
        id: extraId.replace("c000", `c00${i + 1}`),
        title: "Extra row {n}",
      },
      repeat: EXTRA,
    })),
  ];
  if (world.screen === "trash")
    extra.push({ operation: "doc.delete", input: { id: extraId }, repeat: EXTRA });
  return { ...world, seed: [...world.seed, ...extra] };
}

// Steps that ask the store more in a workspace with more in it.
export async function growing(screen: string, seed: number, runs = 2): Promise<string[]> {
  const wrong: string[] = [];
  const worlds = worldsOf(screen);
  for (let run = 0; run < runs; run++) {
    const random = new Random(mixSeed(seed + 77, run));
    const world = worlds[run % worlds.length]!;
    const small = await play(world, chooser(random, world, 10));
    const big = await replay(grown(world), small.steps, "rest");
    for (const [i, asked] of big.asked.entries()) {
      const before = small.asked[i] ?? 0;
      if (asked > before + 6 && !GROWS.has(`${screen} ${world.name}`))
        wrong.push(
          `${screen} ${world.name}: ${JSON.stringify(small.steps[i]).slice(0, 160)} asks ${before} times, ${asked} with more pages`,
        );
    }
  }
  return wrong;
}

export const readFound = (): Found[] =>
  readdirSync(FOUND)
    .filter((name) => name.endsWith(".json"))
    .map((name) => JSON.parse(readFileSync(join(FOUND, name), "utf8")) as Found);

if (import.meta.main) {
  const args = process.argv.slice(2);
  const value = (name: string, or: number) => {
    const at = args.indexOf(`--${name}`);
    return at < 0 ? or : Number(args[at + 1]);
  };
  const screens = args.filter(
    (arg, i) => !arg.startsWith("--") && !args[i - 1]?.match(/^--(runs|seed|length)$/),
  );
  const runs = value("runs", 100);
  const { found, taken } = await fuzz({
    ...(screens.length > 0 ? { screens } : {}),
    runs,
    seed: value("seed", 1),
    length: value("length", 14),
    first: args.includes("--first"),
    onFound({ screen, name, broke, steps, ending }) {
      console.log(`\n${screen} (${name}, ${ending}): ${broke.rule}: ${broke.detail}`);
      for (const step of steps) console.log(`  ${JSON.stringify(step).slice(0, 220)}`);
    },
  });
  for (const [screen, did] of taken) {
    const all = (
      contracts.find(({ name }) => name === screen)!.action as unknown as {
        options: { shape: { type: { value: string } } }[];
      }
    ).options.map((option) => option.shape.type.value);
    const never = all.filter((type) => !did.has(type));
    if (never.length > 0) console.log(`${screen}: never taken: ${never.join(", ")}`);
  }
  if (args.includes("--keep")) {
    mkdirSync(FOUND, { recursive: true });
    for (const [i, each] of found.entries())
      writeFileSync(
        join(FOUND, `${each.screen}-${each.broke.rule.replaceAll(" ", "-")}-${i + 1}.json`),
        `${JSON.stringify(each, null, 1)}\n`,
      );
  }
  console.log(`\n${runs} runs of each screen, ${found.length} found`);
  process.exit(found.length > 0 ? 1 : 0);
}
