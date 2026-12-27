import { expect, it } from "bun:test";

import { OwnedPlan, OwnerKey } from "./owned.ts";
import { TASKS_OWNER, TASKS_PLAN } from "./tasks.ts";

it("is a plan ensureOwned takes, with one property per role", () => {
  expect(OwnerKey.parse(TASKS_OWNER)).toEqual({ plugin: "tasks", key: "tasks" });
  const { properties } = OwnedPlan.parse(TASKS_PLAN);
  expect(properties.map((p) => p.role)).toEqual(["status", "due", "priority", "completed"]);
  expect(new Set(properties.map((p) => p.key)).size).toBe(properties.length);
});
