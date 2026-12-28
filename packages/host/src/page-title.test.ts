import { afterEach, expect, spyOn, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { pageHeadScreen } from "@lydie/contract/screens";
import { openNodeStore } from "@lydie/store/node";

import { until } from "../test/until.ts";
import { assembleCore } from "./core-host.ts";
import { openLocalWorkspace } from "./local-workspace.ts";
import { pagePorts, settable } from "./page-ports.ts";

const cleanups: (() => unknown)[] = [];
afterEach(async () => {
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup();
});

// Known to fail: the title goes back to the stored one and what was typed is gone. `saveOrDrop` in
// contract/src/screens/page-head/screen.ts has to keep the draft unsaved. Make it `test` with the fix.
test.failing(
  "a title that could not be saved stays as typed, and is saved the next time",
  async () => {
    const dir = mkdtempSync(join(tmpdir(), "lydie-title-"));
    cleanups.push(() => rmSync(dir, { recursive: true, force: true }));
    const store = await openNodeStore({ path: join(dir, "workspace.sqlite") });
    const core = await assembleCore(await openLocalWorkspace(store), null);
    cleanups.push(() => core.close());
    const { runtime, workspaceId } = core;
    const { id } = await runtime.ops.doc.create({ workspaceId, title: "Before" });
    const head = pageHeadScreen(id, {
      ...pagePorts(core, () => ({ me: null, api: null })),
      views: core.live,
      context: settable({ me: "local", today: "2027-01-05", names: new Map() }),
    });
    cleanups.push(() => head.close());
    const told: unknown[] = [];
    cleanups.push(head.onEffect((effect) => told.push(effect)));
    cleanups.push(head.subscribe(() => {}));
    await until(() => head.state.titleText === "Before", "the page");

    const broken = spyOn(runtime, "execute").mockRejectedValue(new Error("The disk is full"));
    cleanups.push(() => broken.mockRestore());
    head.dispatch({ type: "typeTitle", text: "What I typed" });
    head.dispatch({ type: "leaveTitle" });
    await until(() => told.length > 0, "the message");
    expect(head.state.titleText).toBe("What I typed");
    broken.mockRestore();
    head.dispatch({ type: "leaveTitle" });
    const stored = async () => (await store.getDoc(id))?.document.title;
    await until(async () => (await stored()) === "What I typed", "the title", 3_000);
  },
);
