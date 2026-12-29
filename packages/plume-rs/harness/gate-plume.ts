// `bun harness/gate-plume.ts [seed]`: how many cases each bug planted in Plume takes to find.
import { definitionCase, problemsOf } from "./definitions";
import { intentCase } from "./generate-intents";
import { compareHTML, htmlCase, jsHTML } from "./html";
import { jsPlume, runPair } from "./intents";
import { clipboard, loading, working } from "./mutants-plume";
import { loadPlume } from "./plume";
import { mixSeed } from "./random";

export type Found = { name: string; step: string; cases: number | null };

export async function findPlumeMutants(
  seed: number,
  most: number,
  tell: (found: Found) => void = () => {},
  only?: readonly string[],
  until = Infinity,
): Promise<Found[]> {
  const wanted = ([name]: readonly [string, ...unknown[]]) => !only || only.includes(name);
  const found: Found[] = [];
  const plume = await loadPlume();
  const first = async (name: string, step: string, differs: (seed: number) => boolean) => {
    let cases: number | null = null;
    for (let i = 0; i < most && cases === null && performance.now() < until; i++)
      if (differs(mixSeed(seed, i))) cases = i + 1;
    found.push({ name, step, cases });
    tell({ name, step, cases });
  };
  for (const [name, edit] of loading.filter(wanted)) {
    const mutant = await loadPlume([edit]);
    await first(name, "loader", (current) => {
      const text = definitionCase(current);
      return JSON.stringify(problemsOf(plume, text)) !== JSON.stringify(problemsOf(mutant, text));
    });
  }
  for (const [name, edit] of clipboard.filter(wanted)) {
    const mutant = jsHTML(await loadPlume([edit]));
    const own = jsHTML(plume);
    await first(name, "html", (current) => compareHTML(own, mutant, htmlCase(current)) !== null);
  }
  const reference = jsPlume("plume", plume);
  for (const [step, mutants] of Object.entries(working))
    for (const [name, edit] of mutants.filter(wanted)) {
      const mutant = jsPlume(name, await loadPlume([edit]));
      await first(name, step, (current) => {
        const { difference } = runPair(reference, mutant, intentCase(current));
        return difference !== null;
      });
    }
  return found;
}

if (import.meta.main) {
  const all = await findPlumeMutants(Number(process.argv[2] ?? 1), 10_000, (found) =>
    console.log(`${found.cases ?? "NOT FOUND"}\t${found.step}\t${found.name}`),
  );
  const missed = all.filter(({ cases }) => cases === null).length;
  console.log(`${all.length - missed} of ${all.length} found`);
  process.exit(missed || !all.length ? 1 : 0);
}
