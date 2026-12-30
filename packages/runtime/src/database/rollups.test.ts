// Rollups of rollups and formulas (LYD-487): evaluated in the related collection, hop by hop,
// with a depth limit and a cycle guard.
import { describe, expect, it } from "bun:test";

import { rollupFormula } from "@lydie/contract";
import type { DatabaseProperty, PropertyType, RollupFunction } from "@lydie/contract";

import { createMemoryPorts } from "../memory/index.ts";
import { createRuntime } from "../runtime.ts";
import { loadRelated, planRelated, schemaMap } from "./related.ts";
import { MAX_HOPS, rollupValue } from "./view.ts";
import type { PropertyLike, RowDoc, ViewContext } from "./view.ts";

const WS = "ws1";

function setup() {
  const ports = createMemoryPorts();
  let tick = Date.parse("2026-03-01T10:00:00.000Z");
  const runtime = createRuntime({
    ...ports,
    actor: { type: "user", id: "me" },
    clock: { now: () => new Date((tick += 1000)) },
  });
  const { ops } = runtime;
  const collection = async (title: string) =>
    (await ops.database.create({ workspaceId: WS, title })).database.id;
  const add = (databaseId: string, name: string, type: PropertyType, config = {}) =>
    ops.database.addProperty({ databaseId, name, type, config });
  const relation = (from: string, name: string, to: string) =>
    add(from, name, "relation", { relation: { databaseId: to } });
  const rollup = (
    databaseId: string,
    name: string,
    relationPropertyId: string,
    targetPropertyId: string,
    fn: RollupFunction = "sum",
  ) =>
    add(databaseId, name, "rollup", {
      rollup: { relationPropertyId, targetPropertyId, function: fn },
    });
  const row = async (databaseId: string, title: string, values = {}) =>
    (await ops.database.createRow({ databaseId, title, values })).id;
  const query = async (databaseId: string, config = {}) =>
    (
      await ops.database.query({
        databaseId,
        view: { type: "table", config },
        today: "2026-03-01",
      })
    ).rows;
  return { ports, runtime, ops, collection, add, relation, rollup, row, query };
}

// Clients → Projects → Tasks: projects total their tasks' hours (a rollup) and cost them (a
// formula reading that rollup); clients total both.
async function agency() {
  const t = setup();
  const tasks = await t.collection("Tasks");
  const projects = await t.collection("Projects");
  const clients = await t.collection("Clients");
  const hours = await t.add(tasks, "Hours", "number");
  const projectTasks = await t.relation(projects, "Tasks", tasks);
  const projectHours = await t.rollup(projects, "Hours", projectTasks.id, hours.id);
  const cost = await t.add(projects, "Cost", "formula", { expression: "formula.Hours * 10" });
  // Not read by any rollup of Clients: the planner must not follow it.
  const lead = await t.relation(projects, "Lead", clients);
  const clientProjects = await t.relation(clients, "Projects", projects);
  const allHours = await t.rollup(clients, "All hours", clientProjects.id, projectHours.id);
  const allCost = await t.rollup(clients, "All cost", clientProjects.id, cost.id);
  const biggest = await t.rollup(clients, "Biggest", clientProjects.id, projectHours.id, "max");
  const t1 = await t.row(tasks, "t1", { [hours.id]: 2 });
  const t2 = await t.row(tasks, "t2", { [hours.id]: 3 });
  const t3 = await t.row(tasks, "t3", { [hours.id]: 5 });
  const gone = await t.row(tasks, "gone", { [hours.id]: 100 });
  await t.ops.doc.delete({ id: gone });
  const p1 = await t.row(projects, "p1", { [projectTasks.id]: [t1, t2] });
  // A trashed task and an id that names nothing are skipped.
  const p2 = await t.row(projects, "p2", {
    [projectTasks.id]: [t3, gone, "01930000-0000-7000-8000-00000000dead"],
  });
  const p3 = await t.row(projects, "p3");
  const c1 = await t.row(clients, "c1", { [clientProjects.id]: [p1, p2] });
  await t.row(clients, "c2", { [clientProjects.id]: [p3] });
  await t.row(clients, "c3", { [clientProjects.id]: [p1] });
  await t.ops.database.setValues({ databaseId: projects, rowIds: [p1], set: { [lead.id]: [c1] } });
  return {
    ...t,
    tasks,
    projects,
    clients,
    P: {
      hours,
      projectTasks,
      projectHours,
      cost,
      lead,
      clientProjects,
      allHours,
      allCost,
      biggest,
    },
  };
}

