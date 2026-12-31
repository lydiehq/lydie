import { describe, expect, it } from "bun:test";

import { LydieError } from "@lydie/contract";
import type { Actor, AutomationInput } from "@lydie/contract";

import { createMemoryPorts } from "../memory/index.ts";
import { createRuntime } from "../runtime.ts";
import { AUTOMATION_KEY, shifted, titleFrom, triggers } from "./automations.ts";

const WS = "ws1";
const user = { type: "user", id: "u1" } as const;
const agent = { type: "agent", id: "a1", app: "claude", onBehalfOf: "u1" } as const;
const NOW = Date.parse("2026-11-12T10:00:00.000Z");
const aid = (n: number) => `00000000-0000-7000-8000-${String(n).padStart(12, "0")}`;

function setup(seed = 1) {
  const ports = createMemoryPorts();
  let tick = NOW;
  let n = 0;
  const runtime = createRuntime({
    ...ports,
    actor: user,
    clock: { now: () => new Date((tick += 1000)) },
    // Ids in order, per seed: two runs with one seed mint the same ones.
    ids: {
      uuid: () => `0000000${seed}-0000-7000-8000-${String(++n).padStart(12, "0")}`,
    },
  });
  return { ports, runtime, ops: runtime.ops };
}

type Ctx = ReturnType<typeof setup>;

// Tasks (Status, Completed, Points, Owner, Project → Projects) and Projects (Open tasks, Log).
async function workspace({ ops }: Ctx) {
  const projects = await ops.database.create({ workspaceId: WS, title: "Projects" });
  const tasks = await ops.database.create({ workspaceId: WS, title: "Tasks" });
  const db = tasks.database.id;
  const status = await ops.database.addProperty({ databaseId: db, name: "Status", type: "status" });
  const completed = await ops.database.addProperty({
    databaseId: db,
    name: "Completed",
    type: "date",
  });
  const points = await ops.database.addProperty({ databaseId: db, name: "Points", type: "number" });
  const owner = await ops.database.addProperty({ databaseId: db, name: "Owner", type: "person" });
  const project = await ops.database.addProperty({
    databaseId: db,
    name: "Project",
    type: "relation",
    config: { relation: { databaseId: projects.database.id, twoWay: true } },
  });
  const phase = await ops.database.addProperty({
    databaseId: projects.database.id,
    name: "Phase",
    type: "select",
  });
  const atlas = await ops.database.createRow({ databaseId: projects.database.id, title: "Atlas" });
  const write = await ops.database.createRow({
    databaseId: db,
    title: "Write",
    values: { [status.id]: "In progress", [project.id]: [atlas.id] },
  });
  return { projects, db, status, completed, points, owner, project, phase, atlas, write };
}

type W = Awaited<ReturnType<typeof workspace>>;

function automate(ctx: Ctx, databaseId: string, automations: AutomationInput[]) {
  return ctx.ops.database.update({ id: databaseId, automations });
}

const whenDone = (w: W, actions: AutomationInput["actions"], extra = {}): AutomationInput => ({
  id: aid(1),
  name: "Close when done",
  trigger: { type: "valueChanged", propertyId: "Status", to: { op: "eq", value: "Done" } },
  actions,
  ...extra,
});

const setStatus = (ctx: Ctx, w: W, rowId: string, value: string) =>
  ctx.ops.database.setValues({ databaseId: w.db, rowIds: [rowId], set: { [w.status.id]: value } });

const inputOf = (entry: { input: unknown }) => entry.input as Record<string, unknown>;

const props = (ctx: Ctx, id: string) => ctx.ports.state.docs.get(id)!.properties;

