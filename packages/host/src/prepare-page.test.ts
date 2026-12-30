import { afterEach, expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { pageHeadScreen } from "@lydie/contract/screens";
import { uuid } from "@lydie/runtime";
import { queries } from "@lydie/store";
import { openNodeStore } from "@lydie/store/node";

import { until } from "../test/until.ts";
import { assembleCore } from "./core-host.ts";
import { openLocalWorkspace } from "./local-workspace.ts";
import { pagePorts, settable } from "./page-ports.ts";
import { preparePage } from "./prepare-page.ts";

const cleanups: (() => unknown)[] = [];
afterEach(async () => {
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup();
});

test("a pressed row's screen finds the page, and whether it is in a collection, already read", async () => {
  const dir = mkdtempSync(join(tmpdir(), "lydie-prepare-"));
  cleanups.push(() => rmSync(dir, { recursive: true, force: true }));
  const store = await openNodeStore({ path: join(dir, "workspace.sqlite") });
  const workspace = await openLocalWorkspace(store);
  const core = await assembleCore(workspace, null);
  cleanups.push(() => core.close());
  const [parentId, id] = [uuid(), uuid()];
  const { runtime, workspaceId } = core;
  await runtime.execute("doc.create", { id: parentId, workspaceId, title: "Above" });
  await runtime.execute("doc.create", { id, workspaceId, parentId, title: "Below" });

  const asked: string[] = [];
  const { live } = core;
  const definition = (of: string) => {
    asked.push(of);
    return live.definition(of);
  };
  preparePage({ ...core, live: { ...live, definition } }, id);
  const page = core.live.get(queries.getDoc(id));
  await until(() => !page.getSnapshot().isLoading, "the page");
  await until(() => asked.includes(parentId), "the page's parent to be asked about");
  await until(
    () => asked.every((of) => !live.definition(of).getSnapshot().isLoading),
    "whether they are collections",
  );
  // As the screen's first render asks.
  expect(page.getSnapshot().data[0]?.document.title).toBe("Below");
  expect(core.live.definition(id).getSnapshot().isLoading).toBe(false);
  expect(core.live.definition(parentId).getSnapshot().isLoading).toBe(false);
  const head = pageHeadScreen(id, {
    ...pagePorts(core, () => ({ me: null, api: null })),
    views: core.live,
    context: settable({ me: "local", today: "2027-01-05", names: new Map() }),
  });
  await until(() => !core.live.get(queries.paths([id])).getSnapshot().isLoading, "its place");
  expect(head.state).toMatchObject({ phase: "ready", title: "Below", inside: "Above" });
  head.close();
});