describe("rollups of rollups and formulas", () => {
  it("evaluate the target in its own collection, one hop further", async () => {
    const a = await agency();
    const { P } = a;
    const values = (rows: Awaited<ReturnType<typeof a.query>>) =>
      Object.fromEntries(
        rows.map((r) => [
          r.title,
          [r.computed[P.allHours.id], r.computed[P.allCost.id], r.computed[P.biggest.id]],
        ]),
      );
    expect(values(await a.query(a.clients))).toEqual({
      c1: [10, 100, 5],
      c2: [0, 0, 0],
      c3: [5, 50, 5],
    });
    // The projects' own values, for reference.
    const projects = await a.query(a.projects);
    expect(
      projects.map((r) => [r.title, r.computed[P.projectHours.id], r.computed[P.cost.id]]),
    ).toEqual([
      ["p1", 5, 50],
      ["p2", 5, 50],
      ["p3", 0, 0],
    ]);
  });

  it("filter and sort by them (in JavaScript)", async () => {
    const a = await agency();
    const { P } = a;
    const rows = await a.query(a.clients, {
      filter: { type: "condition", propertyId: P.allCost.id, op: "gt", value: 0 },
      sorts: [{ propertyId: P.allHours.id, direction: "desc" }],
    });
    expect(rows.map((r) => r.title)).toEqual(["c1", "c3"]);
    const ascending = await a.query(a.clients, { sorts: [{ propertyId: P.allCost.id }] });
    expect(ascending.map((r) => r.title)).toEqual(["c2", "c3", "c1"]);
  });

  it("load each hop in one batch, only along the relations the targets use", async () => {
    const a = await agency();
    const { P } = a;
    const all = [
      ...(await a.ops.database.get({ id: a.clients })).properties,
      ...(await a.ops.database.get({ id: a.projects })).properties,
    ] as DatabaseProperty[];
    const clientProps = all.filter((p) => p.databaseId === a.clients);
    const lookup = {
      targets: new Map(all.map((p) => [p.id, p])),
      schemas: schemaMap(all.filter((p) => p.databaseId === a.projects)),
    };
    const plan = planRelated(clientProps, lookup);
    expect([...plan.keys()]).toEqual([P.clientProjects.id]);
    // Through Projects: its Tasks (for Hours, and for Cost through Hours), not its Lead.
    expect([...plan.get(P.clientProjects.id)!.next.keys()]).toEqual([P.projectTasks.id]);
    expect(plan.get(P.clientProjects.id)!.next.get(P.projectTasks.id)!.next.size).toBe(0);

    const docs = [...a.ports.state.docs.values()];
    const clients = docs.filter((d) => d.parentId === a.clients && !d.deletedAt);
    const loads: string[][] = [];
    const related = await loadRelated(clients, plan, async (ids) => {
      loads.push(ids);
      return docs.filter((d) => ids.includes(d.id) && !d.deletedAt);
    });
    expect(loads.length).toBe(2);
    expect(loads[0]!.length).toBe(3);
    expect(loads[1]!.length).toBe(5);
    expect([...related.values()].map((d) => d.title).sort()).toEqual([
      "p1",
      "p2",
      "p3",
      "t1",
      "t2",
      "t3",
    ]);
  });

  it("are null past three hops", async () => {
    const t = setup();
    // L1 → L2 → L3 → L4 → L5; each level totals the next one's total.
    const levels = [];
    for (let i = 1; i <= 5; i++) levels.push(await t.collection(`L${i}`));
    const n = await t.add(levels[4]!, "N", "number");
    let target = n.id;
    const totals: string[] = [];
    const ids: string[] = [await t.row(levels[4]!, "leaf", { [n.id]: 7 })];
    for (let i = 3; i >= 0; i--) {
      const rel = await t.relation(levels[i]!, "Next", levels[i + 1]!);
      const total = await t.rollup(levels[i]!, "Total", rel.id, target);
      target = total.id;
      totals.unshift(total.id);
      ids.unshift(await t.row(levels[i]!, `row ${i + 1}`, { [rel.id]: [ids[0]!] }));
    }
    expect(MAX_HOPS).toBe(3);
    // From L2, the leaf is three hops away: 7. From L1 it would be four: the innermost total
    // reads nothing.
    expect((await t.query(levels[1]!))[0]!.computed[totals[1]!]).toBe(7);
    expect((await t.query(levels[0]!))[0]!.computed[totals[0]!]).toBe(0);
  });

  it("are cut on a cycle, never a stack overflow", async () => {
    const t = setup();
    const [a, b, c] = [await t.collection("A"), await t.collection("B"), await t.collection("C")];
    const ab = await t.relation(a, "B", b);
    const bc = await t.relation(b, "C", c);
    const ca = await t.relation(c, "A", a);
    const nb = await t.add(b, "N", "number");
    const nc = await t.add(c, "N", "number");
    const ra = await t.rollup(a, "R", ab.id, nb.id);
    const rb = await t.rollup(b, "R", bc.id, nc.id);
    const rc = await t.rollup(c, "R", ca.id, ra.id);
    // A's rollup now reads B's, which reads C's, which reads A's.
    await t.ops.database.updateProperty({
      id: ra.id,
      config: { rollup: { relationPropertyId: ab.id, targetPropertyId: rb.id, function: "sum" } },
    });
    const rowA = await t.row(a, "a");
    const rowC = await t.row(c, "c", { [ca.id]: [rowA] });
    const rowB = await t.row(b, "b", { [bc.id]: [rowC] });
    await t.ops.database.setValues({ databaseId: a, rowIds: [rowA], set: { [ab.id]: [rowB] } });
    expect((await t.query(a))[0]!.computed[ra.id]).toBe(0);
    expect((await t.query(c))[0]!.computed[rc.id]).toBe(0);

    // A rollup that reads itself through a relation to its own collection (refused when
    // configured, but a file may say so) is null in its own evaluation.
    const self: DatabaseProperty["config"] = {
      rollup: { relationPropertyId: "rel", targetPropertyId: "r", function: "sum" },
    };
    const relation = { databaseId: "db", twoWay: false, reversePropertyId: null, limit: "many" };
    const props: PropertyLike[] = [
      { id: "rel", type: "relation", key: "rel", config: { relation } as PropertyLike["config"] },
      { id: "r", type: "rollup", key: "r", config: self },
    ];
    const doc: RowDoc = {
      id: "d1",
      title: "d1",
      sortKey: "a",
      properties: { rel: ["d1"] },
      createdAt: "",
      updatedAt: "",
    };
    const ctx: ViewContext = {
      properties: props,
      related: new Map([["d1", doc]]),
      targets: new Map(),
      schemas: new Map([["db", props]]),
      me: null,
      now: 0,
      today: "2026-03-01",
    };
    expect(rollupValue(doc, props[1]!, ctx)).toBe(0);
  });

  it("refuse a rollup of itself, directly or through the rollup it reads", async () => {
    const t = setup();
    const a = await t.collection("A");
    const self = await t.relation(a, "Parent", a);
    const n = await t.add(a, "N", "number");
    const r1 = await t.rollup(a, "R1", self.id, n.id);
    const r2 = await t.rollup(a, "R2", self.id, r1.id);
    const to = (targetPropertyId: string) =>
      t.ops.database.updateProperty({
        id: r1.id,
        config: { rollup: { relationPropertyId: self.id, targetPropertyId, function: "sum" } },
      });
    await expect(to(r1.id)).rejects.toThrow("cannot roll up itself");
    await expect(to(r2.id)).rejects.toThrow("cannot roll up itself");
  });
});

