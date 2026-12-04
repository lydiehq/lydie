import { describe, expect, test } from "bun:test";

import { flowWindow } from "./flow-scroll.ts";

describe("flowWindow", () => {
  test("below the top of the page: nothing scrolled away, the room under it", () => {
    expect(flowWindow(300, 100, 800)).toEqual({ top: 0, height: 600 });
  });

  test("scrolled past its top: what has gone above, the whole room", () => {
    expect(flowWindow(-400, 100, 800)).toEqual({ top: 500, height: 800 });
  });

  test("below what the page shows: no room", () => {
    expect(flowWindow(2000, 100, 800)).toEqual({ top: 0, height: 0 });
  });
});
