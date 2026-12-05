import { describe, expect, test } from "bun:test";

import { itemStates, runActions, runStatuses, runStepStatuses, runTriggers } from "./rows";

// A host stores these values (the core's columns take their enums from these arrays). Removing or
// renaming one breaks rows that hold it, so a change here needs a migration in every host.
describe("stored values", () => {
  test("item states", () => {
    expect(itemStates).toEqual([
      "draft",
      "scheduled",
      "publishing",
      "published",
      "updated_pending",
      "failed",
      "unpublished",
      "diverged",
    ]);
  });

  test("runs", () => {
    expect(runStatuses).toEqual([
      "queued",
      "running",
      "succeeded",
      "partial",
      "failed",
      "cancelled",
    ]);
    expect(runActions).toEqual(["publish", "unpublish", "resolve"]);
    expect(runTriggers).toEqual(["manual", "auto", "poll"]);
    expect(runStepStatuses).toEqual(["ok", "skipped", "error", "info"]);
  });
});
