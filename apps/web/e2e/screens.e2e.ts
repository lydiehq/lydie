// The contracts' recordings on the web app, in headless Chromium: `bun run test:e2e:screens` (builds first).
import { afterAll, beforeAll, expect, test } from "bun:test";
import { readdirSync } from "node:fs";

import type { Browser } from "playwright";

import { RECORDINGS } from "../../../scripts/screens/recordings.ts";
import { launch, startServer } from "./helpers.ts";
import type { Server } from "./helpers.ts";
import { play } from "./screens/replay.ts";
import type { Reading } from "./screens/replay.ts";
import { trash } from "./screens/trash.ts";

const readings = { trash } as Record<string, Reading<never, never, { type: string }>>;

let server: Server;
let browser: Browser;

beforeAll(async () => {
  server = await startServer(undefined, ".e2e/screens");
  browser = await launch();
});
afterAll(async () => {
  await browser?.close();
  await server?.stop();
});

for (const [screen, reading] of Object.entries(readings))
  for (const file of readdirSync(RECORDINGS).filter((each) => each.startsWith(`${screen}-`))) {
    const name = file.replace(/\.json$/, "");
    test(name, async () => {
      const { wrong, compared, steps } = await play(browser, server.url, name, reading);
      console.log(`REPLAY ${name}: ${steps} steps, ${compared} things compared`);
      expect(wrong).toEqual([]);
    });
  }
