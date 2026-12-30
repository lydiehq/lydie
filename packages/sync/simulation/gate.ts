// bun simulation/gate.ts [seconds each] [part of a name]: plants each bug of mutants.ts and says what finds it:
// the plans of found/, and random ones. Exits 1 when one breaks nothing it should.
import { join } from "node:path";

import { FACTS, KINDS } from "./facts.ts";
import type { Kind } from "./facts.ts";
import { KNOWN } from "./known.ts";
import { mutants } from "./mutants.ts";

type Played = { kinds: string[] };
const seconds = Number(process.argv[2] ?? 40);
const only = process.argv[3] ?? "";
let missed = 0;

const run = (...args: string[]) =>
  Bun.spawnSync([process.execPath, join(import.meta.dir, "cli.ts"), ...args]);

for (const [name, { fact }] of Object.entries(mutants).filter(([name]) => name.includes(only))) {
  const isFact = (kind: string) => KINDS[kind as Kind] === fact;
  const found = run("--found", "--plant", name);
  if (found.exitCode !== 0) throw new Error(`${name}: ${found.stderr}`);
  const plans = found.stdout
    .toString()
    .trim()
    .split("\n")
    .map((line) => JSON.parse(line) as Played & { name: string; otherwise: Played })
    // A known plan goes wrong without a planted bug too.
    .filter(({ name, kinds, otherwise }) => (KNOWN[name] ? otherwise.kinds : kinds).some(isFact));
  const kinds = Object.keys(KINDS).filter(isFact).join(",");
  const hunt = run(
    "--minutes",
    String(seconds / 60),
    "--plant",
    name,
    "--until",
    kinds,
    "--no-shrink",
  );
  const seed = /^found (.+) at seed (\d+)$/m.exec(hunt.stdout.toString());
  if (plans.length === 0 && !seed) missed++;
  console.log(
    `${plans.length > 0 || seed ? "ok    " : "MISSED"} ${name}: ${plans.length} plan(s)${seed ? `, seed ${seed[2]} (${seed[1]})` : ", no seed"}`,
  );
}
console.log(
  missed === 0 ? `Each breaks its fact, of ${Object.keys(FACTS).length} facts` : `${missed} missed`,
);
process.exit(missed === 0 ? 0 : 1);