describe("automations", () => {
  it("stores rules with ids for every property and checks their values", async () => {
    const ctx = setup();
    const w = await workspace(ctx);
    const database = await automate(ctx, w.db, [
      whenDone(w, [{ type: "setValues", values: { Completed: { today: true } } }]),
    ]);
    expect(database.config.automations).toEqual([
      {
        id: aid(1),
        name: "Close when done",
        enabled: true,
        trigger: {
          type: "valueChanged",
          propertyId: w.status.id,
          to: { op: "eq", value: "Done" },
        },
        actions: [{ type: "setValues", values: { [w.completed.id]: { today: true } } }],
      },
    ]);
    // Names resolved before logging, so a replay reads the same.
    expect(inputOf(ctx.ports.state.oplog.at(-1)!).automations).toEqual(database.config.automations);

    const bad = [
      [{ type: "setValues", values: { Points: "many" } }, /Points: Expected a number/],
      [{ type: "setValues", values: { Points: { today: true } } }, /only a date/],
      [{ type: "setValues", values: { Nope: 1 } }, /No property "Nope"/],
      [{ type: "setValues", values: { Project: { add: 1 } } }, /only a number/],
      [
        { type: "addPage", databaseId: w.projects.database.id, linkBack: "Phase" },
        /not a relation/,
      ],
    ] as const;
    for (const [action, message] of bad) {
      const error = await automate(ctx, w.db, [whenDone(w, [action as never])]).catch((e) => e);
      expect(error).toBeInstanceOf(LydieError);
      expect((error as LydieError).message).toMatch(message);
      expect((error as LydieError).message).toStartWith('Automation "Close when done"');
    }
    await expect(
      automate(ctx, w.db, [
        {
          ...whenDone(w, []),
          trigger: { type: "valueChanged", propertyId: "Status", to: { op: "gt", value: 1 } },
          actions: [{ type: "setValues", values: {} }],
        },
      ]),
    ).rejects.toThrow(/"gt" does not apply/);
    // null removes them all, and the config has none again.
    const cleared = await ctx.ops.database.update({ id: w.db, automations: null });
    expect(cleared.config).not.toHaveProperty("automations");
  });

  it("sets a date when a status becomes Done, and only then", async () => {
    const ctx = setup();
    const w = await workspace(ctx);
    await automate(ctx, w.db, [
      whenDone(w, [
        { type: "setValues", values: { Completed: { today: true }, Points: { add: 1 } } },
      ]),
    ]);
    await setStatus(ctx, w, w.write.id, "Not started");
    expect(props(ctx, w.write.id)).not.toHaveProperty("Completed");
    await setStatus(ctx, w, w.write.id, "Done");
    const today = new Date(ctx.ports.state.docs.get(w.write.id)!.updatedAt);
    const local = `${today.getFullYear()}-${String(today.getMonth() + 1).padStart(2, "0")}-${String(today.getDate()).padStart(2, "0")}`;
    expect(props(ctx, w.write.id)).toMatchObject({ Completed: local, Points: 1 });
    // Setting it to Done again is no change: nothing runs.
    await setStatus(ctx, w, w.write.id, "Done");
    expect(props(ctx, w.write.id).Points).toBe(1);
  });

  it("runs as steps of the operation that set it off: one undo step, logged and labelled", async () => {
    const ctx = setup();
    const w = await workspace(ctx);
    await automate(ctx, w.db, [whenDone(w, [{ type: "setValues", values: { Points: 5 } }])]);
    const logged = ctx.ports.state.oplog.length;
    await setStatus(ctx, w, w.write.id, "Done");
    const [trigger, step] = ctx.ports.state.oplog.slice(logged);
    expect(ctx.ports.state.oplog.length).toBe(logged + 2);
    // The change the person made says automations ran on it; the automation's step says whose.
    expect(inputOf(trigger!)[AUTOMATION_KEY]).toEqual({ ran: true });
    expect(step!.operation).toBe("database.setValues");
    expect(inputOf(step!)[AUTOMATION_KEY]).toEqual({
      by: { kind: "automation", id: aid(1), name: "Close when done" },
      ran: true,
    });
    // One step in the journal group, one activity row each.
    const [a, b] = ctx.ports.state.history.slice(-2);
    expect(a!.groupId).toBe(b!.groupId);
    const rows = ctx.ports.state.activity.filter((r) => r.targetId === w.write.id);
    expect(rows.at(-1)!.data.automation).toEqual({
      kind: "automation",
      id: aid(1),
      name: "Close when done",
    });
    expect(rows.at(-2)!.data.automation).toBeUndefined();

    await ctx.runtime.history.undo();
    expect(props(ctx, w.write.id)).toMatchObject({ Status: "In progress" });
    expect(props(ctx, w.write.id)).not.toHaveProperty("Points");
    // Undo itself sets nothing off.
    expect(ctx.ports.state.oplog.length).toBe(logged + 4);
    await ctx.runtime.history.redo();
    expect(props(ctx, w.write.id)).toMatchObject({ Status: "Done", Points: 5 });
  });

  it("runs when a page is added, after the values it was created with", async () => {
    const ctx = setup();
    const w = await workspace(ctx);
    await automate(ctx, w.db, [
      {
        id: aid(2),
        name: "Who and when",
        trigger: { type: "pageAdded" },
        actions: [{ type: "setValues", values: { Owner: { me: true }, Points: { add: 2 } } }],
      },
      whenDone(w, [{ type: "setValues", values: { Completed: "2026-01-01" } }]),
    ]);
    const row = await ctx.ops.database.createRow({
      databaseId: w.db,
      title: "New",
      values: { [w.points.id]: 3, [w.status.id]: "Done" },
    });
    // A new page with Done counts as a change to Done.
    expect(props(ctx, row.id)).toMatchObject({ Owner: ["u1"], Points: 5, Completed: "2026-01-01" });
    // A page moved into the collection is added too.
    const loose = await ctx.ops.doc.create({ workspaceId: WS, parentId: null, title: "Loose" });
    await ctx.ops.doc.move({ id: loose.id, parentId: w.db });
    expect(props(ctx, loose.id)).toMatchObject({ Owner: ["u1"], Points: 2 });
    // A duplicate is a page added, but its copied values are not changes.
    const [copy] = (await ctx.ops.database.duplicateRows({ databaseId: w.db, rowIds: [row.id] }))
      .rows;
    expect(props(ctx, copy!.id)).toMatchObject({ Points: 7, Completed: "2026-01-01" });
  });

  it("sets values on the pages a page links to", async () => {
    const ctx = setup();
    const w = await workspace(ctx);
    const boreal = await ctx.ops.database.createRow({
      databaseId: w.projects.database.id,
      title: "Boreal",
    });
    await ctx.ops.database.setValues({
      databaseId: w.db,
      rowIds: [w.write.id],
      set: { [w.project.id]: [w.atlas.id, boreal.id] },
    });
    await automate(ctx, w.db, [
      whenDone(w, [
        {
          type: "setValues",
          on: { relationPropertyId: "Project" },
          values: { Phase: { copy: "Status" } },
        },
      ]),
    ]);
    await setStatus(ctx, w, w.write.id, "Done");
    expect(props(ctx, w.atlas.id).Phase).toBe("Done");
    expect(props(ctx, boreal.id).Phase).toBe("Done");
    // One step for both, and "Done" became an option of Phase.
    const phase = ctx.ports.state.properties.get(w.phase.id)!;
    expect(phase.config.options?.map((o) => o.name)).toEqual(["Done"]);
  });

  it("adds a page elsewhere, linked back to the page that set it off", async () => {
    const ctx = setup();
    const w = await workspace(ctx);
    await automate(ctx, w.db, [
      whenDone(w, [
        {
          type: "addPage",
          databaseId: w.projects.database.id,
          title: "Follow up: {Name}",
          values: { Phase: { copy: "Status" } },
          linkBack: "Tasks",
        },
      ]),
    ]);
    await setStatus(ctx, w, w.write.id, "Done");
    const added = [...ctx.ports.state.docs.values()].find((d) => d.title === "Follow up: Write")!;
    expect(added.parentId).toBe(w.projects.database.id);
    // The two-way relation shows it on the task too.
    expect(props(ctx, w.write.id).Project).toEqual([w.atlas.id, added.id]);
    expect(added.properties.Phase).toBe("Done");
    await ctx.runtime.history.undo();
    expect(ctx.ports.state.docs.get(added.id)!.deletedAt).not.toBeNull();
    expect(props(ctx, w.write.id).Project).toEqual([w.atlas.id]);
  });

  it("follows an option renamed, and undoes that with the rename", async () => {
    const ctx = setup();
    const w = await workspace(ctx);
    await automate(ctx, w.db, [
      whenDone(w, [{ type: "setValues", values: { Status: "Done", Points: 1 } }]),
    ]);
    const option = ctx.ports.state.properties
      .get(w.status.id)!
      .config.options!.find((o) => o.name === "Done")!;
    await ctx.ops.database.updateOption({
      propertyId: w.status.id,
      optionId: option.id,
      name: "Shipped",
    });
    const [automation] = ctx.ports.state.databases.get(w.db)!.config.automations!;
    expect(automation!.trigger).toMatchObject({ to: { op: "eq", value: "Shipped" } });
    expect(automation!.actions[0]).toMatchObject({ values: { [w.status.id]: "Shipped" } });
    await setStatus(ctx, w, w.write.id, "Shipped");
    expect(props(ctx, w.write.id).Points).toBe(1);
    await ctx.runtime.history.undo();
    await ctx.runtime.history.undo();
    expect(ctx.ports.state.databases.get(w.db)!.config.automations![0]!.trigger).toMatchObject({
      to: { value: "Done" },
    });
  });

  it("does not make a deleted option again, and undoes that with the deletion", async () => {
    const ctx = setup();
    const w = await workspace(ctx);
    await automate(ctx, w.db, [
      whenDone(w, [{ type: "setValues", values: { Points: 1 } }]),
      {
        id: aid(2),
        name: "Finish",
        trigger: { type: "valueChanged", propertyId: "Points" },
        actions: [{ type: "setValues", values: { Status: "Done", Completed: { today: true } } }],
      },
      {
        id: aid(3),
        name: "Only the status",
        trigger: { type: "valueChanged", propertyId: "Owner" },
        actions: [{ type: "setValues", values: { Status: "Done" } }],
      },
    ]);
    const stored = () => ctx.ports.state.databases.get(w.db)!.config.automations!;
    const before = structuredClone(stored());
    const option = ctx.ports.state.properties
      .get(w.status.id)!
      .config.options!.find((o) => o.name === "Done")!;
    await ctx.ops.database.deleteOption({ propertyId: w.status.id, optionId: option.id });
    const [waits, finish, only] = stored();
    // Without its value it would run on every change.
    expect(waits).toEqual(before[0]!);
    expect(finish!.actions).toEqual([
      { type: "setValues", values: { [w.completed.id]: { today: true } } },
    ]);
    expect(only).toEqual({ ...before[2]!, enabled: false });
    await ctx.ops.database.setValues({
      databaseId: w.db,
      rowIds: [w.write.id],
      set: { [w.points.id]: 3, [w.owner.id]: ["u1"] },
    });
    expect(props(ctx, w.write.id).Status).toBe("In progress");
    await ctx.runtime.history.undo();
    await ctx.runtime.history.undo();
    expect(stored()).toEqual(before);
  });

  it("does not make a deleted option again with the last thing a button does", async () => {
    const ctx = setup();
    const w = await workspace(ctx);
    const button = await ctx.ops.database.addProperty({
      databaseId: w.db,
      name: "Finish",
      type: "button",
      config: {
        button: {
          actions: [
            { type: "setValues", values: { Points: 1 } },
            { type: "setValues", values: { Status: "Done" } },
          ],
        },
      },
    });
    const status = () => ctx.ports.state.properties.get(w.status.id)!.config.options!;
    const option = status().find((o) => o.name === "Done")!;
    await ctx.ops.database.deleteOption({ propertyId: w.status.id, optionId: option.id });
    expect(ctx.ports.state.properties.get(button.id)!.config.button!.actions).toEqual([
      { type: "setValues", values: { [w.points.id]: 1 } },
    ]);
    await ctx.ops.database.pressButton({ rowId: w.write.id, propertyId: button.id });
    expect(status().map((o) => o.name)).not.toContain("Done");
  });

  it("follows an option renamed or deleted wherever a rule sets it, and undoes that", async () => {
    const ctx = setup();
    const w = await workspace(ctx);
    const adds = {
      type: "addPage" as const,
      databaseId: w.db,
      values: { Status: "Done", Points: 1 },
    };
    const sets = { type: "setValues" as const, values: { Status: "Done" } };
    const own = await ctx.ops.database.addProperty({
      databaseId: w.db,
      name: "Finish",
      type: "button",
      config: { button: { actions: [sets, adds] } },
    });
    const elsewhere = await ctx.ops.database.addProperty({
      databaseId: w.projects.database.id,
      name: "Finish tasks",
      type: "button",
      config: {
        button: { actions: [{ ...sets, on: { relationPropertyId: "Tasks" } }, adds] },
      },
    });
    await automate(ctx, w.projects.database.id, [
      { id: aid(1), name: "Log", trigger: { type: "pageAdded" }, actions: [adds] },
    ]);
    const statusSet = () =>
      [
        ...[own, elsewhere].map(
          (p) => ctx.ports.state.properties.get(p.id)!.config.button!.actions,
        ),
        ctx.ports.state.databases.get(w.projects.database.id)!.config.automations![0]!.actions,
      ].map((actions) => actions.map((a) => a.values?.[w.status.id]));
    const option = ctx.ports.state.properties
      .get(w.status.id)!
      .config.options!.find((o) => o.name === "Done")!;
    const target = { propertyId: w.status.id, optionId: option.id };

    await ctx.ops.database.updateOption({ ...target, name: "Shipped" });
    expect(statusSet()).toEqual([["Shipped", "Shipped"], ["Shipped", "Shipped"], ["Shipped"]]);
    await ctx.runtime.history.undo();
    expect(statusSet()).toEqual([["Done", "Done"], ["Done", "Done"], ["Done"]]);

    await ctx.ops.database.deleteOption(target);
    // The page is still added, without the value.
    expect(statusSet()).toEqual([[undefined], [undefined], [undefined]]);
    await ctx.runtime.history.undo();
    expect(statusSet()).toEqual([["Done", "Done"], ["Done", "Done"], ["Done"]]);
  });

  it("renames an option although another collection that names it may not be changed", async () => {
    const ctx = setup();
    const w = await workspace(ctx);
    const button = await ctx.ops.database.addProperty({
      databaseId: w.projects.database.id,
      name: "New task",
      type: "button",
      config: {
        button: { actions: [{ type: "addPage", databaseId: w.db, values: { Status: "Done" } }] },
      },
    });
    const { ports } = ctx;
    const guarded = createRuntime({
      ...ports,
      actor: user,
      db: {
        read: ports.db.read,
        write: (fn) =>
          ports.db.write((tx) =>
            fn({
              ...tx,
              databases: {
                ...tx.databases!,
                async updateProperty(id, patch) {
                  if (id === button.id) throw new LydieError("forbidden", "You need edit access");
                  return tx.databases!.updateProperty(id, patch);
                },
              },
            }),
          ),
      },
    });
    const option = ports.state.properties
      .get(w.status.id)!
      .config.options!.find((o) => o.name === "Done")!;
    await guarded.ops.database.updateOption({
      propertyId: w.status.id,
      optionId: option.id,
      name: "Shipped",
    });
    expect(ports.state.properties.get(button.id)!.config).toEqual(button.config);
    await guarded.history.undo();
    expect(ports.state.properties.get(w.status.id)!.config.options!.map((o) => o.name)).toContain(
      "Done",
    );
  });

  it("turns off a rule that waits for what a property's new type cannot be, and undoes that", async () => {
    const ctx = setup();
    const w = await workspace(ctx);
    const actions: AutomationInput["actions"] = [
      { type: "setValues", values: { Completed: { today: true } } },
    ];
    await automate(ctx, w.db, [
      whenDone(w, actions),
      {
        id: aid(2),
        name: "Large",
        trigger: { type: "valueChanged", propertyId: "Points", to: { op: "gt", value: 5 } },
        actions,
      },
    ]);
    const stored = () => ctx.ports.state.databases.get(w.db)!.config.automations!;
    const before = structuredClone(stored());
    await ctx.ops.database.changePropertyType({ id: w.points.id, type: "checkbox" });
    expect(stored()).toEqual([before[0]!, { ...before[1]!, enabled: false }]);
    // The other rules can still be saved.
    await automate(ctx, w.db, [{ ...stored()[0]!, name: "Renamed" }, stored()[1]!]);
    await expect(
      automate(ctx, w.db, [stored()[0]!, { ...stored()[1]!, enabled: true }]),
    ).rejects.toThrow(/"gt" does not apply/);
    await ctx.runtime.history.undo();
    await ctx.runtime.history.undo();
    expect(stored()).toEqual(before);
  });

  it("leaves the collection's templates alone, and runs for pages made from them", async () => {
    const ctx = setup();
    const w = await workspace(ctx);
    await automate(ctx, w.db, [
      whenDone(w, [{ type: "setValues", values: { [w.completed.id]: "2026-01-01" } }]),
      {
        id: aid(2),
        name: "Points",
        trigger: { type: "pageAdded" },
        actions: [{ type: "setValues", values: { [w.points.id]: 5 } }],
      },
    ]);
    // Listed first, then made: it is never one of the collection's pages.
    const id = aid(900);
    await ctx.ops.database.update({ id: w.db, templateIds: [id] });
    await ctx.ops.doc.create({ workspaceId: WS, id, parentId: w.db, title: "Bug report" });
    await ctx.ops.database.setValues({
      databaseId: w.db,
      rowIds: [id],
      set: { [w.status.id]: "Done" },
    });
    const valuesOf = async (doc: string) =>
      (await ctx.ops.doc.get({ id: doc, includeBody: false })).document.properties;
    expect(await valuesOf(id)).toEqual({ [w.status.key]: "Done" });

    const page = await ctx.ops.database.createRow({ databaseId: w.db, templateId: id });
    // The page was added; its copied values are not changes.
    expect(await valuesOf(page.id)).toEqual({ [w.status.key]: "Done", [w.points.key]: 5 });
  });

  it("skips disabled automations", async () => {
    const ctx = setup();
    const w = await workspace(ctx);
    await automate(ctx, w.db, [
      whenDone(w, [{ type: "setValues", values: { Points: 5 } }], { enabled: false }),
    ]);
    const logged = ctx.ports.state.oplog.length;
    await setStatus(ctx, w, w.write.id, "Done");
    expect(props(ctx, w.write.id)).not.toHaveProperty("Points");
    // No automation looked at it, so nothing is pinned.
    expect(ctx.ports.state.oplog[logged]!.input).not.toHaveProperty(AUTOMATION_KEY);
  });

  it("never sets itself off again in one chain, and stops three automations deep", async () => {
    const ctx = setup();
    const w = await workspace(ctx);
    const step = (n: number, from: string, to: string): AutomationInput => ({
      id: aid(10 + n),
      name: `Step ${n}`,
      trigger: { type: "valueChanged", propertyId: from },
      actions: [{ type: "setValues", values: { [to]: { add: 1 } } }],
    });
    for (const name of ["A", "B", "C"]) {
      await ctx.ops.database.addProperty({ databaseId: w.db, name, type: "number" });
    }
    // Points → A → B → C → Points … : each sets off the next.
    await automate(ctx, w.db, [
      step(1, "Points", "A"),
      step(2, "A", "B"),
      step(3, "B", "C"),
      step(4, "C", "Points"),
    ]);
    const logged = ctx.ports.state.oplog.length;
    await ctx.ops.database.setValues({
      databaseId: w.db,
      rowIds: [w.write.id],
      set: { [w.points.id]: 10 },
    });
    // Three deep: A, B and C are set; Step 4 is past the limit.
    expect(props(ctx, w.write.id)).toMatchObject({ Points: 10, A: 1, B: 1, C: 1 });
    const entries = ctx.ports.state.oplog.slice(logged);
    expect(entries.length).toBe(4);
    expect(inputOf(entries.at(-1)!)[AUTOMATION_KEY]).toMatchObject({
      by: { id: aid(13) },
      stopped: [{ id: aid(14), name: "Step 4" }],
    });

    // Two that set each other off: each runs once.
    await automate(ctx, w.db, [step(1, "Points", "A"), step(2, "A", "Points")]);
    await ctx.ops.database.setValues({
      databaseId: w.db,
      rowIds: [w.write.id],
      set: { [w.points.id]: 20 },
    });
    expect(props(ctx, w.write.id)).toMatchObject({ Points: 21, A: 2 });
  });

  it("acts as the agent that made the change, for the person it works for", async () => {
    const ctx = setup();
    const w = await workspace(ctx);
    await automate(ctx, w.db, [
      whenDone(w, [{ type: "setValues", values: { Owner: { me: true } } }]),
    ]);
    await ctx.runtime.as(agent).database.writeRows({
      databaseId: w.db,
      rows: [{ id: w.write.id, values: { Status: "Done" } }],
    });
    const doc = ctx.ports.state.docs.get(w.write.id)!;
    expect(doc.properties.Owner).toEqual(["u1"]);
    expect(doc.updatedBy).toBe("agent:claude:a1:u1");
    const last = ctx.ports.state.activity.at(-1)!;
    expect(last.actor).toEqual(agent);
    expect(last.data.automation?.name).toBe("Close when done");
    // On the agent's own undo stack, as one step.
    await ctx.runtime.history.undo("actor:agent:claude:a1:u1");
    expect(ctx.ports.state.docs.get(w.write.id)!.properties).not.toHaveProperty("Owner");
  });

  it("is not set off by the system (the file bridge reading a file)", async () => {
    const ctx = setup();
    const w = await workspace(ctx);
    await automate(ctx, w.db, [whenDone(w, [{ type: "setValues", values: { Points: 5 } }])]);
    const system: Actor = { type: "system", id: "file-bridge" };
    await ctx.runtime.execute(
      "database.setValues",
      { databaseId: w.db, rowIds: [w.write.id], set: { [w.status.id]: "Done" } },
      { actor: system },
    );
    expect(props(ctx, w.write.id)).not.toHaveProperty("Points");
  });

  it("presses a button: its actions on that page, one undo step", async () => {
    const ctx = setup();
    const w = await workspace(ctx);
    await automate(ctx, w.db, [whenDone(w, [{ type: "setValues", values: { Points: 8 } }])]);
    const button = await ctx.ops.database.addProperty({
      databaseId: w.db,
      name: "Mark done",
      type: "button",
      config: {
        button: { label: "Done", actions: [{ type: "setValues", values: { Status: "Done" } }] },
      },
    });
    expect(button.key).toBe("Mark done");
    expect(button.config.button?.actions).toEqual([
      { type: "setValues", values: { [w.status.id]: "Done" } },
    ]);
    const out = await ctx.ops.database.pressButton({ propertyId: button.id, rowId: w.write.id });
    expect(out).toEqual({ changed: [w.write.id], created: [] });
    // The button's change set off the automation.
    expect(props(ctx, w.write.id)).toMatchObject({ Status: "Done", Points: 8 });
    const labels = ctx.ports.state.activity.slice(-2).map((r) => r.data.automation?.kind);
    expect(labels).toEqual(["button", "automation"]);
    await ctx.runtime.history.undo();
    expect(props(ctx, w.write.id)).toMatchObject({ Status: "In progress" });
    expect(props(ctx, w.write.id)).not.toHaveProperty("Points");

    // A schema change from an agent keeps the button's actions; a view cannot use it.
    await ctx.ops.database.changeSchema({
      databaseId: w.db,
      update: [{ property: "Mark done", config: {} }],
    });
    expect(ctx.ports.state.properties.get(button.id)!.config.button?.actions).toHaveLength(1);
    await expect(
      ctx.ops.database.pressButton({ propertyId: w.status.id, rowId: w.write.id }),
    ).rejects.toThrow(/not a button/);
    const result = await ctx.ops.database.query({
      databaseId: w.db,
      view: { config: { sorts: [{ propertyId: button.id, direction: "asc" }] } },
    });
    expect(result.rows.length).toBe(1);
  });

  it("puts values of the page into a new page's title", () => {
    const row = { id: "r", title: "Write", properties: { points: 3, tags: ["a", "b"] } };
    const properties = [
      { id: "t", name: "Name", key: "name", type: "title" },
      { id: "p", name: "Points", key: "points", type: "number" },
      { id: "g", name: "Tags", key: "tags", type: "multiSelect" },
    ];
    const source = { row, properties } as never;
    expect(titleFrom("{Name} ({points}) {Tags} {Nope}", source)).toBe("Write (3) a, b {Nope}");
  });
});

