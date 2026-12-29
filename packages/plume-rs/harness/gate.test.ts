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

// As each is found: a run that is cut off has said which were.
const tell = ({ name, cases }: { name: string; cases: number | null }) =>
  console.log(cases === null ? `not found yet: ${name}` : `found in ${cases} cases: ${name}`);

function partOf<T>(all: readonly T[]): T[] {
  const [part = 0, parts = 0] = (process.env.PLUME_GATE_PART || "1/1").split("/").map(Number);
  if (!(part >= 1 && part <= parts)) throw new Error("PLUME_GATE_PART is no part, as 1/2 is");
  return all.filter((_, index) => index % parts === part - 1);
}

test("the harness finds every planted bug", async () => {
  const found = await findMutants(1, 30_000, tell);
  expect(found.length).toBeGreaterThan(0);
  const missed = found.filter(({ mismatch }) => !mismatch).map(({ name }) => name);
  // Half of the cases are sessions: what only a rare session shows is looked for in those alone.
  const again = missed.length
    ? await findMutants(1, 60_000, tell, { kind: "session", names: missed })
    : [];
  console.log(`${found.length} planted in ProseMirror, ${missed.length} looked for longer`);
  expect(again.filter(({ mismatch }) => !mismatch).map(({ name }) => name)).toEqual([]);
}, 900_000);

test("the harness finds every bug planted in Plume", async () => {
  const found = await findPlumeMutants(1, 10_000, tell);
  expect(found.length).toBeGreaterThan(0);
  const missed = found.filter(({ cases }) => cases === null).map(({ name }) => name);
  console.log(`${found.length} planted in Plume, ${missed.length} looked for longer`);
  const again = missed.length ? await findPlumeMutants(2, 60_000, tell, missed) : [];
  expect(again.length).toBe(missed.length);
  expect(again.filter(({ cases }) => cases === null).map(({ name }) => name)).toEqual([]);
}, 1_800_000);

test("the harness finds every bug planted in Yjs", async () => {
  const found = await findYjsMutants(1, 10_000, tell);
  expect(found.length).toBeGreaterThan(0);
  const missed = found.filter(({ cases }) => cases === null).map(({ name }) => name);
  console.log(`${found.length} planted in Yjs, ${missed.length} looked for longer`);
  const again = missed.length ? await findYjsMutants(2, 60_000, tell, missed) : [];
  expect(again.length).toBe(missed.length);
  expect(again.filter(({ cases }) => cases === null).map(({ name }) => name)).toEqual([]);
}, 1_800_000);

test("the harness finds every bug planted in the Yjs binding", async () => {
  console.warn = () => {};
  const names = partOf(sharedMutants).map(([name]) => name);
  const found = await findSharedMutants(1, 5_000, tell, names);
  expect(names.length).toBeGreaterThan(0);
  expect(found.length).toBe(names.length);
  const missed = found.filter(({ cases }) => cases === null).map(({ name }) => name);
  console.log(`${found.length} planted in the binding, ${missed.length} looked for longer`);
  const again = missed.length ? await findSharedMutants(2, 30_000, tell, missed) : [];
  expect(again.length).toBe(missed.length);
  expect(again.filter(({ cases }) => cases === null).map(({ name }) => name)).toEqual([]);
}, 1_800_000);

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
