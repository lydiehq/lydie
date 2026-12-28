// `bun harness/gate-yjs.ts [seed]`: how many sessions each bug planted in Yjs takes to find.
import { yjsMutants } from "./mutants-yjs";
import { mixSeed } from "./random";
import { jsYjs, loadYjs } from "./yjs";
import { compareYjs, yjsCase } from "./yjs-cases";

export type Found = { name: string; cases: number | null };

export async function findYjsMutants(
  seed: number,
  most: number,
  tell: (found: Found) => void = () => {},
): Promise<Found[]> {
  const reference = jsYjs("yjs", await loadYjs());
  const found: Found[] = [];
  for (const [name, edit] of yjsMutants) {
    const mutant = jsYjs(name, await loadYjs([edit]));
    let cases: number | null = null;
    for (let i = 0; i < most && cases === null; i++)
      if (compareYjs(reference, [mutant], yjsCase(mixSeed(seed, i)))) cases = i + 1;
    found.push({ name, cases });
    tell({ name, cases });
  }
  return found;
}

if (import.meta.main) {
  const all = await findYjsMutants(Number(process.argv[2] ?? 1), 10_000, (found) =>
    console.log(`${found.cases ?? "NOT FOUND"}\t${found.name}`),
  );
  const missed = all.filter(({ cases }) => cases === null).length;
  console.log(`${all.length - missed} of ${all.length} found`);
  process.exit(missed || !all.length ? 1 : 0);
}
