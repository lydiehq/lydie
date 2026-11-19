import { describe, expect, it } from "bun:test";

import { EDIT_MARKS_KEY } from "./handlers/thread.ts";
import { createMemoryPorts } from "./memory/index.ts";
import { createRuntime } from "./runtime.ts";

const WS = "ws1";
const user = { type: "user", id: "u1" } as const;
const agent = { type: "agent", id: "a1", app: "claude", onBehalfOf: "u1" } as const;
const AGENT_REF = "agent:claude:a1:u1";

const BODY = "The plan is ready.\n\nWe ship on Monday.\n";

function setup() {
  const ports = createMemoryPorts();
  let tick = Date.parse("2026-11-19T10:00:00.000Z");
  const runtime = createRuntime({
    ...ports,
    actor: user,
    clock: { now: () => new Date((tick += 1000)) },
  });
  const session = runtime.as(agent, "*", { sessionId: "mcp-1" });
  return { ports, runtime, ops: runtime.ops, session };
}

async function marksOf(ops: ReturnType<typeof setup>["ops"], documentId: string) {
  const { threads } = await ops.thread.list({ documentId, kind: "edit" });
  return threads;
}

describe("edit marks (pencil)", () => {
  it("marks each passage an agent wrote into a page", async () => {
    const { ops, session, ports } = setup();
    const doc = await ops.doc.create({ workspaceId: WS, title: "Plan", markdown: BODY });
    await session.doc.update({
      id: doc.id,
      edits: [
        { type: "insertAfter", oldStr: "The plan is ready.", newStr: " It covers sync too." },
        { type: "append", newStr: "Ask Maya first." },
      ],
    });
    const marks = await marksOf(ops, doc.id);
    expect(marks.map((m) => m.anchor?.quote)).toEqual(["It covers sync too.", "Ask Maya first."]);
    expect(marks[0]).toMatchObject({
      kind: "edit",
      body: "",
      createdBy: AGENT_REF,
      sessionId: "mcp-1",
      resolvedAt: null,
    });
    expect(marks[0]!.anchor?.prefix).toBe("The plan is ready. ");
    // Events as any new thread, but no activity rows of their own.
    const created = ports.events.published.filter((e) => e.type === "thread.created");
    expect(created).toHaveLength(2);
    expect(ports.state.activity.some((a) => a.type === "thread.created")).toBe(false);
    // The log carries the marks, so a replay records the same ones.
    const logged = ports.state.oplog.at(-1)!;
    expect(logged.operation).toBe("doc.updateBody");
    expect((logged.input as Record<string, unknown>)[EDIT_MARKS_KEY]).toEqual(
      marks.map((m) => ({ id: m.id, ...m.anchor })),
    );
  });

  it("marks nothing for a person, or on a page that had no body", async () => {
    const { ops, session } = setup();
    const mine = await ops.doc.create({ workspaceId: WS, title: "Mine", markdown: BODY });
    await ops.doc.updateBody({ id: mine.id, markdown: `${BODY}\nMore from me.\n` });
    expect(await marksOf(ops, mine.id)).toEqual([]);

    const empty = await ops.doc.create({ workspaceId: WS, title: "Empty" });
    await session.doc.updateBody({ id: empty.id, markdown: "All of it by the agent." });
    expect(await marksOf(ops, empty.id)).toEqual([]);
    const created = await session.doc.create({ workspaceId: WS, title: "New", markdown: BODY });
    expect(await marksOf(ops, created.id)).toEqual([]);
  });

  it("are not notes: doc.get and the default thread list leave them out", async () => {
    const { ops, session } = setup();
    const doc = await ops.doc.create({ workspaceId: WS, title: "Plan", markdown: BODY });
    const note = await ops.thread.create({ documentId: doc.id, body: "Checked." });
    await session.doc.updateBody({ id: doc.id, edits: [{ type: "append", newStr: "Added." }] });
    expect((await ops.doc.get({ id: doc.id })).threads?.map((t) => t.id)).toEqual([note.id]);
    const { threads } = await ops.thread.list({ documentId: doc.id });
    expect(threads.map((t) => t.id)).toEqual([note.id]);
    expect(await marksOf(ops, doc.id)).toHaveLength(1);
  });

  it("cannot be created by a caller", async () => {
    const { ops, session } = setup();
    const doc = await ops.doc.create({ workspaceId: WS, title: "Plan", markdown: BODY });
    await expect(
      // @ts-expect-error -- edit is not a kind callers may start
      session.thread.create({ documentId: doc.id, kind: "edit", body: "x", quote: "plan" }),
    ).rejects.toMatchObject({ code: "invalid_input" });
  });

  it("keeping one resolves it", async () => {
    const { ops, session } = setup();
    const doc = await ops.doc.create({ workspaceId: WS, title: "Plan", markdown: BODY });
    await session.doc.updateBody({ id: doc.id, edits: [{ type: "append", newStr: "Added." }] });
    const [mark] = await marksOf(ops, doc.id);
    await ops.thread.resolve({ id: mark!.id });
    expect(await marksOf(ops, doc.id)).toEqual([]);
  });

  it("go away when the write is undone, and come back with redo", async () => {
    const { ops, session, runtime, ports } = setup();
    const doc = await ops.doc.create({ workspaceId: WS, title: "Plan", markdown: BODY });
    await session.doc.updateBody({ id: doc.id, edits: [{ type: "append", newStr: "Added." }] });
    expect(await marksOf(ops, doc.id)).toHaveLength(1);
    // The agent's own undo stack.
    expect(await runtime.history.undo(`actor:${AGENT_REF}`)).toBe(true);
    expect(ports.state.bodies.get(doc.id)?.markdown).toBe(BODY);
    expect(await marksOf(ops, doc.id)).toEqual([]);
    expect(await runtime.history.redo(`actor:${AGENT_REF}`)).toBe(true);
    expect(await marksOf(ops, doc.id)).toHaveLength(1);
  });

  it("go away with the agent's session undo, which marks nothing it puts back", async () => {
    const { ops, session, ports } = setup();
    const doc = await ops.doc.create({ workspaceId: WS, title: "Plan", markdown: BODY });
    await session.doc.updateBody({ id: doc.id, edits: [{ type: "append", newStr: "Added." }] });
    await session.doc.updateBody({
      id: doc.id,
      edits: [{ type: "replace", oldStr: "We ship on Monday.", newStr: "We ship on Friday." }],
    });
    expect(await marksOf(ops, doc.id)).toHaveLength(2);
    const result = await session.history.undoSession({ sessionId: "mcp-1" });
    expect(result.skipped).toEqual([]);
    expect(ports.state.bodies.get(doc.id)?.markdown).toBe(BODY);
    expect(await marksOf(ops, doc.id)).toEqual([]);
    expect([...ports.state.threads.values()].every((t) => t.deletedAt !== null)).toBe(true);
  });

  it("follow the other writes that go through the body: rows and inbox captures", async () => {
    const { ops, session } = setup();
    const tasks = await ops.database.create({ workspaceId: WS, title: "Tasks" });
    const { rows } = await ops.database.writeRows({
      databaseId: tasks.database.id,
      rows: [{ title: "Ship", markdown: BODY }],
    });
    const row = rows[0]!.id;
    await session.database.writeRows({
      databaseId: tasks.database.id,
      rows: [{ id: row, markdown: `${BODY}\nCheck the release notes.\n` }],
    });
    expect((await marksOf(ops, row)).map((m) => m.anchor?.quote)).toEqual([
      "Check the release notes.",
    ]);

    const inbox = await ops.doc.create({ workspaceId: WS, title: "Inbox", markdown: "- first\n" });
    await session.inbox.capture({ workspaceId: WS, markdown: "Call the bank" });
    expect((await marksOf(ops, inbox.id)).map((m) => m.anchor?.quote)).toEqual(["Call the bank"]);
  });
});
