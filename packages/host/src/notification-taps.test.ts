import { expect, test } from "bun:test";

import type { Core, CoreState } from "./core-host.ts";
import type { PushTarget } from "./inbox-push.ts";
import { createNotificationTaps } from "./notification-taps.ts";
import { onRefusal } from "./refusals.ts";

const target: PushTarget = { userId: "u1", workspaceId: "w1", documentId: "d1", threadId: "t1" };

function app() {
  let state: CoreState = { kind: "opening" };
  const listeners = new Set<() => void>();
  const asked: string[] = [];
  const shown: PushTarget[] = [];
  const taps = createNotificationTaps({
    userId: () => "u1",
    coreHost: {
      getSnapshot: () => state,
      subscribe(listener) {
        listeners.add(listener);
        return () => listeners.delete(listener);
      },
    },
    openHosted: async (workspaceId) => void asked.push(workspaceId),
    show: (shownTarget) => void shown.push(shownTarget),
  });
  // Null: the notes on this phone.
  const open = (workspaceId: string | null) => {
    state = { kind: "open", core: { hosted: workspaceId && { workspaceId } } as unknown as Core };
    for (const listener of [...listeners]) listener();
  };
  return { taps, open, asked, shown };
}

test("a tapped notification moves to its workspace first, also when the tap started the app", () => {
  const { taps, open, asked, shown } = app();
  taps.tapped(target);
  expect(asked).toEqual([]);
  open(null);
  expect([asked, shown]).toEqual([["w1"], []]);
  open("w1");
  expect(shown).toEqual([target]);
  open(null);
  open("w1");
  expect(shown).toHaveLength(1);
});

test("one for another account does nothing, and one whose workspace does not open is given up", () => {
  const { taps, open, asked, shown } = app();
  open(null);
  taps.tapped({ ...target, userId: "u2" });
  expect(asked).toEqual([]);
  taps.tapped(target);
  open("w2");
  open("w1");
  expect([asked, shown]).toEqual([["w1"], []]);
});

test("changes the server turns down are told when there are more, not those from before", () => {
  let listener = (_: { rejected: number }) => {};
  const told: number[] = [];
  onRefusal(
    {
      get: () => ({ rejected: 2 }),
      subscribe(next) {
        listener = next;
        return () => {};
      },
    },
    (count) => told.push(count),
  );
  for (const rejected of [2, 3, 3, 0, 1]) listener({ rejected });
  expect(told).toEqual([3, 1]);
});