describe("automations and replays", () => {
  // Everything a device did, in order, as the log it uploads.
  async function scenario(ctx: Ctx) {
    const w = await workspace(ctx);
    await automate(ctx, w.db, [
      whenDone(w, [
        { type: "setValues", values: { Completed: { now: true }, Points: { add: 1 } } },
        {
          type: "addPage",
          databaseId: w.projects.database.id,
          title: "Follow up: {Name}",
          linkBack: "Tasks",
        },
      ]),
    ]);
    await setStatus(ctx, w, w.write.id, "Done");
    return w;
  }

  const contents = (ctx: Ctx) =>
    [...ctx.ports.state.docs.values()]
      .map((d) => ({ id: d.id, parentId: d.parentId, title: d.title, properties: d.properties }))
      .sort((a, b) => (a.id < b.id ? -1 : 1));

  it("gives the same result for the same operations, ids and clock", async () => {
    const a = setup(7);
    const b = setup(7);
    await scenario(a);
    await scenario(b);
    expect(contents(b)).toEqual(contents(a));
    expect(b.ports.state.oplog.map((e) => e.input)).toEqual(
      a.ports.state.oplog.map((e) => e.input),
    );
  });

  it("replays an uploaded log to the same pages, without running automations twice", async () => {
    const device = setup(1);
    await scenario(device);
    // The hosted core: other ids, another clock, every entry in its own transaction.
    const replay = async (asReplay: boolean) => {
      const server = setup(2);
      for (const entry of device.ports.state.oplog) {
        await server.runtime.execute(entry.operation as never, entry.input as never, {
          actor: entry.actor,
          ...(asReplay ? { replay: true } : {}),
        });
      }
      return server;
    };
    const server = await replay(true);
    expect(contents(server)).toEqual(contents(device));
    // The automation's steps are in the log: a replay that ran automations again would add a
    // second follow-up page.
    const twice = await replay(false);
    const followUps = contents(twice).filter((d) => d.title === "Follow up: Write");
    expect(followUps.length).toBe(2);
    // Activity on the core says which automation made the change.
    expect(
      server.ports.state.activity.some((r) => r.data.automation?.name === "Close when done"),
    ).toBe(true);
  });
});

