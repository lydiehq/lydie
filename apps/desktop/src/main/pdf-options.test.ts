import { expect, test } from "bun:test";

import { printOptions } from "./pdf-options.ts";

test("margins are given to Chromium in inches", () => {
  const options = printOptions({ paper: "letter", margin: 25.4 });
  expect(options.pageSize).toBe("Letter");
  expect(options.margins).toEqual({ top: 1, bottom: 1, left: 1, right: 1 });
  expect(options.displayHeaderFooter).toBe(false);
});
