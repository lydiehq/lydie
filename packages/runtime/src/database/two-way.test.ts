import { describe, expect, it } from "bun:test";

import type { DatabaseProperty } from "@lydie/contract";

import { createMemoryPorts } from "../memory/index.ts";
import { createRuntime } from "../runtime.ts";
import { reconcileTwoWay } from "./two-way.ts";

const WS = "ws1";

function setup() {
  const ports = createMemoryPorts();
  let tick = Date.parse("2026-03-01T10:00:00.000Z");
  const runtime = createRuntime({
    ...ports,
    actor: { type: "user", id: "me" },
    clock: { now: () => new Date((tick += 1000)) },
  });
  const props = (id: string) => ports.state.docs.get(id)!.properties;
  return { ports, runtime, ops: runtime.ops, props };
}

// Projects and Tasks, with pages whose frontmatter was written elsewhere: a task names its project
// as a link before any relation exists (an Obsidian vault).
async function vault() {
  const ctx = setup();
  const { ops } = ctx;
  const projects = (await ops.database.create({ workspaceId: WS, title: "Projects" })).database;
  const tasks = (await ops.database.create({ workspaceId: WS, title: "Tasks" })).database;
  const page = (parentId: string, title: string, properties = {}) =>
    ops.doc.create({ workspaceId: WS, parentId, title, properties });
  const x = await page(projects.id, "Project X");
  const y = await page(projects.id, "Project Y");
  const write = await page(tasks.id, "Write", { Project: "[[Project X]]" });
  const review = await page(tasks.id, "Review", {
    Project: ["[[Projects/Project Y]]", "[[Nowhere]]"],
  });
  const idle = await page(tasks.id, "Idle");
  return { ...ctx, projects, tasks, x, y, write, review, idle };
}

async function addProject(v: Awaited<ReturnType<typeof vault>>, limit: "one" | "many" = "many") {
  const project = await v.ops.database.addProperty({
    databaseId: v.tasks.id,
    name: "Project",
    type: "relation",
    key: "Project",
    reverseName: "Tasks",
    config: { relation: { databaseId: v.projects.id, twoWay: true, limit } },
  });
  const reverse = (await v.ops.database.get({ id: v.projects.id })).properties.find(
    (p) => p.id === project.config.relation!.reversePropertyId,
  )!;
  return { project, reverse };
}