describe("a renamed option named from another collection (LYD-530)", () => {
  // Tasks point at projects: choices limited by the projects' Phase, and a button and an automation
  // that set it.
  async function pointing(ctx: Ctx) {
    const { ops } = ctx;
    const w = await workspace(ctx);
    const projects = w.projects.database.id;
    const phase = await ops.database.addOption({
      propertyId: w.phase.id,
      option: { name: "Active" },
    });
    const option = phase.config.options!.find((o) => o.name === "Active")!;
    await ops.database.updateProperty({
      id: w.project.id,
      config: {
        relation: {
          ...w.project.config.relation!,
          filter: { type: "condition", propertyId: w.phase.id, op: "in", value: ["Active"] },
        },
      },
    });
    const start = {
      type: "setValues" as const,
      on: { relationPropertyId: w.project.id },
      values: { [w.phase.id]: "Active" },
    };
    const button = await ops.database.addProperty({
      databaseId: w.db,
      name: "Start",
      type: "button",
      config: { button: { actions: [start] } },
    });
    const add = {
      type: "addPage" as const,
      databaseId: projects,
      values: { [w.phase.id]: "Active" },
    };
    await automate(ctx, w.db, [whenDone(w, [start, add])]);
    const named = async () => {
      const tasks = await ops.database.get({ id: w.db });
      const of = (id: string) => tasks.properties.find((q) => q.id === id)!.config;
      const { filter } = of(w.project.id).relation!;
      const actions = [
        ...of(button.id).button!.actions,
        ...tasks.database.config.automations![0]!.actions,
      ];
      return [
        ...(filter?.type === "condition" ? [filter.value] : []),
        ...actions.map((a) => a.values![w.phase.id]),
      ];
    };
    const rename = { propertyId: w.phase.id, optionId: option.id, name: "Under way" };
    return { w, named, rename };
  }

  it("is renamed there too, and undo puts it back", async () => {
    const ctx = setup();
    const { named, rename } = await pointing(ctx);
    expect(await named()).toEqual([["Active"], "Active", "Active", "Active"]);
    await ctx.ops.database.updateOption(rename);
    expect(await named()).toEqual([["Under way"], "Under way", "Under way", "Under way"]);
    await ctx.runtime.history.undo();
    expect(await named()).toEqual([["Active"], "Active", "Active", "Active"]);
  });

  it("is renamed where it is, without touching a collection the caller may not edit", async () => {
    const ctx = setup();
    const { w, named, rename } = await pointing(ctx);
    const { db } = ctx.ports;
    const runtime = createRuntime({
      ...ctx.ports,
      actor: user,
      db: {
        read: (fn) => db.read(fn),
        write: (fn) =>
          db.write((tx) => {
            const editable = async (ids: readonly string[]) =>
              new Set(ids.filter((id) => id !== w.db));
            return fn({ ...tx, docs: { ...tx.docs, editable } });
          }),
      },
    });
    const { property } = await runtime.ops.database.updateOption(rename);
    expect(property.config.options!.map((o) => o.name)).toContain("Under way");
    expect(await named()).toEqual([["Active"], "Active", "Active", "Active"]);
  });
});

