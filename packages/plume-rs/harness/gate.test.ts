// `bun run test:gate`: every planted bug is one the comparison finds. Slow, so not in `test`.
import { expect, test } from "bun:test";

import { findMutants } from "./gate";
import { findPlumeMutants } from "./gate-plume";
import { findSharedMutants } from "./gate-shared";
import { findYjsMutants } from "./gate-yjs";

test("the harness finds every planted bug", async () => {
  const found = await findMutants(1, 30_000);
  expect(found.length).toBeGreaterThan(0);
  const missed = found.filter(({ mismatch }) => !mismatch).map(({ name }) => name);
  // Half of the cases are sessions: what only a rare session shows is looked for in those alone.
  const again = missed.length
    ? await findMutants(1, 60_000, undefined, { kind: "session", names: missed })
    : [];
  console.log(`${found.length} planted in ProseMirror, ${missed.length} looked for longer`);
  expect(again.filter(({ mismatch }) => !mismatch).map(({ name }) => name)).toEqual([]);
}, 900_000);

test("the harness finds every bug planted in Plume", async () => {
  const found = await findPlumeMutants(1, 10_000);
  expect(found.length).toBeGreaterThan(0);
  const missed = found.filter(({ cases }) => cases === null).map(({ name }) => name);
  console.log(`${found.length} planted in Plume, ${missed.length} looked for longer`);
  const again = missed.length ? await findPlumeMutants(2, 60_000, undefined, missed) : [];
  expect(again.length).toBe(missed.length);
  expect(again.filter(({ cases }) => cases === null).map(({ name }) => name)).toEqual([]);
}, 1_800_000);

test("the harness finds every bug planted in Yjs", async () => {
  const found = await findYjsMutants(1, 10_000);
  expect(found.length).toBeGreaterThan(0);
  const missed = found.filter(({ cases }) => cases === null).map(({ name }) => name);
  console.log(`${found.length} planted in Yjs, ${missed.length} looked for longer`);
  const again = missed.length ? await findYjsMutants(2, 60_000, undefined, missed) : [];
  expect(again.length).toBe(missed.length);
  expect(again.filter(({ cases }) => cases === null).map(({ name }) => name)).toEqual([]);
}, 1_800_000);

test("the harness finds every bug planted in the Yjs binding", async () => {
  console.warn = () => {};
  const found = await findSharedMutants(1, 5_000);
  expect(found.length).toBeGreaterThan(0);
  const missed = found.filter(({ cases }) => cases === null).map(({ name }) => name);
  console.log(`${found.length} planted in the binding, ${missed.length} looked for longer`);
  const again = missed.length ? await findSharedMutants(2, 30_000, undefined, missed) : [];
  expect(again.length).toBe(missed.length);
  expect(again.filter(({ cases }) => cases === null).map(({ name }) => name)).toEqual([]);
}, 1_800_000);
