import { expect, test } from "bun:test";

import { createUnsavedText } from "./unsaved-text.ts";

function field() {
  const stored: string[] = [];
  const failures: { text: string; retry: () => void }[] = [];
  let isBroken = true;
  let hold: Promise<void> = Promise.resolve();
  const text = createUnsavedText({
    async write(next) {
      await hold;
      if (isBroken) throw new Error("database is locked");
      stored.push(next);
    },
    onFailed: (failure) => failures.push(failure),
  });
  return {
    text,
    stored,
    failures,
    repair: () => (isBroken = false),
    setHold: (next: Promise<void>) => (hold = next),
  };
}

test("text that could not be stored stays, and is stored by the next save or by trying again", async () => {
  const { text, stored, failures, repair } = field();
  text.edit("Plans");
  expect(await text.save()).toBe(false);
  expect([text.get(), stored, failures.map((f) => f.text)]).toEqual(["Plans", [], ["Plans"]]);
  repair();
  failures[0]!.retry();
  await new Promise((resolve) => setImmediate(resolve));
  expect([text.get(), stored]).toEqual([null, ["Plans"]]);
  // Pressed twice: it has been stored.
  failures[0]!.retry();
  expect(await text.save()).toBe(true);
  expect(stored).toEqual(["Plans"]);
});

test("what was typed while a write failed wins over what failed", async () => {
  const { text, stored, repair, setHold } = field();
  let fail = () => {};
  setHold(new Promise((resolve) => (fail = resolve)));
  text.edit("Pla");
  const saving = text.save();
  text.edit("Plans");
  fail();
  expect(await saving).toBe(false);
  repair();
  await text.save();
  expect(stored).toEqual(["Plans"]);
});
