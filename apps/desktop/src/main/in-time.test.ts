import { expect, test } from "bun:test";

import { allInTime } from "./in-time.ts";

test("work that never ends does not hold up the rest, and is named", async () => {
  let isSaved = false;
  const errors = await allInTime(
    {
      "Saving the state": Promise.resolve().then(() => (isSaved = true)),
      "Closing the folders": new Promise(() => {}),
      "Closing the cloud workspaces": Promise.reject(new Error("disk full")),
    },
    20,
  );
  expect(isSaved).toBe(true);
  expect(errors.map((error) => (error as Error).message)).toEqual([
    "Closing the folders took more than 0.02 s",
    "disk full",
  ]);
});
