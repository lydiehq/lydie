import { afterEach, expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { openNodeStore } from "@lydie/store/node";

import { expectKilled } from "./killed.ts";

const cleanups: (() => unknown)[] = [];
afterEach(async () => {
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup();
});

const PAGE = "0198f000-0000-7000-8000-000000000001";
// As for the text of shared pages, `SURVIVES_MS` in packages/sync/simulation/facts.ts.
const SURVIVES_MS = 1_500;

test("text the core has had for a second and a half survives a kill", async () => {
  const dir = mkdtempSync(join(tmpdir(), "lydie-typing-kill-"));
  cleanups.push(() => rmSync(dir, { recursive: true, force: true }));
  const script = join(import.meta.dir, "typing-crash.ts");
  const app = Bun.spawn([process.execPath, script, dir, PAGE, String(SURVIVES_MS)], {
    stderr: "inherit",
  });
  await app.exited;
  expectKilled(app);

  const store = await openNodeStore({ path: join(dir, "workspace.sqlite") });
  cleanups.push(() => store.close());
  expect((await store.getDoc(PAGE))?.body?.markdown).toBe("Hello there, how are you\n");
});
