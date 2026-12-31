import { expect, test } from "bun:test";

import type { BackendStatus } from "@lydie/plugin-api";

import { watchUnsaved } from "./unsaved.ts";

test("a folder that refuses is said once, and again for another reason or another time", () => {
  let status = {} as BackendStatus;
  let changed = () => {};
  const told: (string | undefined)[] = [];
  const off = watchUnsaved(
    {
      get: () => status,
      subscribe: (listener) => ((changed = listener), () => (changed = () => {})),
    },
    (toast) => told.push(`${toast.title}: ${toast.description}`),
  );
  const say = (unsaved: BackendStatus["unsaved"]) => {
    status = { ...status, unsaved };
    changed();
  };
  say({ documentIds: ["a"], reason: "Full." });
  say({ documentIds: ["a", "b"], reason: "Full." });
  say({ documentIds: ["a", "b"], reason: "Gone." });
  say(undefined);
  say({ documentIds: ["a"], reason: "Gone." });
  expect(told).toEqual(["Could not save: Full.", "Could not save: Gone.", "Could not save: Gone."]);
  off();
});
