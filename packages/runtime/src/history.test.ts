import { describe, expect, it } from "bun:test";

import { createHistory } from "./history.ts";
import type { HistoryStep } from "./history.ts";

const step = (id: string): HistoryStep => ({
  id,
  label: id,
  scope: "default",
  inverse: [],
  entryIds: [],
  at: 0,
});

// A history whose undo/redo runs wait until `finish()`.
function held() {
  const waiting: Array<() => void> = [];
  const history = createHistory({
    limit: 10,
    coalesceMs: 0,
    run: (s) =>
      new Promise((resolve) => waiting.push(() => resolve({ ...s, id: `${s.id}-reverse` }))),
  });
  // Waits until the undo or redo is running, so what the test does next happens during it.
  const started = async () => {
    while (waiting.length === 0) await Promise.resolve();
  };
  const finish = () => waiting.shift()!();
  return { history, started, finish };
}

describe("history", () => {
  it("an undo that finishes after a newer change offers no redo before it", async () => {
    const { history, started, finish } = held();
    history.record(step("a"));
    const undoing = history.undo();
    await started();
    history.record(step("b"));
    finish();
    await undoing;
    expect(history.canRedo()).toBe(false);
    expect(history.state().undoLabel).toBe("b");
  });

  it("an undo that finishes after clear leaves the history empty", async () => {
    const { history, started, finish } = held();
    history.record(step("a"));
    const undoing = history.undo();
    await started();
    history.clear();
    finish();
    await undoing;
    expect(history.state()).toMatchObject({ canUndo: false, canRedo: false });
  });

  it("an undo with nothing in between can be redone", async () => {
    const { history, started, finish } = held();
    history.record(step("a"));
    const undoing = history.undo();
    await started();
    finish();
    await undoing;
    expect(history.state()).toMatchObject({ canUndo: false, canRedo: true, redoLabel: "a" });
  });

  it("undoes the step asked for by its name, not the last one, and only once", async () => {
    const ran: string[] = [];
    const history = createHistory({
      limit: 10,
      coalesceMs: 0,
      run: async (s) => (ran.push(s.id), s),
    });
    history.record({ ...step("move"), name: "toast-1" });
    history.record(step("rename"));
    expect(await history.undo("default", "toast-1")).toBe(true);
    expect(await history.undo("default", "toast-1")).toBe(false);
    expect(ran).toEqual(["move"]);
    expect(history.state().undoLabel).toBe("rename");
  });
});
