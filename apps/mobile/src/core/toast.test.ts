import { expect, test } from "bun:test";

import { createToasts, EXIT_MS } from "./toast";
import type { Clock } from "./toast";

function setup() {
  let now = 0;
  let timers: { at: number; run: () => void }[] = [];
  const clock: Clock = {
    now: () => now,
    after(ms, run) {
      const timer = { at: now + ms, run };
      timers.push(timer);
      return () => {
        timers = timers.filter((each) => each !== timer);
      };
    },
  };
  const pass = (ms: number) => {
    const end = now + ms;
    for (;;) {
      const next = timers.filter((t) => t.at <= end).sort((a, b) => a.at - b.at)[0];
      if (!next) break;
      now = next.at;
      timers = timers.filter((t) => t !== next);
      next.run();
    }
    now = end;
  };
  const toasts = createToasts(clock);
  const words = () => {
    const { shown, leaving } = toasts.getSnapshot();
    return [shown?.message ?? null, leaving?.message ?? null];
  };
  return { toasts, pass, words };
}

const undo = (run = () => {}) => ({ message: "Moved to trash", action: { label: "Undo", run } });

test("a toast shows for a while, fades and is gone, without its action being run", () => {
  const { toasts, pass, words } = setup();
  let undone = 0;
  toasts.show(undo(() => undone++));
  pass(5_999);
  expect(words()).toEqual(["Moved to trash", null]);
  pass(1);
  expect(words()).toEqual([null, "Moved to trash"]);
  pass(EXIT_MS);
  expect(words()).toEqual([null, null]);
  expect(undone).toBe(0);
});

test("a newer one takes its place, and has its whole time", () => {
  const { toasts, pass, words } = setup();
  toasts.show({ message: "Link copied" });
  pass(3_900);
  toasts.show({ message: "Could not move the page", kind: "error" });
  expect(words()).toEqual(["Could not move the page", "Link copied"]);
  pass(5_999);
  expect(words()).toEqual(["Could not move the page", null]);
  pass(1);
  expect(words()).toEqual([null, "Could not move the page"]);
});

test("the same message again starts its time over, stays the same toast and undoes the newest", () => {
  const { toasts, pass, words } = setup();
  const undone: string[] = [];
  toasts.show(undo(() => undone.push("first")));
  const { id } = toasts.getSnapshot().shown!;
  pass(5_000);
  toasts.show(undo(() => undone.push("second")));
  expect(toasts.getSnapshot().shown).toMatchObject({ id, repeats: 1 });
  pass(5_000);
  expect(words()).toEqual(["Moved to trash", null]);
  toasts.getSnapshot().shown!.action!.run();
  expect(undone).toEqual(["second"]);
});

test("its time stands still under a finger, and goes on from there", () => {
  const { toasts, pass, words } = setup();
  toasts.show(undo());
  pass(4_000);
  toasts.hold();
  pass(60_000);
  expect(words()).toEqual(["Moved to trash", null]);
  toasts.release();
  pass(1_999);
  expect(words()).toEqual(["Moved to trash", null]);
  pass(1);
  expect(words()).toEqual([null, "Moved to trash"]);
});

test("a swiped one is gone at once; an old one's end does not touch the newer", () => {
  const { toasts, pass, words } = setup();
  toasts.show(undo());
  const { id } = toasts.getSnapshot().shown!;
  toasts.hold();
  toasts.dismiss(id, "at once");
  expect(words()).toEqual([null, null]);
  toasts.show({ message: "Link copied" });
  toasts.dismiss(id);
  expect(words()).toEqual(["Link copied", null]);
  // The finger that held the old one does not hold this one.
  pass(4_000);
  expect(words()).toEqual([null, "Link copied"]);
});

test("with a screen reader there is time to reach the action", () => {
  const { toasts, pass, words } = setup();
  toasts.show(undo());
  pass(5_000);
  toasts.setReader(true);
  pass(29_999);
  expect(words()).toEqual(["Moved to trash", null]);
  pass(1);
  expect(words()).toEqual([null, "Moved to trash"]);
});

test("a sheet that comes up over a toast has it drawn anew, with the time it had left", () => {
  const { toasts, pass, words } = setup();
  toasts.raise();
  expect(toasts.getSnapshot().raised).toBe(0);
  toasts.show({ message: "Page made" });
  toasts.show({ message: "Link copied" });
  const { id } = toasts.getSnapshot().shown!;
  pass(100);
  toasts.raise();
  expect(words()).toEqual(["Link copied", null]);
  expect(toasts.getSnapshot()).toMatchObject({ raised: 1, shown: { id } });
  pass(3_899);
  expect(words()).toEqual(["Link copied", null]);
  pass(1);
  expect(words()).toEqual([null, "Link copied"]);
});
