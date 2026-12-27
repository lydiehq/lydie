import { describe, expect, it } from "bun:test";

import { createMemoryPorts } from "./memory/index.ts";
import type { Db, DbTx } from "./ports.ts";
import { createRuntime } from "./runtime.ts";

const WS = "ws1";

function setup({ withPort = true } = {}) {
  const ports = createMemoryPorts();
  const strip = <T extends { docs: object }>(tx: T): T => {
    const docs: Partial<DbTx["docs"]> = { ...tx.docs };
    delete docs.withPropertyValue;
    return { ...tx, docs };
  };
  const db: Db = withPort
    ? ports.db
    : {
        read: (fn) => ports.db.read((tx) => fn(strip(tx))),
        write: (fn) => ports.db.write((tx) => fn(strip(tx))),
      };
  const runtime = createRuntime({ ...ports, db, actor: { type: "user", id: "u1" } });
  return { ports, runtime, ops: runtime.ops };
}

async function fixture(options?: { withPort?: boolean }) {
  const s = setup(options);
  const { ops } = s;
  const a = await ops.doc.create({ workspaceId: WS, title: "A", properties: { tags: ["x", "y"] } });
  const b = await ops.doc.create({
    workspaceId: WS,
    title: "B",
    properties: { tags: ["x"], k: 1 },
  });
  const c = await ops.doc.create({ workspaceId: WS, title: "C", properties: { tags: "x" } });
  const other = await ops.doc.create({ workspaceId: WS, title: "D", properties: { tags: ["y"] } });
  const trashed = await ops.doc.create({
    workspaceId: WS,
    title: "E",
    properties: { tags: ["x"] },
  });
  await ops.doc.delete({ id: trashed.id });
  const elsewhere = await ops.doc.create({
    workspaceId: "ws2",
    title: "F",
    properties: { tags: ["x"] },
  });
  // A collection that owns `tags` keeps its rows' option; one that does not, does not.
  const owning = await ops.database.create({ workspaceId: WS, title: "Owning" });
  await ops.database.addProperty({
    databaseId: owning.database.id,
    name: "tags",
    type: "multiSelect",
    config: { options: [{ name: "x" }] },
  });
  const owned = await ops.doc.create({
    workspaceId: WS,
    parentId: owning.database.id,
    title: "Owned",
    properties: { tags: ["x"] },
  });
  const plain = await ops.database.create({ workspaceId: WS, title: "Plain" });
  const row = await ops.doc.create({
    workspaceId: WS,
    parentId: plain.database.id,
    title: "Row",
    properties: { tags: ["x"] },
  });
  s.runtime.history.clear();
  const props = async (id: string) =>
    (await ops.doc.get({ id, includeBody: false })).document.properties;
  return { ...s, a, b, c, other, trashed, elsewhere, owned, row, props };
}

describe("doc.deletePropertyValue", () => {
  for (const withPort of [true, false]) {
    it(`removes the value from every page outside an owning collection${withPort ? "" : " (no port)"}`, async () => {
      const f = await fixture({ withPort });
      const before = f.ports.state.oplog.length;
      const { updated } = await f.ops.doc.deletePropertyValue({
        workspaceId: WS,
        key: "tags",
        value: "x",
      });

      expect(new Set(updated)).toEqual(new Set([f.a.id, f.b.id, f.c.id, f.row.id]));
      expect(await f.props(f.a.id)).toEqual({ tags: ["y"] });
      expect(await f.props(f.b.id)).toEqual({ k: 1 });
      expect(await f.props(f.c.id)).toEqual({});
      expect(await f.props(f.other.id)).toEqual({ tags: ["y"] });
      expect(await f.props(f.owned.id)).toEqual({ tags: ["x"] });
      expect(await f.props(f.row.id)).toEqual({});
      expect(await f.props(f.trashed.id)).toEqual({ tags: ["x"] });
      expect(await f.props(f.elsewhere.id)).toEqual({ tags: ["x"] });
      expect(new Set(f.ports.state.oplog.slice(before).map((e) => e.operation))).toEqual(
        new Set(["doc.setProperties"]),
      );
    });
  }

  it("is one undo step", async () => {
    const f = await fixture();
    await f.ops.doc.deletePropertyValue({ workspaceId: WS, key: "tags", value: "x" });
    expect(await f.runtime.history.undo()).toBe(true);
    expect(await f.props(f.a.id)).toEqual({ tags: ["x", "y"] });
    expect(await f.props(f.b.id)).toEqual({ tags: ["x"], k: 1 });
    expect(await f.props(f.c.id)).toEqual({ tags: "x" });
    expect(await f.props(f.row.id)).toEqual({ tags: ["x"] });
    expect(f.runtime.history.canUndo()).toBe(false);
  });

  it("changes nothing when no page has the value", async () => {
    const f = await fixture();
    const { updated } = await f.ops.doc.deletePropertyValue({
      workspaceId: WS,
      key: "tags",
      value: "nope",
    });
    expect(updated).toEqual([]);
    expect(f.runtime.history.canUndo()).toBe(false);
  });
});
