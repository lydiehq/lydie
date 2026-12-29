// `bun harness/gate-shared.ts [seed] [cases]`: how many cases each bug planted in the Yjs binding takes to find.
import { failingCase, heldCase, sharedCase } from "./generate-shared";
import { jsPlume, runPair } from "./intents";
import type { PlumeReference } from "./intents";
import { sharedMutants } from "./mutants-shared";
import { loadPlume } from "./plume";
import { mixSeed } from "./random";
import type { SharedEdits } from "./shared-modules";

export type Found = { name: string; cases: number | null };

export const sharedPlume = async (name: string, edits: SharedEdits = {}): Promise<PlumeReference> =>
  jsPlume(
    name,
    await loadPlume(edits.plume, [], edits),
    await loadPlume(edits.plume, [], { ...edits, unguarded: true }),
  );

export async function findSharedMutants(
  seed: number,
  most: number,
  tell: (found: Found) => void = () => {},
  only?: readonly string[],
  until = Infinity,
): Promise<Found[]> {
  const reference = await sharedPlume("plume");
  const found: Found[] = [];
  for (const [name, edits] of sharedMutants.filter(([name]) => !only || only.includes(name))) {
    const mutant = await sharedPlume(name, edits);
    let cases: number | null = null;
    const isError = name.startsWith("error: ");
    for (let i = 0; i < most && cases === null && performance.now() < until; i++) {
      const make = isError ? failingCase : i % 2 ? heldCase : sharedCase;
      if (runPair(reference, mutant, make(mixSeed(seed, i))).difference) cases = i + 1;
    }
    found.push({ name, cases });
    tell({ name, cases });
  }
  return found;
}

if (import.meta.main) {
  console.warn = () => {};
  const [seed = "1", most = "10000"] = process.argv.slice(2);
  const all = await findSharedMutants(Number(seed), Number(most), (found) =>
    console.log(`${found.cases ?? "NOT FOUND"}\t${found.name}`),
  );
  const missed = all.filter(({ cases }) => cases === null).length;
  console.log(`${all.length - missed} of ${all.length} found`);
  process.exit(missed || !all.length ? 1 : 0);
}
