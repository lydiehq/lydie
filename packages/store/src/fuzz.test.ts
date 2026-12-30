import { afterAll, beforeAll, expect, test } from "bun:test";

import { findings, openMemoryHost, workspaceSeed } from "@lydie/runtime/conformance";
import type { OpenHost } from "@lydie/runtime/conformance";
import { readSeed } from "@lydie/runtime/conformance/files";
import { randomCase, runBoth, runUndone, signature } from "@lydie/runtime/conformance/fuzz";
import type { Failure } from "@lydie/runtime/conformance/fuzz";

import { reusedStores } from "../test/conformance-host.ts";
import { closeTestStores, openTestStore } from "./test-utils.ts";

const CASES = 12;
let open: OpenHost;
beforeAll(async () => {
  open = await reusedStores(async (mode) => (await openTestStore(mode)).store);
});
afterAll(closeTestStores);

const known = findings((await workspaceSeed()).ids).flatMap((f) => f.signature ?? []);
const isKnown = (failure: Failure) => known.some((pattern) => pattern.test(signature(failure)));

const settings = Array.from({ length: CASES }, (_, i) => ({
  at: i + 1,
  setting: {
    mode: i % 2 ? "hosted" : "local",
    seed: i % 4 === 3 ? null : readSeed("workspace"),
  } as const,
}));

test("random operations end the same on SQLite and in memory", async () => {
  for (const { at, setting } of settings) {
    const { failure } = await randomCase(
      (s, source) => runBoth({ open: openMemoryHost }, { open }, s, source, isKnown),
      setting,
      at,
      25,
    );
    expect({ at, failure }).toEqual({ at, failure: null });
  }
}, 60_000);

test("undo and redo of random operations bring back what was there", async () => {
  for (const { at, setting } of settings) {
    const { failure } = await randomCase(
      (s, source) => runUndone({ open: openMemoryHost }, s, source, isKnown),
      setting,
      at,
      25,
    );
    expect({ at, failure }).toEqual({ at, failure: null });
  }
}, 60_000);
