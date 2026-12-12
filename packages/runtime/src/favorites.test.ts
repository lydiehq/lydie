import { describe, expect, it } from "bun:test";

import { isLydieError } from "@lydie/contract";

import { createMemoryPorts } from "./memory/index.ts";
import { createRuntime } from "./runtime.ts";

const WS = "ws1";

function setup() {
  const ports = createMemoryPorts();
  let tick = Date.parse("2026-12-05T10:00:00.000Z");
  const runtime = createRuntime({
    ...ports,
    actor: { type: "user", id: "u1" },
    clock: { now: () => new Date((tick += 1000)) },
  });
  return { ports, runtime, ops: runtime.ops };
}

const ids = async (ops: ReturnType<typeof setup>["ops"]) =>
  (await ops.favorite.list({ workspaceId: WS })).favorites.map((f) => f.documentId);

describe("favorites", () => {
  it("lists them in the order they were added, once each", async () => {
    const { ops } = setup();
    const a = await ops.doc.create({ workspaceId: WS, title: "A" });
    const b = await ops.doc.create({ workspaceId: WS, title: "B" });
    await ops.favorite.add({ documentId: b.id });
    const first = await ops.favorite.add({ documentId: a.id });
    expect(await ops.favorite.add({ documentId: a.id })).toEqual(first);
    expect(await ids(ops)).toEqual([b.id, a.id]);

    expect(await ops.favorite.remove({ documentId: b.id })).toEqual({
      documentId: b.id,
      removed: true,
    });
    expect(await ops.favorite.remove({ documentId: b.id })).toEqual({
      documentId: b.id,
      removed: false,
    });
    expect(await ids(ops)).toEqual([a.id]);
  });

  it("undo of a removal puts it back in its place", async () => {
    const { ops, runtime } = setup();
    const a = await ops.doc.create({ workspaceId: WS, title: "A" });
    const b = await ops.doc.create({ workspaceId: WS, title: "B" });
    await ops.favorite.add({ documentId: a.id });
    await ops.favorite.add({ documentId: b.id });
    await ops.favorite.remove({ documentId: a.id });
    await runtime.history.undo();
    expect(await ids(ops)).toEqual([a.id, b.id]);
  });

  it("refuses a document in the trash, keeps one trashed later, and forgets a purged one", async () => {
    const { ops } = setup();
    const a = await ops.doc.create({ workspaceId: WS, title: "A" });
    const b = await ops.doc.create({ workspaceId: WS, title: "B" });
    await ops.favorite.add({ documentId: a.id });
    await ops.doc.delete({ id: b.id });
    const refused = await ops.favorite.add({ documentId: b.id }).catch((error: unknown) => error);
    expect(isLydieError(refused) && refused.code).toBe("not_found");

    await ops.doc.delete({ id: a.id });
    expect(await ids(ops)).toEqual([a.id]);
    await ops.doc.purge({ id: a.id });
    expect(await ids(ops)).toEqual([]);
  });
});
