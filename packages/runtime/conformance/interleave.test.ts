import { expect, test } from "bun:test";

import { readSeed } from "./files.ts";
import { playCase, randomCase, runInterleaved, shrink } from "./fuzz/index.ts";
import type { Check } from "./fuzz/index.ts";
import { openMemoryHost } from "./host.ts";
import type { Action } from "./recording.ts";
import { OTHER_USER } from "./seeds.ts";

const CASES = 150;
const check: Check = (setting, source) => runInterleaved({ open: openMemoryHost }, setting, source);

test("an undo never replaces what someone else wrote after the change it undoes", async () => {
  for (let i = 0; i < CASES; i++) {
    const setting = {
      mode: i % 2 ? "hosted" : "local",
      seed: i % 4 === 3 ? null : readSeed("workspace"),
    } as const;
    const { actions, failure } = await randomCase(check, setting, i + 1, 25, 2);
    if (failure) {
      const small = await shrink(check, { ...setting, actions }, failure);
      expect({ i, what: small.failure.what, actions: small.case.actions }).toEqual({} as never);
    }
  }
}, 120_000);

const id = (n: number) => `00000000-0000-7000-c000-${String(n).padStart(12, "0")}`;
const mine = (operation: string, input: unknown): Action => ({ do: "execute", operation, input });
const theirs = (operation: string, input: unknown): Action => ({
  do: "execute",
  operation,
  input,
  as: { actor: OTHER_USER, history: false },
});
const three = (operation: string, more: object) =>
  [2, 7, 8].map((n) => mine(operation, { id: id(n), sortKey: `a${n}`, ...more }));
const collection = mine("database.create", { workspaceId: "ws1", id: id(1) });
const inIt = { databaseId: id(1), name: "N" };

// Seed 3999091641 found the first.
test.each([
  ["page", three("doc.create", { workspaceId: "ws1" }), "doc.move", { parentId: null }],
  [
    "view",
    [collection, ...three("database.createView", { ...inIt, type: "table" })],
    "database.moveView",
    {},
  ],
  [
    "property",
    [collection, ...three("database.addProperty", { ...inIt, type: "text" })],
    "database.moveProperty",
    {},
  ],
])("a %s that made room for someone else's is still mine to undo", async (_, made, move, at) => {
  const undo: Action = { do: "undo" };
  const actions = [
    ...made,
    mine(move, { ...at, id: id(7), sortKey: "a2" }),
    theirs(move, { ...at, id: id(8), afterId: id(2), beforeId: id(7) }),
    undo,
    undo,
    undo,
  ];
  const { failure } = await playCase(check, { mode: "hosted", seed: null, actions });
  expect(failure).toBeNull();
});
