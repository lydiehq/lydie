import { expect, test } from "bun:test";

import { loadOnce } from "./load-once";

test("is loaded once, and again only after it failed", async () => {
  let loads = 0;
  let isOnline = false;
  const get = loadOnce(async () => {
    loads++;
    if (!isOnline) throw new Error("Chunk missing");
    return "data";
  });
  const outcome = () => get().catch((error: Error) => error.message);
  expect(await Promise.all([outcome(), outcome()])).toEqual(["Chunk missing", "Chunk missing"]);
  expect(loads).toBe(1);
  isOnline = true;
  expect(await outcome()).toBe("data");
  expect(await outcome()).toBe("data");
  expect(loads).toBe(2);
});
