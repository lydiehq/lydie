import { expect, it } from "bun:test";

import { MIN_TABLE_COLUMN_WIDTH, resizeTableColumn } from "./table-resize";

it("moves only the column left of the border, in whole pixels, never below the minimum", () => {
  expect(resizeTableColumn([150, 200, 120], 1, 40)).toEqual([150, 240, 120]);
  expect(resizeTableColumn([150, 200, 120], 2, -30.4)).toEqual([150, 200, 90]);
  expect(resizeTableColumn([150.6, 200, 120], 0, -500)).toEqual([MIN_TABLE_COLUMN_WIDTH, 200, 120]);
  expect(resizeTableColumn([150, 200.4, 120], 0, 0)).toEqual([150, 200, 120]);
  expect(resizeTableColumn([150, 200], 1, 20_000)).toEqual([150, 9999]);
});
