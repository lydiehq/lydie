import { describe, expect, it } from "bun:test";

import { isLydieError } from "@lydie/contract";

import { createMemoryPorts } from "./memory/index.ts";
import { createRuntime } from "./runtime.ts";
import { syncedBlockTitle } from "./synced-block.ts";

const WS = "ws1";

function setup() {
  const ports = createMemoryPorts();
  const runtime = createRuntime({ ...ports, actor: { type: "user", id: "u1" } });
  return { ports, runtime, ops: runtime.ops };
}

async function errorOf(promise: Promise<unknown>) {
  try {
    await promise;
  } catch (error) {
    if (isLydieError(error)) return error.code;
    throw error;
  }
  throw new Error("expected an error");
}

describe("syncedBlockTitle", () => {
  it("takes the first heading, else the first line, without its Markdown", () => {
    expect(syncedBlockTitle("Intro\n\n## Checklist\n\n- [ ] Water plants\n")).toBe("Checklist");
    expect(syncedBlockTitle("- [x] **Water** the [[Plants|plants]]\n")).toBe("Water the plants");
    expect(syncedBlockTitle("> [!note] Read: this #now ^b1\n")).toBe("Read this now");
    expect(syncedBlockTitle("```js\nx\n```\nAfter")).toBe("x");
    expect(syncedBlockTitle("")).toBe("Synced block");
    expect(syncedBlockTitle("  \n")).toBe("Synced block");
  });

  it("cuts a long line at a word", () => {
    const title = syncedBlockTitle(`${"word ".repeat(30)}end`);
    expect(title.length).toBeLessThanOrEqual(60);
    expect(title.endsWith("word")).toBe(true);
  });
});

