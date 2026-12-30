import { expect, test } from "bun:test";

import type { ViewItem, ViewItemsState, ViewParams } from "../../collection/index.ts";
import type { ViewGroup, ViewRow } from "../../database/index.ts";
import { createCollectionList } from "./list.ts";

type Entry = { state: ViewItemsState; listeners: Set<() => void>; tell: () => void };

// A store where each window is a query of its own, and one that was left hears of a change last.
function views(initial: number | Record<string, number>) {
  let now = initial;
  const entries = new Map<string, Entry>();
  const answer = ({ offset = 0, limit = 0 }: { offset?: number; limit?: number }) => {
    const groups: ViewGroup[] = [];
    let total = 0;
    for (const [key, count] of typeof now === "number" ? [] : Object.entries(now)) {
      groups.push({ key, subKey: null, count, start: total } as ViewGroup);
      total += count;
    }
    if (typeof now === "number") total = now;
    const rows = Array.from(
      { length: Math.max(0, Math.min(total, offset + limit) - offset) },
      (_, i) => {
        const row = { id: `r${offset + i}` } as ViewRow;
        return { kind: "row", key: row.id, row } satisfies ViewItem;
      },
    );
    const data: ViewItem[] = [
      ...rows,
      ...groups.map((group): ViewItem => ({ kind: "group", key: String(group.key), group })),
      { kind: "meta", key: "meta", total, offset, viewType: "list" },
    ];
    return { data, isLoading: false, error: undefined };
  };
  const open = (params: ViewParams): Entry => {
    const listeners = new Set<() => void>();
    const entry: Entry = {
      state: answer(params.window ?? {}),
      listeners,
      tell() {
        entry.state = answer(params.window ?? {});
        for (const listener of [...listeners]) listener();
      },
    };
    return entry;
  };
  return {
    live: {
      view(params: ViewParams) {
        const key = JSON.stringify(params.window);
        const entry = entries.get(key) ?? open(params);
        entries.set(key, entry);
        return {
          getSnapshot: () => entry.state,
          subscribe(listener: () => void) {
            entry.listeners.add(listener);
            return () => void entry.listeners.delete(listener);
          },
        };
      },
    },
    opened: () => entries.size,
    change: (next: number | Record<string, number>) => {
      now = next;
      const shown = [...entries.values()].filter(({ listeners }) => listeners.size > 0);
      for (const { tell } of shown) tell();
      return () => {
        for (const entry of entries.values()) if (!shown.includes(entry)) entry.tell();
      };
    },
  };
}

test("pages that go from under the screen leave the list as long as it is", () => {
  const { live, change } = views(1200);
  const list = createCollectionList(live);
  list.subscribe(() => {});
  list.ask({ databaseId: "db" });
  list.show(0, 20);
  list.show(880, 900);
  const others = change(3);
  expect(list.getSnapshot().items).toHaveLength(3);
  others();
  list.show(0, 3);
  expect(list.getSnapshot().items).toHaveLength(3);
  expect(list.getSnapshot().rowAt(2)?.id).toBe("r2");
});

test("pages that stream in are read by one query while the screen stays", () => {
  const { live, change, opened } = views(3);
  const list = createCollectionList(live);
  list.subscribe(() => {});
  list.ask({ databaseId: "db" });
  list.show(0, 20);
  for (const total of [90, 150, 600, 1200]) {
    change(total)();
    expect(list.getSnapshot().items).toHaveLength(total);
  }
  expect(opened()).toBe(1);
});

test("a closed group that shrinks and is told of late does not send the list back and forth", () => {
  const { live, change } = views({ closed: 600, open: 50 });
  const waits: (() => void)[] = [];
  const list = createCollectionList(live, (_, then) => {
    waits.push(then);
    return () => void waits.splice(waits.indexOf(then), 1);
  });
  const off = list.subscribe(() => {});
  list.ask({ databaseId: "db" }, ["closed"]);
  list.show(0, 20);
  expect(list.getSnapshot().rowAt(600)?.id).toBe("r600");
  const others = change({ closed: 3, open: 50 });
  expect(waits).toHaveLength(1);
  others();
  waits.shift()!();
  expect(waits).toHaveLength(0);
  expect(list.getSnapshot().groups[0]?.count).toBe(3);
  expect(list.getSnapshot().rowAt(3)?.id).toBe("r3");
  change({ closed: 600, open: 50 });
  off();
  expect(waits).toHaveLength(0);
});
