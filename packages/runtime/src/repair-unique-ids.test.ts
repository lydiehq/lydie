import { expect, test } from "bun:test";

import { readRecordings, readSeed } from "../conformance/files.ts";
import { createPlayer, load, memoryHost } from "../conformance/index.ts";
import { repairUniqueIds } from "./repair-unique-ids.ts";

test("rows with one number get their own, as recorded, and once only", async () => {
  const name = "stories/unique-ids-rows-with-one-number-get-their-own";
  const { steps } = readRecordings().get(name)!;
  const repair = steps.at(-1)!;
  if (repair.do !== "execute") throw new Error("The last step is the repair");
  const host = memoryHost("hosted");
  await load(host, readSeed("workspace").state);
  const { runtime, state, step } = await createPlayer(host);
  for (const { expect: _, ...action } of steps.slice(0, -1)) await step(action);

  const before = (await state()).uploads.length;
  expect(await repairUniqueIds(runtime, "ws1")).toBe(2);
  const uploads = (await state()).uploads.slice(before);
  expect(uploads).toMatchObject([{ operation: repair.operation, input: repair.input as object }]);
  expect(await repairUniqueIds(runtime, "ws1")).toBe(0);

  const numbers = async () =>
    (await state()).documents.flatMap(({ properties }) => {
      const n = (properties as Record<string, unknown>)['q"q'];
      return n === undefined ? [] : [n];
    });
  const taken = await numbers();
  const [db] = (await state()).properties.filter((p) => p.key === 'q"q');
  const row = await runtime.ops.database.createRow({ databaseId: db!.databaseId as string });
  expect(taken).not.toContain(row.properties['q"q']);
});
