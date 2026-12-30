import { expect, test } from "bun:test";

import covers from "../../apps/ios/design/page-cover-fills.json";
import {
  COVER_COLORS,
  COVER_GRADIENTS,
} from "../../packages/contract/src/screens/page-head/cover.ts";
import { outOfDate } from "./outputs.ts";

test("every native app has the web's theme, page icons and covers as they are now (else: bun run design)", async () => {
  expect(await outOfDate()).toEqual([]);
});

test("the covers are those a contract can name", () => {
  expect(COVER_COLORS).toEqual(Object.keys(covers.colors));
  expect(COVER_GRADIENTS).toEqual(Object.keys(covers.gradients));
  // By another implementation: Tailwind's own hex for orange-500, and a gray.
  expect(covers.colors).toMatchObject({ orange: "#ff6900", gray: "#737373" });
});
