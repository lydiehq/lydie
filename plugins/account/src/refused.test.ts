import { expect, test } from "bun:test";

import { describeRejected } from "./format.ts";

const refused = (operation: string, pageTitle?: string | null, code = "change_failed") =>
  describeRejected({
    operationId: "op",
    operation,
    reason: { code, message: "Lydie Cloud could not take this change." },
    rejectedAt: "2026-12-31T00:00:00.000Z",
    pageTitle,
  });

test("a refused change names its page", () => {
  const why = "Lydie Cloud could not take this change.";
  expect(refused("doc.rename", "Plan")).toBe(`Could not rename “Plan”: ${why}`);
  expect(refused("doc.purge", "Plan", "forbidden")).toBe(
    "Could not delete “Plan” permanently: you no longer have access",
  );
  expect(refused("doc.setProperties", " ")).toBe(
    `Could not change the properties of “Untitled”: ${why}`,
  );
  expect(refused("doc.move", "x".repeat(61))).toBe(`Could not move “${"x".repeat(59)}…”: ${why}`);
  expect(refused("doc.updateBody", null)).toBe(
    `Could not save a page that no longer exists: ${why}`,
  );
  // Refused before titles were kept.
  expect(refused("doc.updateBody")).toBe(`Could not save a page: ${why}`);
  expect(refused("database.addProperty", "Books")).toBe(
    `Could not save a change to “Books”: ${why}`,
  );
  expect(refused("thread.reply")).toBe(`Could not save a change: ${why}`);
});
