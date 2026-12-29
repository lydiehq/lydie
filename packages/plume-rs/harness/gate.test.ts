// `bun run test:gate`: every planted bug is one the comparison finds. Slow, so not in `test`.
// `PLUME_GATE_PART=1/2` takes every other bug of the binding, from the first; 2/2 the rest.
import { expect, test } from "bun:test";

import { findMutants } from "./gate";
import { findPlumeMutants } from "./gate-plume";
import { findSharedMutants, sharedPlume } from "./gate-shared";
import { findYjsMutants } from "./gate-yjs";
import { sharedMutants } from "./mutants-shared";
import { mixSeed } from "./random";
import { judgeRoom, roomOf } from "./rooms";

type Found = { name: string; cases: number | null };
type Look = (
  most: number,
  tell: (found: Found) => void,
  // Those looked for a second time, with another seed.
  missed: string[] | undefined,
  until: number,
) => Promise<Found[]>;

// Told one by one, so that a run that is cut off has said which were found. When its minutes are over it fails with
// the names that are left: a bug that is not found by then is planted in what nothing reaches, or the cases lack it.
async function findAll(where: string, minutes: number, [first, longer]: number[], look: Look) {
  const until = performance.now() + minutes * 60_000;
  const tell =
    (otherwise: string) =>
    ({ name, cases }: Found) =>
      console.log(cases === null ? `${otherwise}: ${name}` : `found in ${cases} cases: ${name}`);
  const missing = (found: Found[]) =>
    found.filter(({ cases }) => cases === null).map(({ name }) => name);
  const found = await look(first!, tell("not found yet"), undefined, until);
  expect(found.length).toBeGreaterThan(0);
  const missed = missing(found);
  console.log(`${found.length} planted in ${where}, ${missed.length} looked for longer`);
  const again = missed.length ? await look(longer!, tell("NOT FOUND"), missed, until) : [];
  expect(again.length).toBe(missed.length);
  if (performance.now() > until) console.log(`The ${minutes} minutes for ${where} are over`);
  expect(missing(again)).toEqual([]);
}

function partOf<T>(all: readonly T[]): T[] {
  const [part = 0, parts = 0] = (process.env.PLUME_GATE_PART || "1/1").split("/").map(Number);
  if (!(part >= 1 && part <= parts)) throw new Error("PLUME_GATE_PART is no part, as 1/2 is");
  return all.filter((_, index) => index % parts === part - 1);
}

test("the harness finds every planted bug", async () => {
  await findAll("ProseMirror", 6, [30_000, 60_000], async (most, tell, names, until) => {
    const own = ({ name, cases, mismatch }: Awaited<ReturnType<typeof findMutants>>[number]) => ({
      name,
      cases: mismatch ? cases : null,
    });
    // Half of the cases are sessions: what only a rare session shows is looked for in those alone.
    const only = names ? { kind: "session" as const, names } : {};
    const found = await findMutants(1, most, (each) => tell(own(each)), { ...only, until });
    const all = found.map(own);
    all.filter(({ cases }) => cases === null).forEach(tell);
    return all;
  });
}, 480_000);

test("the harness finds every bug planted in Plume", async () => {
  await findAll("Plume", 18, [10_000, 60_000], (most, tell, names, until) =>
    findPlumeMutants(names ? 2 : 1, most, tell, names, until),
  );
}, 1_200_000);

test("the harness finds every bug planted in Yjs", async () => {
  await findAll("Yjs", 6, [10_000, 60_000], (most, tell, names, until) =>
    findYjsMutants(names ? 2 : 1, most, tell, names, until),
  );
}, 480_000);

test("the harness finds every bug planted in the Yjs binding", async () => {
  console.warn = () => {};
  const own = partOf(sharedMutants).map(([name]) => name);
  expect(own.length).toBeGreaterThan(0);
  await findAll("the binding", 15, [5_000, 20_000], (most, tell, names, until) =>
    findSharedMutants(names ? 2 : 1, most, tell, names ?? own, until),
  );
}, 1_020_000);

// With the bug in both engines there is no difference between them to find.
test("a room says by itself that its people have not one page", async () => {
  console.warn = () => {};
  const name = "page: what is appended to a change from it is not written";
  const [, edits] = sharedMutants.find(([own]) => own === name)!;
  const plume = await sharedPlume(name, edits);
  let found = 0;
  for (let i = 0; i < 3000 && found < 3; i++)
    if (judgeRoom({ plume, native: plume }, roomOf(mixSeed(1, i))).fault) found++;
  expect(found).toBe(3);
}, 300_000);
