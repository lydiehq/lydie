import { expect, test } from "bun:test";

import { applyRunEvent, IDLE, transition, watchedRuns } from "./run-state.ts";
import type { RunState } from "./run-state.ts";

test("an older run finishing does not stop following the newer run", () => {
  let runs: ReadonlyMap<string, RunState> = new Map();
  runs = applyRunEvent(runs, "p", { type: "submit" });
  runs = applyRunEvent(runs, "p", { type: "submitted", runId: "r1" });
  runs = applyRunEvent(runs, "p", { type: "submit" });
  runs = applyRunEvent(runs, "p", { type: "submitted", runId: "r2" });
  runs = applyRunEvent(runs, "p", { type: "finished", runId: "r1" });
  expect(watchedRuns(runs, ["p"])).toEqual([["p", "r2"]]);
  runs = applyRunEvent(runs, "p", { type: "finished", runId: "r2" });
  expect(runs.size).toBe(0);
});

test("a second submit while one is in flight is refused", () => {
  const submitting = transition(IDLE, { type: "submit" });
  expect(transition(submitting, { type: "submit" })).toBe(submitting);
});

test("a removed publication's run is not followed", () => {
  const runs = new Map<string, RunState>([["gone", { kind: "watching", runId: "r" }]]);
  expect(watchedRuns(runs, ["other"])).toEqual([]);
});
