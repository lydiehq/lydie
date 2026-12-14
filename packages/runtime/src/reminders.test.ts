import { describe, expect, it } from "bun:test";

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
  return { runtime, ops: runtime.ops };
}

const list = async (ops: ReturnType<typeof setup>["ops"], includeDismissed = false) =>
  (await ops.reminder.list({ workspaceId: WS, includeDismissed })).reminders;

const body = (when: string) => `Call the bank [Fri](lydie:remind/${when}) about the loan ^b1\n`;

describe("reminders", () => {
  it("follows the text: set, moved and removed with the link", async () => {
    const { ops } = setup();
    const doc = await ops.doc.create({
      workspaceId: WS,
      title: "A",
      markdown: body("2026-12-20T09:00+01:00"),
    });
    const [first] = await list(ops);
    expect(first).toMatchObject({
      documentId: doc.id,
      at: "2026-12-20T08:00:00.000Z",
      ref: "lydie:remind/2026-12-20T09:00+01:00",
      text: "Call the bank about the loan",
      blockId: "b1",
      dismissedAt: null,
    });

    await ops.doc.updateBody({
      id: doc.id,
      markdown: `Intro\n\n${body("2026-12-20T09:00+01:00")}`,
    });
    expect((await list(ops)).map((r) => r.id)).toEqual([first!.id]);

    await ops.doc.updateBody({ id: doc.id, markdown: body("2026-12-21T09:00+01:00") });
    const [moved] = await list(ops);
    expect(moved!.at).toBe("2026-12-21T08:00:00.000Z");
    expect(moved!.id).not.toBe(first!.id);

    await ops.doc.updateBody({ id: doc.id, markdown: "Nothing to remember\n" });
    expect(await list(ops)).toEqual([]);
  });

  it("keeps a dismissal while the time stands, and a new time is due again", async () => {
    const { ops, runtime } = setup();
    const doc = await ops.doc.create({
      workspaceId: WS,
      title: "A",
      markdown: body("2026-12-20T09:00Z"),
    });
    const [reminder] = await list(ops);
    const dismissed = await ops.reminder.dismiss({ id: reminder!.id });
    expect(dismissed.dismissedAt).not.toBeNull();
    expect(await list(ops)).toEqual([]);

    await ops.doc.updateBody({ id: doc.id, markdown: `${body("2026-12-20T09:00Z")}\nMore\n` });
    expect(await list(ops)).toEqual([]);
    expect((await list(ops, true)).map((r) => r.id)).toEqual([reminder!.id]);

    await runtime.history.undo();
    await runtime.history.undo();
    expect((await list(ops)).map((r) => r.id)).toEqual([reminder!.id]);

    await ops.reminder.dismiss({ id: reminder!.id });
    await ops.doc.updateBody({ id: doc.id, markdown: body("2026-12-22T09:00Z") });
    expect((await list(ops)).map((r) => r.at)).toEqual(["2026-12-22T09:00:00.000Z"]);
  });

  it("lists soonest first, without pages in the trash, and forgets a purged page", async () => {
    const { ops } = setup();
    const late = await ops.doc.create({
      workspaceId: WS,
      title: "Late",
      markdown: body("2026-12-30T09:00Z"),
    });
    const soon = await ops.doc.create({
      workspaceId: WS,
      title: "Soon",
      markdown: body("2026-12-10T09:00Z"),
    });
    expect((await list(ops)).map((r) => r.documentId)).toEqual([soon.id, late.id]);

    await ops.doc.delete({ id: soon.id });
    expect((await list(ops)).map((r) => r.documentId)).toEqual([late.id]);
    await ops.doc.restore({ id: soon.id });
    expect(await list(ops)).toHaveLength(2);

    await ops.doc.delete({ id: soon.id });
    await ops.doc.purge({ id: soon.id });
    expect((await list(ops, true)).map((r) => r.documentId)).toEqual([late.id]);
  });

  it("ignores links in code and times it cannot read", async () => {
    const { ops } = setup();
    await ops.doc.create({
      workspaceId: WS,
      title: "A",
      markdown:
        "`[x](lydie:remind/2026-12-20T09:00Z)`\n\n[y](lydie:remind/soon)\n\n" +
        "[z](lydie:remind/2026-12-24)\n",
    });
    expect((await list(ops)).map((r) => r.ref)).toEqual(["lydie:remind/2026-12-24"]);
  });
});
