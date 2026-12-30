import { expect, test } from "bun:test";

import { z } from "zod";

import { serveScreen } from "./host.ts";
import type { CoreMessage } from "./host.ts";
import { createOutbox } from "./screen.ts";
import type { Screen } from "./screen.ts";

type State = { count: number; name: string };
type Action = { type: "add"; by: number };

function open() {
  const outbox = createOutbox<{ type: "haptic" }>();
  const listeners = new Set<() => void>();
  let state: State = { count: 0, name: "x" };
  const screen: Screen<State, Action, { type: "haptic" }> = {
    get state() {
      return state;
    },
    dispatch({ by }) {
      state = { ...state, count: state.count + by };
      for (const listener of listeners) listener();
      if (by > 10) outbox.send({ type: "haptic" });
    },
    subscribe(listener) {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    onEffect: outbox.onEffect,
    close() {},
  };
  const contract = {
    name: "counter",
    version: 3,
    state: z.unknown(),
    action: z.object({ type: z.literal("add"), by: z.number() }),
    effect: z.unknown(),
  };
  const said: CoreMessage[] = [];
  const turns: (() => void)[] = [];
  const host = serveScreen(contract, screen, (text) => said.push(JSON.parse(text)), {
    schedule: (run) => turns.push(run),
  });
  const add = (by: number) =>
    host.receive(JSON.stringify({ type: "dispatch", action: { type: "add", by } }));
  const turn = () => turns.splice(0).forEach((run) => run());
  return { host, said, add, turn };
}

test("a whole State first, then what changed in a turn as one patch", () => {
  const { said, add, turn } = open();
  expect(said).toEqual([
    { type: "state", screen: "counter", version: 3, rev: 1, state: { count: 0, name: "x" } },
  ]);
  add(1);
  add(2);
  expect(said).toHaveLength(1);
  turn();
  expect(said.slice(1)).toEqual([
    { type: "patch", rev: 2, patches: [{ op: "set", path: ["count"], value: 3 }] },
  ]);
});

test("an effect comes after the State it belongs to", () => {
  const { said, add, turn } = open();
  add(20);
  expect(said.slice(1).map(({ type }) => type)).toEqual(["patch", "effect"]);
  turn();
  expect(said).toHaveLength(3);
});

test("a shell that lost count gets a whole State, and one that talks nonsense is told", () => {
  const { host, said, add } = open();
  add(1);
  host.receive('{"type":"resync"}');
  expect(said.at(-1)).toMatchObject({ type: "state", rev: 2, state: { count: 1 } });
  host.receive('{"type":"dispatch","action":{"type":"fly"}}');
  host.receive("{");
  expect(said.slice(-2).map(({ type }) => type)).toEqual(["refused", "refused"]);
});

test("a State that cannot be written is an error to whoever opens or asks, and not a wait", () => {
  let state: unknown = { count: 1 };
  const screen: Screen<unknown, Action, never> = {
    get state() {
      return state;
    },
    dispatch() {},
    subscribe: () => () => {},
    onEffect: () => () => {},
    close() {},
  };
  const contract = {
    name: "broken",
    version: 1,
    state: z.unknown(),
    action: z.object({ type: z.literal("add"), by: z.number() }),
    effect: z.unknown(),
  };
  const said: CoreMessage[] = [];
  const serve = () => serveScreen(contract, screen, (text) => said.push(JSON.parse(text)));
  const host = serve();
  state = { count: 1n };
  host.receive(JSON.stringify({ type: "resync" }));
  expect(said.map(({ type }) => type)).toEqual(["state", "refused"]);
  expect(serve).toThrow();
});