describe("two-way relations", () => {
  it("adding the property resolves links already in rows and fills the other side", async () => {
    const v = await vault();
    const { reverse } = await addProject(v);
    expect(reverse.key).toBe("Tasks");
    expect(v.props(v.write.id).Project).toEqual([v.x.id]);
    expect(v.props(v.review.id).Project).toEqual([v.y.id, "[[Nowhere]]"]);
    expect(v.props(v.x.id).Tasks).toEqual([v.write.id]);
    expect(v.props(v.y.id).Tasks).toEqual([v.review.id]);

    await v.runtime.history.undo();
    expect(v.props(v.write.id).Project).toBe("[[Project X]]");
    expect(v.props(v.review.id).Project).toEqual(["[[Projects/Project Y]]", "[[Nowhere]]"]);
    expect(v.props(v.x.id).Tasks).toBeUndefined();
    expect((await v.ops.database.get({ id: v.projects.id })).properties).not.toContainEqual(
      expect.objectContaining({ id: reverse.id }),
    );

    await v.runtime.history.redo();
    expect(v.props(v.write.id).Project).toEqual([v.x.id]);
    expect(v.props(v.x.id).Tasks).toEqual([v.write.id]);
  });

  it("turning a relation two-way backfills both sides, in one undo step", async () => {
    const v = await vault();
    const project = await v.ops.database.addProperty({
      databaseId: v.tasks.id,
      name: "Project",
      type: "relation",
      key: "Project",
      config: { relation: { databaseId: v.projects.id } },
    });
    expect(v.props(v.write.id).Project).toEqual([v.x.id]);
    await v.ops.database.updateProperty({
      id: project.id,
      config: { relation: { databaseId: v.projects.id, twoWay: true } },
    });
    const reverseKey = (await v.ops.database.get({ id: v.projects.id })).properties.find(
      (p) => p.type === "relation",
    )!.key;
    expect(v.props(v.x.id)[reverseKey]).toEqual([v.write.id]);
    await v.runtime.history.undo();
    expect(v.props(v.x.id)[reverseKey]).toBeUndefined();
    expect(v.props(v.write.id).Project).toEqual([v.x.id]);
    await v.runtime.history.redo();
    expect(v.props(v.x.id)[reverseKey]).toEqual([v.write.id]);
  });

  it("adopting an existing relation of the other database makes it point back, with the union", async () => {
    const v = await vault();
    const project = await v.ops.database.addProperty({
      databaseId: v.tasks.id,
      name: "Project",
      type: "relation",
      key: "Project",
      config: { relation: { databaseId: v.projects.id } },
    });
    const owners = await v.ops.database.addProperty({
      databaseId: v.projects.id,
      name: "Tasks",
      type: "relation",
      config: { relation: { databaseId: v.tasks.id } },
    });
    await v.ops.database.setValues({
      databaseId: v.projects.id,
      rowIds: [v.y.id],
      set: { [owners.id]: [v.idle.id] },
    });
    await v.ops.database.updateProperty({
      id: project.id,
      config: {
        relation: { databaseId: v.projects.id, twoWay: true, reversePropertyId: owners.id },
      },
    });
    const back = (await v.ops.database.get({ id: v.projects.id })).properties.find(
      (p) => p.id === owners.id,
    )!;
    expect(back.config.relation).toMatchObject({ twoWay: true, reversePropertyId: project.id });
    expect(v.props(v.x.id).Tasks).toEqual([v.write.id]);
    expect(v.props(v.y.id).Tasks).toEqual([v.idle.id, v.review.id]);
    expect(v.props(v.idle.id).Project).toEqual([v.y.id]);
  });

  it("a write of the same value repairs the other side", async () => {
    const v = await vault();
    const { project } = await addProject(v);
    // Drifted apart (written without the sync, as an older version could leave it).
    await v.ops.database.setValues({
      databaseId: v.projects.id,
      rowIds: [v.x.id],
      set: {},
      unset: [project.config.relation!.reversePropertyId!],
      exact: true,
    });
    expect(v.props(v.x.id).Tasks).toBeUndefined();
    await v.ops.database.setValues({
      databaseId: v.tasks.id,
      rowIds: [v.write.id],
      set: { [project.id]: [v.x.id] },
    });
    expect(v.props(v.x.id).Tasks).toEqual([v.write.id]);
    await v.runtime.history.undo();
    expect(v.props(v.x.id).Tasks).toBeUndefined();
  });

  it("doc.setProperties on a row changes the other side and undoes exactly", async () => {
    const v = await vault();
    await addProject(v);
    await v.ops.doc.setProperties({ id: v.write.id, set: { Project: [v.y.id] } });
    expect(v.props(v.x.id).Tasks).toBeUndefined();
    expect(v.props(v.y.id).Tasks).toEqual([v.review.id, v.write.id]);
    await v.ops.doc.setProperties({ id: v.review.id, set: {}, unset: ["Project"] });
    expect(v.props(v.y.id).Tasks).toEqual([v.write.id]);

    await v.runtime.history.undo();
    await v.runtime.history.undo();
    expect(v.props(v.write.id).Project).toEqual([v.x.id]);
    expect(v.props(v.x.id).Tasks).toEqual([v.write.id]);
    expect(v.props(v.y.id).Tasks).toEqual([v.review.id]);
  });

  it("undo restores a pair that was one-sided before exactly", async () => {
    const v = await vault();
    const { reverse } = await addProject(v);
    // One-sided: X lists Idle, Idle lists nothing.
    await v.ops.database.setValues({
      databaseId: v.projects.id,
      rowIds: [v.x.id],
      set: { [reverse.id]: [v.write.id, v.idle.id] },
      exact: true,
    });
    await v.ops.doc.setProperties({ id: v.idle.id, set: { Project: [v.x.id] } });
    expect(v.props(v.x.id).Tasks).toEqual([v.write.id, v.idle.id]);
    await v.runtime.history.undo();
    expect(v.props(v.idle.id).Project).toBeUndefined();
    expect(v.props(v.x.id).Tasks).toEqual([v.write.id, v.idle.id]);
  });

  it("a page created in a collection with relation values joins the other side", async () => {
    const v = await vault();
    await addProject(v);
    const added = await v.ops.doc.create({
      workspaceId: WS,
      parentId: v.tasks.id,
      title: "Ship",
      properties: { Project: [v.x.id] },
    });
    expect(v.props(v.x.id).Tasks).toEqual([v.write.id, added.id]);
    await v.runtime.history.undo();
    expect(v.props(v.x.id).Tasks).toEqual([v.write.id]);
  });

  it("limit one: the end that holds a link keeps it", async () => {
    const v = await vault();
    await v.ops.doc.setProperties({ id: v.idle.id, set: { Project: "[[Project X]]" } });
    await addProject(v, "one");
    // Write and Idle both name X; X lists both (Tasks is limit many).
    expect(v.props(v.x.id).Tasks).toEqual([v.write.id, v.idle.id]);
    expect(v.props(v.idle.id).Project).toEqual([v.x.id]);
  });

  it("a self-relation pairs its two properties, and a symmetric one with itself", async () => {
    const ctx = setup();
    const notes = (await ctx.ops.database.create({ workspaceId: WS, title: "Notes" })).database;
    const page = (title: string, properties = {}) =>
      ctx.ops.doc.create({ workspaceId: WS, parentId: notes.id, title, properties });
    const a = await page("A", { Parent: "[[B]]", Related: ["[[C]]", "[[A]]"] });
    const b = await page("B");
    const c = await page("C");
    await ctx.ops.database.addProperty({
      databaseId: notes.id,
      name: "Parent",
      type: "relation",
      key: "Parent",
      reverseName: "Children",
      config: { relation: { databaseId: notes.id, twoWay: true } },
    });
    expect(ctx.props(a.id).Parent).toEqual([b.id]);
    expect(ctx.props(b.id).Children).toEqual([a.id]);

    const related = await ctx.ops.database.addProperty({
      databaseId: notes.id,
      name: "Related",
      type: "relation",
      key: "Related",
      config: { relation: { databaseId: notes.id } },
    });
    await ctx.ops.database.updateProperty({
      id: related.id,
      config: { relation: { databaseId: notes.id, twoWay: true, reversePropertyId: related.id } },
    });
    expect(ctx.props(a.id).Related).toEqual([c.id, a.id]);
    expect(ctx.props(c.id).Related).toEqual([a.id]);
    await ctx.ops.doc.setProperties({ id: c.id, set: { Related: [b.id] } });
    expect(ctx.props(a.id).Related).toEqual([a.id]);
    expect(ctx.props(b.id).Related).toEqual([c.id]);
  });

  it("restoring a deleted side reconciles the pair; trashed rows are left alone", async () => {
    const v = await vault();
    const { reverse } = await addProject(v);
    await v.ops.database.deleteProperty({ id: reverse.id });
    await v.ops.doc.setProperties({ id: v.idle.id, set: { Project: [v.x.id] } });
    expect(v.props(v.x.id).Tasks).toEqual([v.write.id]);
    await v.ops.doc.delete({ id: v.review.id });
    await v.ops.database.restoreProperty({ id: reverse.id });
    expect(v.props(v.x.id).Tasks).toEqual([v.write.id, v.idle.id]);
    // Review is in the trash: Y keeps listing it, and it keeps Y.
    expect(v.props(v.y.id).Tasks).toEqual([v.review.id]);
    await v.runtime.history.undo();
    expect(v.props(v.x.id).Tasks).toEqual([v.write.id]);
  });
});

