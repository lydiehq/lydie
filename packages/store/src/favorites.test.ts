import { afterEach, describe, expect, it } from "bun:test";

import { createRuntime } from "@lydie/runtime";
import type { Runtime } from "@lydie/runtime";
import { createMemoryPorts } from "@lydie/runtime/memory";

import { queries } from "./queries.ts";
import { closeTestStores, openTestStore } from "./test-utils.ts";

const WS = "ws1";
const user = { type: "user", id: "u1" } as const;

afterEach(closeTestStores);

function deterministic() {
  let tick = Date.parse("2026-12-05T10:00:00.000Z");
  let n = 0;
  const uuid = () => `0193a5e2-7c3b-7000-8000-${String(n++).padStart(12, "0")}`;
  return { clock: { now: () => new Date((tick += 1000)) }, ids: { uuid } };
}

async function scenario(runtime: Runtime) {
  const { ops, history } = runtime;
  const a = await ops.doc.create({ workspaceId: WS, title: "A" });
  const b = await ops.doc.create({ workspaceId: WS, title: "B" });
  const c = await ops.doc.create({ workspaceId: WS, title: "C" });
  await ops.doc.create({ workspaceId: "ws2", title: "Elsewhere" });
  await ops.favorite.add({ documentId: c.id });
  await ops.favorite.add({ documentId: a.id });
  await ops.favorite.add({ documentId: b.id });
  await ops.favorite.add({ documentId: a.id });
  await ops.favorite.remove({ documentId: a.id });
  const removed = (await ops.favorite.list({ workspaceId: WS })).favorites;
  await history.undo();
  const restored = (await ops.favorite.list({ workspaceId: WS })).favorites;
  await ops.doc.delete({ id: b.id });
  await ops.doc.purge({ id: b.id });
  const purged = (await ops.favorite.list({ workspaceId: WS })).favorites;
  return { removed, restored, purged, order: [c.id, a.id, b.id] };
}

describe("favorites", () => {
  it("SQLite and memory ports agree", async () => {
    const { store } = await openTestStore();
    const sqlite = createRuntime({ ...store.ports, actor: user, ...deterministic() });
    const memory = createRuntime({ ...createMemoryPorts(), actor: user, ...deterministic() });
    const fromSqlite = await scenario(sqlite);
    expect(fromSqlite).toEqual(await scenario(memory));

    const [c, a, b] = fromSqlite.order as [string, string, string];
    expect(fromSqlite.removed.map((f) => f.documentId)).toEqual([c, b]);
    expect(fromSqlite.restored.map((f) => f.documentId)).toEqual([c, a, b]);
    expect(fromSqlite.purged.map((f) => f.documentId)).toEqual([c, a]);

    const live = await store.query(queries.favorites(WS));
    expect(live).toEqual(fromSqlite.purged);
  });
});
