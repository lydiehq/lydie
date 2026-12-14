import { expect, test } from "bun:test";

import { sheetPhase } from "./sheet-phase.ts";
import type { SheetEvent, SheetPhase } from "./sheet-phase.ts";

const run = (from: SheetPhase, ...events: SheetEvent[]) => events.reduce(sheetPhase, from);

test("an Open while the panel slides out keeps it open", () => {
  const closing = run("open", { type: "close", animate: true });
  expect(closing).toBe("closing");
  expect(run(closing, { type: "reopen" }, { type: "closed" })).toBe("open");
});

test("a close without motion ends at once", () => {
  expect(run("open", { type: "close", animate: false })).toBe("closed");
});

test("a growth that does not finish leaves the panel open", () => {
  expect(run("open", { type: "expand" }, { type: "expandFailed" })).toBe("open");
});

test("closing and growing never overlap", () => {
  expect(run("open", { type: "expand" }, { type: "close", animate: true })).toBe("expanding");
  expect(run("open", { type: "close", animate: true }, { type: "expand" })).toBe("closing");
  expect(run("closed", { type: "expand" })).toBe("closed");
});
