import { describe, expect, it } from "bun:test";

import { dock, existing, MAX_DOCKED, resized, toggle, undock } from "./dock.ts";

describe("docked chats", () => {
  it("opens the one just docked and closes the others to their bars", () => {
    const one = dock([], "a");
    expect(one).toEqual([{ id: "a", open: true }]);
    expect(dock(one, "b")).toEqual([
      { id: "a", open: false },
      { id: "b", open: true },
    ]);
    // Docked again: it comes forward, once.
    expect(dock(dock(one, "b"), "a")).toEqual([
      { id: "b", open: false },
      { id: "a", open: true },
    ]);
  });

  it("keeps a few, the oldest making room", () => {
    let docked = dock([], "0");
    for (let i = 1; i <= MAX_DOCKED; i++) docked = dock(docked, String(i));
    expect(docked.map((d) => d.id)).toEqual(["1", "2", "3", "4"]);
  });

  it("opens one at a time, and closes the open one when asked again", () => {
    const two = dock(dock([], "a"), "b");
    expect(toggle(two, "a").map((d) => d.open)).toEqual([true, false]);
    expect(toggle(two, "b").map((d) => d.open)).toEqual([false, false]);
  });

  it("drops what was undocked or deleted", () => {
    const two = dock(dock([], "a"), "b");
    expect(undock(two, "a")).toEqual([{ id: "b", open: true }]);
    expect(existing(two, new Set(["a"]))).toEqual([{ id: "a", open: false }]);
  });
});

it("the open chat is resized from its top and left, between a least size and the window's room", () => {
  const from = { width: 376, height: 544 };
  const room = { width: 1000, height: 700 };
  expect(resized(from, "left", -100, -50, room)).toEqual({ width: 476, height: 544 });
  expect(resized(from, "top", -100, -50, room)).toEqual({ width: 376, height: 594 });
  expect(resized(from, "corner", 500, 500, room)).toEqual({ width: 320, height: 320 });
  expect(resized(from, "corner", -5000, -5000, room)).toEqual(room);
});