describe("reconcileTwoWay", () => {
  const side = (id: string, databaseId: string, key: string, limit: "one" | "many" = "many") =>
    ({
      id,
      databaseId,
      key,
      config: { relation: { databaseId: "", twoWay: true, reversePropertyId: null, limit } },
    }) as Pick<DatabaseProperty, "id" | "key" | "databaseId" | "config">;
  const row = (id: string, parentId: string, properties: Record<string, unknown>) => ({
    id,
    parentId,
    properties,
    deletedAt: null,
  });
  const pair = { forward: side("f", "T", "Project"), reverse: side("r", "P", "Tasks") };

  it("is the union of both ends", () => {
    const out = reconcileTwoWay(pair, [
      row("t1", "T", { Project: ["p1"] }),
      row("t2", "T", {}),
      row("p1", "P", { Tasks: ["t2", "gone"] }),
    ]);
    expect(Object.fromEntries(out)).toEqual({
      t2: { Project: ["p1"] },
      p1: { Tasks: ["t2", "gone", "t1"] },
    });
  });

  it("a link dropped by an edit elsewhere is dropped from the other end, unless that end changed too", () => {
    const rows = [row("t1", "T", { Project: [] }), row("p1", "P", { Tasks: ["t1"] })];
    const before = { Project: ["p1"] };
    expect(Object.fromEntries(reconcileTwoWay(pair, rows, new Map([["t1", before]])))).toEqual({
      p1: { Tasks: null },
    });
    const both = new Map<string, Record<string, unknown>>([
      ["t1", before],
      ["p1", { Tasks: ["t1", "t9"] }],
    ]);
    expect(Object.fromEntries(reconcileTwoWay(pair, rows, both))).toEqual({
      t1: { Project: ["p1"] },
    });
  });

  it("a limit-one end keeps what it holds and the other links leave the other end", () => {
    const limited = { forward: side("f", "T", "Project", "one"), reverse: pair.reverse };
    const out = reconcileTwoWay(limited, [
      row("t1", "T", { Project: ["p1"] }),
      row("t2", "T", {}),
      row("p1", "P", { Tasks: ["t1"] }),
      row("p2", "P", { Tasks: ["t1", "t2"] }),
      row("p3", "P", { Tasks: ["t2"] }),
    ]);
    expect(Object.fromEntries(out)).toEqual({
      t2: { Project: ["p2"] },
      p2: { Tasks: ["t2"] },
      p3: { Tasks: null },
    });
  });
});
