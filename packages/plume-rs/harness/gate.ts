// `bun harness/gate.ts [seed] [cases]`: plants each bug of mutants.ts in a copy of ProseMirror and counts
// the cases the harness needs to find it.
import { compareCase, firstMismatch, shrink } from "./compare";
import type { Mismatch } from "./compare";
import { jsEngine, prosemirror, runCase } from "./engine";
import type { Engine, Input } from "./engine";
import { generateCase } from "./generate";
import type { Kind } from "./generate";
import { loadModules } from "./modules";
import { mutants } from "./mutants";
import { mixSeed } from "./random";
import type { Json } from "./runner";

export type Found = { name: string; cases: number; operations: number; mismatch: Mismatch | null };

export async function findMutants(
  seed: number,
  limit: number,
  onFound?: (found: Found, engine: Engine, schema: Json, input: Input) => void,
  {
    kind = "any",
    names = Object.keys(mutants),
    until = Infinity,
  }: { kind?: Kind; names?: string[]; until?: number } = {},
): Promise<Found[]> {
  const open = await Promise.all(
    names.map(async (name) => jsEngine(name, await loadModules(mutants[name]!))),
  );
  const found: Found[] = [];
  let operations = 0;
  for (let i = 0; i < limit && open.length && performance.now() < until; i++) {
    const { schema, input, expected } = generateCase(mixSeed(seed, i), 8, kind);
    const parsed = JSON.parse(input) as Input;
    operations += parsed.ops.length;
    for (const engine of [...open]) {
      const mismatch = firstMismatch(parsed.ops, expected, runCase(engine, schema, input));
      if (!mismatch) continue;
      open.splice(open.indexOf(engine), 1);
      found.push({ name: engine.name, cases: i + 1, operations, mismatch });
      onFound?.(found[found.length - 1]!, engine, JSON.parse(schema) as Json, parsed);
    }
  }
  for (const { name } of open) found.push({ name, cases: limit, operations, mismatch: null });
  return found;
}

if (import.meta.main) {
  const reference = jsEngine("prosemirror", prosemirror);
  const seed = Number(process.argv[2] ?? 1);
  const results = await findMutants(
    seed,
    Number(process.argv[3] ?? 50_000),
    (found, engine, schema, input) => {
      const small = shrink(reference, engine, { schema, ...input }, 1500);
      const { op } = compareCase(reference, engine, small)!;
      const size = JSON.stringify({ doc: small.doc, ops: small.ops }).length;
      console.log(
        `${String(found.cases).padStart(6)} cases ${String(found.operations).padStart(7)} operations  ` +
          `${found.name}  [${op}, shrunk to ${size} bytes]`,
      );
    },
  );
  const missed = results.filter(({ mismatch }) => !mismatch);
  console.log(`${results.length - missed.length} of ${results.length} planted bugs found`);
  for (const { name } of missed) console.log(`MISSED ${name}`);
  process.exit(missed.length || !results.length ? 1 : 0);
}
