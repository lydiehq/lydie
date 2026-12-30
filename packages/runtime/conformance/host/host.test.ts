import { afterAll, describe, expect, test } from "bun:test";

import { hostCases, runHostCase } from "./index.ts";
import { serveHostSuite } from "./server.ts";

const server = await serveHostSuite();
afterAll(() => server.stop());

describe("what a host supplies, in Bun", () => {
  for (const each of hostCases)
    test(`${each.global}: ${each.name}`, async () => {
      expect((await runHostCase(each, globalThis, server.address)).detail).toBeNull();
    });
});
