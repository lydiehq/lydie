import { expect, test } from "bun:test";

import { createRowMenus } from "./menus.ts";
import type { PageReads } from "./reads.ts";

type State = { data: unknown[]; isLoading: boolean; error: undefined };

function following() {
  const levels: { ids: string[]; answer(level: string): void; isOpen: boolean }[] = [];
  let told = 0;
  const reads = {
    live(name: string, ask: { ids: string[] }) {
      let state: State = { data: [], isLoading: false, error: undefined };
      let listener = () => {};
      if (name === "workspace") state.data = [{ id: "w1", slug: "acme" }];
      if (name === "levels") {
        state.isLoading = true;
        const asked = {
          ids: ask.ids,
          isOpen: true,
          answer(level: string) {
            const data = ask.ids.map((documentId) => ({ documentId, level }));
            state = { data, isLoading: false, error: undefined };
            listener();
          },
        };
        levels.push(asked);
        return {
          get state() {
            return state;
          },
          subscribe(next: () => void) {
            listener = next;
            return () => {
              listener = () => {};
            };
          },
          close: () => void (asked.isOpen = false),
        };
      }
      return { state, subscribe: () => () => {}, close() {} };
    },
  } as unknown as Pick<PageReads, "live">;
  const menus = createRowMenus({ hosted: true, reads, webUrl: null }, () => told++);
  menus.follow();
  const read = (...ids: string[]) => {
    const rows = ids.map((id) => ({ id, kind: "page" as const }));
    const offered = menus.read(rows);
    return { keys: rows.map(offered.of), menus: offered.menus().length };
  };
  return { levels, menus, read, told: () => told };
}

test("one question covers all rows, and a list that got shorter asks nothing", () => {
  const { levels, read, told } = following();
  expect(read("a", "b", "c")).toEqual({ keys: [null, null, null], menus: 0 });
  levels[0]!.answer("full");
  expect(told()).toBe(1);
  const { keys, menus } = read("a", "b", "c");
  expect(new Set(keys).size).toBe(1);
  expect(menus).toBe(1);
  read("c", "a");
  expect(levels.map(({ ids }) => ids)).toEqual([["a", "b", "c"]]);
});

test("rows keep their menus while those of new ones are asked for", () => {
  const { levels, read } = following();
  read("a");
  levels[0]!.answer("full");
  const [known] = read("a").keys;
  expect(known).toBeString();
  expect(read("a", "b").keys).toEqual([known!, null]);
  expect(read("a", "b", "c").keys).toEqual([known!, null, null]);
  // What was asked for a list that is another by now is let go of.
  expect(levels.map(({ isOpen }) => isOpen)).toEqual([true, false, true]);
  levels[2]!.answer("full");
  expect(read("a", "b", "c").keys).toEqual([known!, known!, known!]);
  expect(levels.map(({ isOpen }) => isOpen)).toEqual([false, false, true]);
});

test("nothing is left open, and whoever comes back asks again", () => {
  const { levels, menus, read } = following();
  read("a");
  levels[0]!.answer("view");
  const before = read("a");
  menus.leave();
  expect(levels[0]!.isOpen).toBe(false);
  expect(read("a", "b").keys[0]).toBe(before.keys[0]!);
  expect(levels).toHaveLength(1);
  menus.follow();
  expect(read("a").keys).toEqual([null]);
  levels[1]!.answer("view");
  expect(read("a")).toEqual(before);
});

test("an app that draws no menus asks nothing", () => {
  const menus = createRowMenus(undefined, () => {});
  const offered = menus.read([{ id: "a", kind: "page" }]);
  expect(offered.of({ id: "a", kind: "page" })).toBeNull();
  expect(offered.menus()).toEqual([]);
});
