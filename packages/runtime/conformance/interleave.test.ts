import { expect, test } from "bun:test";

import { readSeed } from "./files.ts";
import { randomCase, runInterleaved, shrink } from "./fuzz/index.ts";
import type { Check } from "./fuzz/index.ts";
import { openMemoryHost } from "./host.ts";

const CASES = 150;

test("an undo never replaces what someone else wrote after the change it undoes", async () => {
  const check: Check = (setting, source) =>
    runInterleaved({ open: openMemoryHost }, setting, source);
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
