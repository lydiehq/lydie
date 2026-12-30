import { expect, it } from "bun:test";

import { ownedId } from "./owned.ts";
import { TASKS_OWNER } from "./tasks.ts";

const WS = "01973200-0000-7000-8000-000000000001";

// Written out: with other ids, a device that updates makes a second collection beside the first.
it("gives a person's collection the ids it has always had", () => {
  expect(ownedId(WS, "ada", TASKS_OWNER, "database")).toBe("698138b9-9303-eb26-3301-33284cf2ae3f");
  expect(ownedId(WS, "ada", TASKS_OWNER, "role:due")).toBe("f6524e78-2cdc-d2d2-89f8-4146227110af");
  expect(ownedId(WS, "ben", TASKS_OWNER, "database")).toBe("8bb3f336-8af2-9d6c-86eb-8a30a0154ee9");
  expect(ownedId(WS.toUpperCase(), "ada", TASKS_OWNER, "database")).toBe(
    "698138b9-9303-eb26-3301-33284cf2ae3f",
  );
});