it("a relation that gets its first page sets off an automation that waits for one", async () => {
  const ctx = setup();
  const w = await workspace(ctx);
  const { automations } = (
    await automate(ctx, w.db, [
      {
        id: aid(1),
        name: "Linked",
        trigger: { type: "valueChanged", propertyId: w.project.id, to: { op: "isNotEmpty" } },
        actions: [{ type: "setValues", values: { [w.status.id]: "Done" } }],
      },
    ])
  ).config;
  const change = (after: string[]) => ({
    databaseId: w.db,
    rowId: w.write.id,
    before: { [w.project.key]: ["other"] },
    after: { [w.project.key]: after },
  });
  const clock = { me: null, now: NOW, today: "2026-11-12" };
  const sets = (after: string[]) => triggers(automations![0]!, change(after), [w.project], clock);
  expect([sets([w.atlas.id]), sets([])]).toEqual([true, false]);
});

it.each([
  [[2026, 0, 31], 1, "month", [2026, 1, 28]],
  [[2026, 2, 31], -1, "month", [2026, 1, 28]],
  [[2024, 1, 29], 1, "year", [2025, 1, 28]],
  [[2026, 0, 31], 1, "week", [2026, 1, 7]],
] as const)("a date %j shifted by %d %s keeps to the month's end", (from, amount, unit, to) => {
  const date = shifted(new Date(from[0], from[1], from[2], 9, 30), amount, unit);
  expect(date).toEqual(new Date(to[0], to[1], to[2], 9, 30));
});

it("a saved automation adds nothing to a collection of another workspace", async () => {
  const ctx = setup();
  const { ops, ports } = ctx;
  const w = await workspace(ctx);
  await automate(ctx, w.db, [
    {
      id: aid(1),
      name: "Add",
      trigger: { type: "pageAdded" },
      actions: [{ type: "addPage", databaseId: w.projects.database.id, title: "New" }],
    },
  ]);
  const inProjects = () =>
    [...ports.state.docs.values()].filter((d) => d.parentId === w.projects.database.id).length;
  await ops.database.createRow({ databaseId: w.db, title: "One" });
  expect(inProjects()).toBe(2);

  ports.state.databases.get(w.projects.database.id)!.workspaceId = "ws2";
  await ops.database.createRow({ databaseId: w.db, title: "Two" });
  expect(inProjects()).toBe(2);
});
