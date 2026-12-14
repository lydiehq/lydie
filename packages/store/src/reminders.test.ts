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

const body = (when: string) => `Call the bank [Fri](lydie:remind/${when}) about the loan\n`;

async function scenario(runtime: Runtime) {
  const { ops } = runtime;
  const list = async (includeDismissed = false) =>
    (await ops.reminder.list({ workspaceId: WS, includeDismissed })).reminders;
  const a = await ops.doc.create({
    workspaceId: WS,
    title: "A",
    markdown: body("2026-12-20T09:00Z"),
  });
  const b = await ops.doc.create({
    workspaceId: WS,
    title: "B",
    markdown: body("2026-12-10T09:00Z"),
  });
  await ops.doc.create({
    workspaceId: "ws2",
    title: "Elsewhere",
    markdown: body("2026-12-01T09:00Z"),
  });
  const set = await list();
  await ops.reminder.dismiss({ id: set[0]!.id });
  await ops.doc.updateBody({ id: b.id, markdown: `Later\n\n${body("2026-12-10T09:00Z")}` });
  const dismissed = await list();
  const all = await list(true);
  await ops.doc.updateBody({ id: a.id, markdown: body("2026-12-21T09:00Z") });
  await ops.doc.delete({ id: b.id });
  const moved = await list(true);
  return { set, dismissed, all, moved, order: [a.id, b.id] };
}

describe("reminders", () => {
  it("SQLite and memory ports agree", async () => {
    const { store } = await openTestStore();
    const sqlite = createRuntime({ ...store.ports, actor: user, ...deterministic() });
    const memory = createRuntime({ ...createMemoryPorts(), actor: user, ...deterministic() });
    const fromSqlite = await scenario(sqlite);
    expect(fromSqlite).toEqual(await scenario(memory));

    const [a, b] = fromSqlite.order as [string, string];
    expect(fromSqlite.set.map((r) => r.documentId)).toEqual([b, a]);
    expect(fromSqlite.dismissed.map((r) => r.documentId)).toEqual([a]);
    expect(fromSqlite.all.map((r) => r.dismissedAt !== null)).toEqual([true, false]);
    expect(fromSqlite.moved.map((r) => r.at)).toEqual(["2026-12-21T09:00:00.000Z"]);

    expect(await store.query(queries.reminders(WS, { includeDismissed: true }))).toEqual(
      fromSqlite.moved,
    );
  });

  it("a synced store leaves deriving them to the core", async () => {
    const { store } = await openTestStore("synced");
    const { ops } = createRuntime({ ...store.ports, actor: user, ...deterministic() });
    await ops.doc.create({ workspaceId: WS, title: "A", markdown: body("2026-12-20T09:00Z") });
    expect((await ops.reminder.list({ workspaceId: WS })).reminders).toEqual([]);
  });
});
