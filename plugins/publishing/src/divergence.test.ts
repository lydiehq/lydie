import { expect, test } from "bun:test";

import { deletionKept, divergenceView } from "./divergence.ts";

test("shows the lines each side changed", () => {
  const view = divergenceView({
    reason: "both_changed",
    base: "Title\n\nOne.\n\nTwo.\n",
    ours: "Title\n\nOne, edited here.\n\nTwo.\n",
    theirs: "Title\n\nOne.\n\nTwo, edited there.\n",
    marked: null,
  });
  expect(view.reason).toBe("The published copy was changed there, and this document changed here.");
  expect(view.theirs).toEqual(["One.", "Two, edited there."]);
  expect(view.ours).toEqual(["One, edited here.", "Two."]);
  expect(view.pullRequest).toBeNull();
});

test("a deleted copy, conflict markers and a pull request", () => {
  expect(divergenceView({ reason: "remote_deleted", ours: "x", theirs: null })).toMatchObject({
    reason: "The published copy was deleted there.",
    theirs: [],
    ours: [],
  });
  const view = divergenceView({
    reason: "both_changed",
    ours: "a",
    theirs: "b",
    marked: "<<<<<<< lydie\na\n=======\nb\n>>>>>>> remote",
    pullRequest: "https://github.test/o/r/pull/3",
  });
  expect(view.marked).toContain("<<<<<<< lydie");
  expect(view.pullRequest).toBe("https://github.test/o/r/pull/3");
  expect(divergenceView(null).reason).toBe("The published copy and this document both changed.");
});

test("offers pulling only where it can, and nothing to pull for a deleted copy", () => {
  const choices = (divergence: Record<string, unknown>, canPull: boolean) =>
    divergenceView(divergence, canPull).resolutions.map((r) => `${r.resolution}: ${r.label}`);
  expect(choices({ reason: "both_changed" }, true)).toEqual([
    "overwrite: Overwrite with this",
    "keepRemote: Keep theirs",
    "pull: Pull theirs in here",
  ]);
  expect(choices({ reason: "both_changed" }, false)).toHaveLength(2);
  expect(choices({ reason: "remote_deleted", theirs: null }, true)).toEqual([
    "overwrite: Publish it again",
    "keepRemote: Leave it deleted",
  ]);
  expect(divergenceView({ reason: "remote_deleted" }).question).toBe(
    "Publish it again, or leave it deleted?",
  );
});

test("a deletion that was kept", () => {
  expect(deletionKept("unpublished", { reason: "remote_deleted", keptAt: "x" })).toBe(true);
  expect(deletionKept("unpublished", null)).toBe(false);
  expect(deletionKept("diverged", { reason: "remote_deleted" })).toBe(false);
});