describe("doc.createSyncedBlock", () => {
  it("creates a page under the document with the content and returns its embed", async () => {
    const { ops } = setup();
    const page = await ops.doc.create({ workspaceId: WS, title: "Weekly" });
    const result = await ops.doc.createSyncedBlock({
      id: page.id,
      markdown: "## Checklist\n\n- [ ] Water plants",
    });
    expect(result.document).toMatchObject({ parentId: page.id, title: "Checklist" });
    expect(result.embed).toBe("![[Checklist]]");
    const got = await ops.doc.get({ id: result.document.id });
    expect(got.body?.markdown).toBe("## Checklist\n\n- [ ] Water plants\n");
  });

  it("names it by its path when another page has the title, and keeps sibling titles apart", async () => {
    const { ops } = setup();
    await ops.doc.create({ workspaceId: WS, title: "Checklist" });
    const page = await ops.doc.create({ workspaceId: WS, title: "Weekly" });
    const first = await ops.doc.createSyncedBlock({ id: page.id, markdown: "# Checklist" });
    expect(first.document.title).toBe("Checklist");
    expect(first.embed).toBe("![[Weekly/Checklist]]");
    const second = await ops.doc.createSyncedBlock({ id: page.id, markdown: "# Checklist" });
    expect(second.document.title).toBe("Checklist 1");
    expect(second.embed).toBe("![[Checklist 1]]");
  });

  it("falls back to the id when a title on the path cannot be written in one", async () => {
    const { ops } = setup();
    await ops.doc.create({ workspaceId: WS, title: "Notes" });
    const page = await ops.doc.create({ workspaceId: WS, title: "Q1/Q2 plans" });
    const result = await ops.doc.createSyncedBlock({ id: page.id, markdown: "Notes" });
    expect(result.embed).toBe(`![[${result.document.id}]]`);
  });

  it("with oldStr moves that text into the block and leaves the embed, as one undo step", async () => {
    const { ops, runtime, ports } = setup();
    const page = await ops.doc.create({
      workspaceId: WS,
      title: "Weekly",
      markdown: "Intro\n\n## Checklist\n\n- [ ] Water plants\n\nOutro\n",
    });
    runtime.history.clear();
    const before = ports.state.oplog.length;
    const result = await ops.doc.createSyncedBlock({
      id: page.id,
      oldStr: "## Checklist\n\n- [ ] Water plants",
    });
    expect(result.embed).toBe("![[Checklist]]");
    expect((await ops.doc.get({ id: page.id })).body?.markdown).toBe(
      "Intro\n\n![[Checklist]]\n\nOutro\n",
    );
    expect((await ops.doc.get({ id: result.document.id })).body?.markdown).toBe(
      "## Checklist\n\n- [ ] Water plants\n",
    );
    // The embed resolves to the new page, so it is listed among its backlinks.
    const { backlinks } = await ops.doc.backlinks({ id: result.document.id });
    expect(backlinks.map((b) => [b.source.id, b.kind])).toEqual([[page.id, "embed"]]);
    expect(ports.state.oplog.slice(before).map((e) => e.operation)).toEqual([
      "doc.create",
      "doc.updateBody",
    ]);

    expect(await runtime.history.undo()).toBe(true);
    expect((await ops.doc.get({ id: page.id })).body?.markdown).toBe(
      "Intro\n\n## Checklist\n\n- [ ] Water plants\n\nOutro\n",
    );
    expect((await ops.doc.get({ id: result.document.id })).document.deletedAt).not.toBeNull();
  });

  it("writes nothing when oldStr is not in the body exactly once", async () => {
    const { ops } = setup();
    const page = await ops.doc.create({ workspaceId: WS, title: "P", markdown: "a\n\na\n" });
    expect(await errorOf(ops.doc.createSyncedBlock({ id: page.id, oldStr: "b" }))).toBe(
      "invalid_input",
    );
    expect(await errorOf(ops.doc.createSyncedBlock({ id: page.id, oldStr: "a" }))).toBe(
      "invalid_input",
    );
    const { entries } = await ops.doc.listChildren({ workspaceId: WS, parentId: page.id });
    expect(entries).toEqual([]);
  });

  it("needs markdown or oldStr, and a live page", async () => {
    const { ops } = setup();
    const page = await ops.doc.create({ workspaceId: WS, title: "P" });
    expect(await errorOf(ops.doc.createSyncedBlock({ id: page.id } as never))).toBe(
      "invalid_input",
    );
    await ops.doc.delete({ id: page.id });
    expect(await errorOf(ops.doc.createSyncedBlock({ id: page.id, markdown: "x" }))).toBe(
      "not_found",
    );
  });

  it("an empty block is an empty page", async () => {
    const { ops } = setup();
    const page = await ops.doc.create({ workspaceId: WS, title: "P" });
    const result = await ops.doc.createSyncedBlock({ id: page.id, markdown: "" });
    expect(result.document.title).toBe("Synced block");
    expect((await ops.doc.get({ id: result.document.id })).body?.markdown ?? "").toBe("");
  });

  it("a row made from a template that holds one shows the same block", async () => {
    const { ops } = setup();
    const db = await ops.database.create({ workspaceId: WS, title: "Tasks" });
    const template = await ops.doc.create({
      workspaceId: WS,
      parentId: db.database.id,
      title: "Weekly template",
    });
    await ops.database.update({ id: db.database.id, templateIds: [template.id] });
    const synced = await ops.doc.createSyncedBlock({
      id: template.id,
      markdown: "## Routine\n\n- [ ] Review",
    });
    await ops.doc.updateBody({ id: template.id, markdown: `${synced.embed}\n` });
    const row = await ops.database.createRow({
      databaseId: db.database.id,
      templateId: template.id,
      title: "Week 1",
    });
    expect((await ops.doc.get({ id: row.id })).body?.markdown).toBe(`${synced.embed}\n`);
    const links = await ops.doc.outgoingLinks({ id: row.id });
    expect(links.links.map((l) => [l.kind, l.target?.id])).toEqual([["embed", synced.document.id]]);
  });
});
