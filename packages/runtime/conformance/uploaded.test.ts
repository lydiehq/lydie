import { expect, test } from "bun:test";

import { readSeed } from "./files.ts";
import { randomCase, runUploaded, shrink } from "./fuzz/index.ts";
import type { Check } from "./fuzz/index.ts";
import { openMemoryHost } from "./host.ts";

const CASES = 120;

test("a server that stores rows as Postgres does refuses no undo of someone who works alone", async () => {
  const check: Check = (setting, source) => runUploaded({ open: openMemoryHost }, setting, source);
  for (let i = 0; i < CASES; i++) {
    const setting = { mode: "hosted", seed: i % 4 === 3 ? null : readSeed("workspace") } as const;
    // Half of what is done is an undo or a redo.
    let turn = 0;
    const often: Check = (at, source) =>
      check(at, (world, step) =>
        turn++ % 2 ? { do: turn % 6 === 0 ? "redo" : "undo" } : source(world, step >> 1),
      );
    const { actions, failure } = await randomCase(often, setting, i + 1, 20);
    if (failure) {
      const small = await shrink(check, { ...setting, actions }, failure);
      expect({ i, what: small.failure.what, actions: small.case.actions }).toEqual({} as never);
    }
  }
}, 120_000);
