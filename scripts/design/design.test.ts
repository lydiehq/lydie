import { expect, test } from "bun:test";

import { outOfDate } from "./outputs.ts";

test("every native app has the web's theme, and page icons as they are now (else: bun run design)", async () => {
  expect(await outOfDate()).toEqual([]);
});
