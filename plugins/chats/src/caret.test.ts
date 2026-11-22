import { describe, expect, it } from "bun:test";

import {
  approach,
  bestPlace,
  followRate,
  isPresent,
  offerSpot,
  presentChats,
  RANK,
  setPresence,
} from "./caret.ts";

describe("an agent's caret", () => {
  it("is where the agent's attention is: the best spot on offer", () => {
    const home = offerSpot("c1", "home", () => ({ x: 10, y: 500, height: 18, rank: RANK.home }));
    expect(bestPlace("c1")).toMatchObject({ key: "home", x: 10 });
    // It turns to a page it writes in, and comes home when that is over.
    let writing = true;
    const page = offerSpot("c1", "page", () =>
      writing ? { x: 700, y: 120, height: 24, rank: RANK.writing } : null,
    );
    expect(bestPlace("c1")).toMatchObject({ key: "page", y: 120 });
    writing = false;
    expect(bestPlace("c1")).toMatchObject({ key: "home" });
    home();
    page();
    expect(bestPlace("c1")).toBeNull();
    // Another chat's spots are its own.
    expect(bestPlace("c2")).toBeNull();
  });

  it("is there while the agent works", () => {
    setPresence("c1", { agentId: "claude-code", name: "Claude Code" });
    expect(isPresent("c1")).toBe(true);
    expect(presentChats()).toEqual([["c1", { agentId: "claude-code", name: "Claude Code" }]]);
    setPresence("c1", null);
    expect(isPresent("c1")).toBe(false);
  });

  it("glides to where it should be without passing it, and arrives", () => {
    let x = 0;
    const seen: number[] = [];
    for (let frame = 0; frame < 120; frame++) {
      x = approach(x, 100, 1 / 60, followRate(100 - x));
      seen.push(x);
    }
    expect(seen.every((value, index) => value <= 100 && value >= (seen[index - 1] ?? 0))).toBe(
      true,
    );
    expect(x).toBe(100);
    // A flight across the window is slower off the mark than work close by.
    expect(approach(0, 600, 1 / 60, followRate(600)) / 600).toBeLessThan(
      approach(0, 20, 1 / 60, followRate(20)) / 20,
    );
  });
});
