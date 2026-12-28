import { expect, test } from "bun:test";

import type { TrashItem } from "../../entities.ts";
import type { LiveRows } from "../screen.ts";
import type { TrashEffect } from "./contract.ts";
import { trashScreen } from "./screen.ts";
import type { TrashPorts } from "./screen.ts";

const item = (id: string): TrashItem => ({
  kind: "document",
  id,
  workspaceId: "w1",
  title: id,
  parentId: null,
  deletedAt: "2027-01-05T12:00:00.000Z",
  deletedBy: null,
  descendantCount: 0,
});

function setup({ hosted = false, level = "full_access" } = {}) {
  let rows: LiveRows<TrashItem> = { data: [], isLoading: true, error: undefined };
  const listeners = new Set<() => void>();
  const executed: string[] = [];
  const restored: string[] = [];
  let failure: Error | null = null;
  const ports = {
    workspaceId: "w1",
    hosted,
    dayText: () => "today",
    writer: {
      async execute(id: string) {
        executed.push(id);
        if (failure) throw failure;
        return { items: rows.data };
      },
    },
    reads: { once: async () => [{ level }] },
    live: {
      getSnapshot: () => rows,
      subscribe(listener: () => void) {
        listeners.add(listener);
        return () => listeners.delete(listener);
      },
    },
    onRestored: ({ id }: TrashItem) => void restored.push(id),
  } as unknown as TrashPorts;
  const tell = (next: Partial<LiveRows<TrashItem>>) => {
    rows = { ...rows, isLoading: false, ...next };
    for (const listener of [...listeners]) listener();
  };
  return {
    ports,
    tell,
    executed,
    restored,
    listeners,
    fail: (error: Error) => (failure = error),
  };
}

const titles = (screen: ReturnType<typeof trashScreen>) =>
  screen.state.entries.map(({ title }) => title);
const settled = () => new Promise((resolve) => setTimeout(resolve, 0));

test("where the store is followed, the first State has what is known, and each change is shown unasked", () => {
  const { ports, tell, executed, listeners } = setup();
  tell({ data: [item("a")] });
  const screen = trashScreen(ports);
  expect(titles(screen)).toEqual(["a"]);
  const off = screen.subscribe(() => {});
  tell({ data: [item("a"), item("b")] });
  expect(titles(screen)).toEqual(["a", "b"]);
  expect(executed).toEqual([]);
  off();
  expect(listeners.size).toBe(0);
});

test("what cannot be followed is said, and can be asked for again", async () => {
  const { ports, tell } = setup();
  const screen = trashScreen(ports);
  screen.subscribe(() => {});
  expect(screen.state.phase).toBe("loading");
  tell({ error: new Error("The file is damaged") });
  expect(screen.state).toMatchObject({ phase: "failed", retry: "Try again" });
  screen.dispatch({ type: "refresh" });
  await settled();
  expect(screen.state.phase).toBe("empty");
});

test("what is followed in a hosted workspace is held to each page's access", async () => {
  const { ports, tell } = setup({ hosted: true, level: "edit" });
  const screen = trashScreen(ports);
  screen.subscribe(() => {});
  tell({ data: [item("a")] });
  await settled();
  expect(screen.state.entries[0]).toMatchObject({ canRestore: true, canDelete: false });
});

test("only an entry that did come back is said to be restored", async () => {
  const { ports, tell, restored, fail } = setup();
  tell({ data: [item("a"), item("b")] });
  const screen = trashScreen(ports);
  const effects: TrashEffect[] = [];
  screen.onEffect((effect) => effects.push(effect));
  screen.subscribe(() => {});
  screen.dispatch({ type: "restore", entry: "document:a" });
  await settled();
  expect(restored).toEqual(["a"]);
  fail(new Error("The disk is full"));
  screen.dispatch({ type: "restore", entry: "document:b" });
  await settled();
  expect(restored).toEqual(["a"]);
  expect(effects).toMatchObject([{ type: "toast", detail: "The disk is full" }]);
});
