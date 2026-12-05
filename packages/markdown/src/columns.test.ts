import { expect, it } from "bun:test";

import { columnShares } from "./columns";

it("gives columns without a width an equal part of what is left", () => {
  expect(columnShares([null, null])).toEqual([50, 50]);
  expect(columnShares([40, null, null])).toEqual([40, 30, 30]);
  expect(columnShares([70, 60, null])).toEqual([70, 60, 65]);
  expect(columnShares([30, 70])).toEqual([30, 70]);
});