describe("rollups of typed values", () => {
  async function linked() {
    const t = setup();
    const [tasks, projects] = [await t.collection("Tasks"), await t.collection("Projects")];
    const people = await t.collection("People");
    const rel = await t.relation(projects, "Tasks", tasks);
    const value = async (id: string) => (await t.query(projects))[0]!.computed[id];
    return { ...t, tasks, projects, people, rel, value };
  }

  it("order numbers as numbers and dates as dates", async () => {
    const t = await linked();
    const points = await t.add(t.tasks, "Points", "number");
    const due = await t.add(t.tasks, "Due", "date", { range: true });
    const next = await t.add(t.tasks, "Next", "formula", { expression: 'Due + "1d"' });
    const rows = [];
    for (const [n, day] of [
      [9, "2026-03-10"],
      [10, "2026-02-01/2026-02-03"],
      [100, "2026-12-31"],
    ] as const) {
      rows.push(await t.row(t.tasks, `t${n}`, { [points.id]: n, [due.id]: day }));
    }
    await t.row(t.projects, "p", { [t.rel.id]: rows });
    const of = async (target: { id: string }, fn: RollupFunction) =>
      t.value((await t.rollup(t.projects, `${target.id} ${fn}`, t.rel.id, target.id, fn)).id);
    expect([await of(points, "earliest"), await of(points, "latest")]).toEqual([9, 100]);
    expect([await of(due, "min"), await of(due, "max")]).toEqual([
      "2026-02-01/2026-02-03",
      "2026-12-31",
    ]);
    expect([await of(next, "min"), await of(next, "latest")]).toEqual(["2026-02-02", "2027-01-01"]);
    // From 2 February to 1 January.
    expect(await of(next, "range")).toBe(333);
  });

  it("keep links, and count each page once", async () => {
    const t = await linked();
    const owners = await t.relation(t.tasks, "Owners", t.people);
    const same = await t.add(t.tasks, "Same", "formula", { expression: "Owners" });
    const zed = await t.row(t.people, "Zed");
    // Another person of the same name.
    const twin = await t.row(t.people, "Zed");
    const amy = await t.row(t.people, "Amy");
    const gone = await t.row(t.people, "Gone");
    const a = await t.row(t.tasks, "a", { [owners.id]: [zed, amy] });
    const b = await t.row(t.tasks, "b", { [owners.id]: [zed, twin] });
    const c = await t.row(t.tasks, "c", { [owners.id]: [gone] });
    await t.ops.doc.delete({ id: gone });
    await t.row(t.projects, "p", { [t.rel.id]: [a, b, c] });
    const link = (id: string, title: string) => ({ id, title });
    for (const target of [owners, same]) {
      const of = async (fn: RollupFunction) =>
        t.value((await t.rollup(t.projects, `${target.id} ${fn}`, t.rel.id, target.id, fn)).id);
      expect(await of("showOriginal")).toEqual([
        link(zed, "Zed"),
        link(amy, "Amy"),
        link(zed, "Zed"),
        link(twin, "Zed"),
      ]);
      expect(await of("showUnique")).toEqual([
        link(zed, "Zed"),
        link(amy, "Amy"),
        link(twin, "Zed"),
      ]);
      expect(await of("countUnique")).toBe(3);
      expect(await of("countEmpty")).toBe(1);
      expect(await of("earliest")).toEqual(link(amy, "Amy"));
    }
  });

  it("agree with the formula written for them in a .base file", async () => {
    const t = await linked();
    const points = await t.add(t.tasks, "Points", "number");
    const due = await t.add(t.tasks, "Due", "date");
    const rows = [];
    for (const [n, day] of [
      [10, "2026-03-10"],
      [9, "2026-02-01"],
      [100, "2026-12-31"],
    ] as const) {
      rows.push(await t.row(t.tasks, `t${n}`, { [points.id]: n, [due.id]: day }));
    }
    await t.row(t.projects, "p", { [t.rel.id]: rows });
    for (const target of [points, due]) {
      for (const fn of ["earliest", "latest", "min", "max"] as const) {
        const rollup = await t.rollup(t.projects, `${target.id} ${fn}`, t.rel.id, target.id, fn);
        const expression = rollupFormula(rollup, [t.rel], () => target);
        const formula = await t.add(t.projects, `${rollup.id} written`, "formula", { expression });
        expect(await t.value(formula.id)).toEqual(await t.value(rollup.id));
      }
    }
  });
});

it("rollups and formulas keep a number format; other types drop it", async () => {
  const t = setup();
  const tasks = await t.collection("Tasks");
  const projects = await t.collection("Projects");
  const hours = await t.add(tasks, "Hours", "number");
  const relation = await t.relation(projects, "Tasks", tasks);
  const euro = { numberFormat: "currency", currency: "EUR" } as const;
  const sum = { relationPropertyId: relation.id, targetPropertyId: hours.id, function: "sum" };
  expect((await t.add(projects, "Cost", "rollup", { rollup: sum, ...euro })).config).toMatchObject(
    euro,
  );
  const left = await t.add(projects, "Left", "formula", { expression: "1", ...euro });
  expect(left.config).toMatchObject(euro);
  const changed = await t.ops.database.updateProperty({
    id: left.id,
    config: { ...left.config, numberFormat: "percent" },
  });
  expect(changed.config.numberFormat).toBe("percent");
  expect((await t.add(projects, "Note", "text", euro)).config).toEqual({});
});
