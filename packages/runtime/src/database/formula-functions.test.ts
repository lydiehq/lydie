// Formula functions (LYD-500): every entry of the contract's FORMULA_FUNCTIONS evaluates to what
// it says, list functions with expressions, bounds, and formulas that read linked pages'
// properties through `link.asFile()`, end to end through database.query.
import { describe, expect, it } from "bun:test";

import { FORMULA_FUNCTIONS, parseExpression } from "@lydie/contract";
import type { PropertyType } from "@lydie/contract";

import { createMemoryPorts } from "../memory/index.ts";
import { createRuntime } from "../runtime.ts";
import { evaluate, MAX_STEPS, MAX_TEXT, toJson } from "./evaluate.ts";
import { loadRelated, planRelated, schemaMap } from "./related.ts";
import { formulaValue, rowScope } from "./view.ts";
import type { PropertyLike, RowDoc, ViewContext } from "./view.ts";

// The reference page FORMULA_FUNCTIONS' examples are written for (see its `example` comment).
function reference() {
  const prop = (id: string, type: PropertyType, config = {}): PropertyLike => ({
    id,
    type,
    key: id,
    config: config as PropertyLike["config"],
  });
  const relation = (id: string, databaseId: string) =>
    prop(id, "relation", {
      relation: { databaseId, twoWay: false, reversePropertyId: null, limit: "many" },
    });
  const projects = [
    prop("Name", "title"),
    prop("Price", "number"),
    prop("tags", "multiSelect"),
    prop("Due", "date"),
    relation("Tasks", "tasks"),
    prop("Total", "formula", { expression: "" }),
  ];
  const tasks = [
    prop("Name", "title"),
    prop("Estimate", "number"),
    prop("Done", "checkbox"),
    relation("Project", "projects"),
  ];
  const doc = (id: string, title: string, properties: Record<string, unknown>): RowDoc => ({
    id,
    title,
    sortKey: id,
    properties,
    createdAt: "2026-02-01T09:00:00.000Z",
    updatedAt: "2026-03-01T08:00:00.000Z",
  });
  const p1 = doc("p1", "Atlas", {
    Price: 12.5,
    tags: ["a", "b"],
    Due: "2026-03-10",
    Tasks: ["t1", "t2", "t3"],
  });
  const related = [
    doc("t1", "Write brief", { Estimate: 2, Project: ["p1"] }),
    doc("t2", "Review", { Estimate: 3, Done: true }),
    doc("t3", "Ship", { Estimate: 5 }),
    p1,
  ];
  const ctx: ViewContext = {
    properties: projects,
    related: new Map(related.map((d) => [d.id, d])),
    targets: new Map(),
    schemas: new Map([
      ["projects", projects],
      ["tasks", tasks],
    ]),
    me: null,
    now: Date.parse("2026-03-01T10:00:00.000Z"),
    today: "2026-03-01",
  };
  const run = (source: string) => toJson(evaluate(parseExpression(source), rowScope(p1, ctx)));
  // A formula's cell: errors are null.
  const cell = (expression: string) => {
    const total = { ...projects[5]!, config: { expression } };
    const properties = [...projects.slice(0, 5), total];
    return toJson(formulaValue(p1, total, { ...ctx, properties }));
  };
  return { run, cell, p1, ctx };
}

describe("FORMULA_FUNCTIONS", () => {
  const { run } = reference();
  it.each(FORMULA_FUNCTIONS.map((f) => [`${f.group} ${f.name}`, f.example, f.result] as const))(
    "%s: %s",
    (_, example, result) => {
      expect(run(example)).toEqual(result);
    },
  );
});

describe("list functions", () => {
  const { run, cell } = reference();

  it("filter, map and reduce see value, index and acc", () => {
    expect(run("[10, 20, 30].map(value + index)")).toEqual([10, 21, 32]);
    expect(run("[10, 20, 30].filter(index != 1)")).toEqual([10, 30]);
    expect(run('["a", "b"].reduce(acc + index + value, "")')).toBe("0a1b");
    // Nested lambdas: the inner value shadows the outer one.
    expect(run("[[1, 2], [3]].map(value.map(value * 10).sum())")).toEqual([30, 30]);
    // Outer names stay readable inside.
    expect(run("[1, 2].map(value * Price)")).toEqual([12.5, 25]);
  });

  it("read nothing as an empty list", () => {
    expect(run("missing.filter(value)")).toEqual([]);
    expect(run("missing.map(value)")).toEqual([]);
    expect(run("missing.reduce(acc + value, 7)")).toBe(7);
    expect(run("[].sum()")).toBe(0);
    expect(run("[].mean()")).toBeNull();
    expect(run("[].median()")).toBeNull();
    expect(run("[].min()")).toBeNull();
    expect(run("[].stddev()")).toBeNull();
    expect(run("[].join()")).toBe("");
    expect(run("[].isEmpty()")).toBe(true);
  });

  it("aggregate only the numbers", () => {
    expect(run('[1, "2", null, 3].sum()')).toBe(4);
    expect(run('["x", 4].mean()')).toBe(4);
    expect(run("[4, 1, 3, 2].median()")).toBe(2.5);
  });

  it.each([
    ['["10a", 10, 9]', [9, 10, "10a"]],
    ['[10, "10a", 9]', [9, 10, "10a"]],
    ['[9, "10a", 10]', [9, 10, "10a"]],
    // Text by code point, as JavaScript's own sort: Bases does not ignore case.
    ['["apple", "Banana", null]', [null, "Banana", "apple"]],
    ["[[2], [1, 5], 3, [1]]", [3, [1], [1, 5], [2]]],
    [
      '[date("2026-03-10"), "2026-03-09", date("2026-01-02")]',
      ["2026-01-02", "2026-03-09", "2026-03-10"],
    ],
  ] as const)("sort %s in one order, whatever order it comes in", (list, expected) => {
    expect(run(`${list}.sort()`)).toEqual(expected);
  });

  it("make a formula null on a wrong type or an unknown function", () => {
    expect(cell("Price.filter(value > 1)")).toBeNull();
    expect(cell("tags.nope()")).toBeNull();
    expect(cell("[1, 2].map()")).toBeNull();
    expect(cell("Due.lower()")).toBeNull();
    expect(cell("Tasks[0].round()")).toBeNull();
    expect(cell('file.inFolder("x")')).toBeNull();
    expect(cell("nowhere(1)")).toBeNull();
    expect(cell("Price.toFixed(1000)")).toBeNull();
  });

  it("stay bounded", () => {
    expect(cell('"ab".repeat(1000000)')).toBeNull();
    expect(cell('"ab".repeat(10)')).toBe("abababababababababab");
    expect(cell(`"${"x".repeat(MAX_TEXT / 2)}" + "${"y".repeat(MAX_TEXT / 2 + 1)}"`)).toBeNull();
    expect(cell('"a,".repeat(20000).split(",")')).toBeNull();
    // 200 × 200 × 200 steps: past MAX_STEPS, null rather than a frozen view.
    const big = `[${Array.from({ length: 200 }, (_, i) => i).join(", ")}]`;
    expect(MAX_STEPS).toBeLessThan(200 ** 3);
    expect(cell(`${big}.map(${big}.map(${big}.sum()).sum()).sum()`)).toBeNull();
    expect(cell(`${big}.map(${big}.sum()).sum()`)).toBe(200 * 19900);
  });
});

describe("dates, text and files", () => {
  const { run } = reference();

  it("format dates with Moment tokens", () => {
    expect(run('Due.format("dddd, MMMM Do YYYY")')).toBe("Tuesday, March 10th 2026");
    expect(run('now().format("h:mm A [on] ddd")')).toBe("10:00 AM on Sun");
    expect(run('now().format("YY-M-D H:m:s.SSS Q")')).toBe("26-3-1 10:0:0.000 1");
    expect(run("Due.format()")).toBe("2026-03-10");
  });

  it("say how far a date is from now", () => {
    expect(run('(now() - "3d").relative()')).toBe("3 days ago");
    expect(run('(now() + "2h").relative()')).toBe("in 2 hours");
    expect(run('(now() - "10s").relative()')).toBe("a few seconds ago");
    expect(run('(now() - "1y").relative()')).toBe("a year ago");
    expect(run('(now() - "3y").relative()')).toBe("3 years ago");
  });

  it("read this page and linked pages as files", () => {
    expect(run("file.ext")).toBe("md");
    expect(run("file.path")).toBeNull();
    expect(run("file.isEmpty()")).toBe(false);
    expect(run('file.isType("file")')).toBe(true);
    expect(run("file.properties.Due.year")).toBe(2026);
    expect(run('file.properties["Price"]')).toBe(12.5);
    // Linked pages: typed by their collection, so a relation reads as links, one hop further.
    expect(run("Tasks[0].asFile().properties.Project[0].asFile().name")).toBe("Atlas");
    expect(run("Tasks[1].asFile().properties.Done")).toBe(true);
    expect(run('Tasks.filter(value.asFile().hasProperty("Done")).length')).toBe(1);
    expect(run('file("Ship").properties.Estimate')).toBe(5);
    expect(run('file("[[Ship]]").name')).toBe("Ship");
    expect(run('file("Nowhere")')).toBeNull();
    expect(run('link("Nowhere").asFile()')).toBeNull();
    expect(run("Tasks[0] == file(Tasks[0])")).toBe(true);
    expect(run("Tasks.contains(file(Tasks[2]))")).toBe(true);
    expect(run('file.hasLink("Review")')).toBe(true);
    expect(run('file.hasLink("Nowhere")')).toBe(false);
    expect(run('file.hasTag("A", "c")')).toBe(true);
    expect(run('file.hasTag("c")')).toBe(false);
    expect(run("Tasks[1].linksTo(file)")).toBe(false);
  });
});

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
    (await ops.database.create({ workspaceId: "ws1", title })).database.id;
  const add = (databaseId: string, name: string, type: PropertyType, config = {}) =>
    ops.database.addProperty({ databaseId, name, type, config });
  const row = async (databaseId: string, title: string, values = {}) =>
    (await ops.database.createRow({ databaseId, title, values })).id;
  const query = async (databaseId: string, config = {}) =>
    (await ops.database.query({ databaseId, view: { type: "table", config }, today: "2026-03-01" }))
      .rows;
  return { ports, ops, collection, add, row, query };
}

// Clients → Projects → Tasks, with formulas that read the linked pages' properties.
async function agency() {
  const t = setup();
  const tasks = await t.collection("Tasks");
  const projects = await t.collection("Projects");
  const clients = await t.collection("Clients");
  const estimate = await t.add(tasks, "Estimate", "number");
  const done = await t.add(tasks, "Done", "checkbox");
  const projectTasks = await t.add(projects, "Tasks", "relation", {
    relation: { databaseId: tasks },
  });
  const open = await t.add(projects, "Open estimate", "formula", {
    expression:
      "note.Tasks.filter(!value.asFile().properties.Done).map(value.asFile().properties.Estimate).reduce(acc + value, 0)",
  });
  const terse = await t.add(projects, "Open (terse)", "formula", {
    expression:
      "Tasks.filter(!value.asFile().properties.Done).map(value.asFile().properties.Estimate).sum()",
  });
  const clientProjects = await t.add(clients, "Projects", "relation", {
    relation: { databaseId: projects },
  });
  // Two hops: the clients' projects' tasks, through the projects' relation by name.
  const allTasks = await t.add(clients, "All estimates", "formula", {
    expression:
      "Projects.map(value.asFile().properties.Tasks.map(value.asFile().properties.Estimate).sum()).sum()",
  });
  const t1 = await t.row(tasks, "t1", { [estimate.id]: 2 });
  const t2 = await t.row(tasks, "t2", { [estimate.id]: 3, [done.id]: true });
  const t3 = await t.row(tasks, "t3", { [estimate.id]: 5 });
  const t4 = await t.row(tasks, "t4", { [estimate.id]: 8 });
  const p1 = await t.row(projects, "p1", { [projectTasks.id]: [t1, t2] });
  const p2 = await t.row(projects, "p2", { [projectTasks.id]: [t3, t4] });
  await t.row(projects, "p3");
  await t.row(clients, "c1", { [clientProjects.id]: [p1, p2] });
  await t.row(clients, "c2", { [clientProjects.id]: [p1] });
  await t.row(clients, "c3");
  return {
    ...t,
    tasks,
    projects,
    clients,
    P: { open, terse, allTasks, projectTasks, clientProjects },
  };
}

describe("formulas over linked pages", () => {
  it("sum what the linked pages hold", async () => {
    const a = await agency();
    const rows = await a.query(a.projects);
    expect(rows.map((r) => [r.title, r.computed[a.P.open.id], r.computed[a.P.terse.id]])).toEqual([
      ["p1", 2, 2],
      ["p2", 13, 13],
      ["p3", 0, 0],
    ]);
    const clients = await a.query(a.clients);
    expect(clients.map((r) => [r.title, r.computed[a.P.allTasks.id]])).toEqual([
      ["c1", 18],
      ["c2", 5],
      ["c3", 0],
    ]);
  });

  it("follow a change to a linked page", async () => {
    const a = await agency();
    const p1 = (await a.query(a.projects))[0]!;
    const [t1] = p1.computed[a.P.projectTasks.id] as { id: string }[];
    await a.ops.doc.setProperties({ id: t1!.id, set: { Done: true } });
    expect((await a.query(a.projects))[0]!.computed[a.P.open.id]).toBe(0);
  });

  it("filter, sort and group by them", async () => {
    const a = await agency();
    const filtered = await a.query(a.projects, {
      filter: { type: "condition", propertyId: a.P.open.id, op: "gt", value: 1 },
      sorts: [{ propertyId: a.P.open.id, direction: "desc" }],
    });
    expect(filtered.map((r) => r.title)).toEqual(["p2", "p1"]);
    const expression = await a.query(a.clients, {
      filter: {
        type: "expression",
        expression: "Projects.filter(value.asFile().properties.Tasks.length > 1).length == 2",
      },
    });
    expect(expression.map((r) => r.title)).toEqual(["c1"]);
    const grouped = await a.ops.database.query({
      databaseId: a.clients,
      view: { type: "table", config: { groupBy: { propertyId: a.P.allTasks.id } } },
      today: "2026-03-01",
    });
    // Formula groups are keyed (and ordered) by their text, as before.
    expect(grouped.groups.map((g) => [g.key, g.count])).toEqual([
      ["0", 1],
      ["18", 1],
      ["5", 1],
    ]);
  });

  it("load each hop in one batch, along the relations the formula names", async () => {
    const a = await agency();
    const all = [
      ...(await a.ops.database.get({ id: a.clients })).properties,
      ...(await a.ops.database.get({ id: a.projects })).properties,
      ...(await a.ops.database.get({ id: a.tasks })).properties,
    ];
    const clientProps = all.filter((p) => p.databaseId === a.clients);
    // Without the projects' schema, the planner asks for it.
    const missing = new Set<string>();
    planRelated(clientProps, { targets: new Map() }, missing);
    expect([...missing]).toEqual([a.projects]);
    const lookup = { targets: new Map(), schemas: schemaMap(all) };
    const plan = planRelated(clientProps, lookup);
    expect([...plan.keys()]).toEqual([a.P.clientProjects.id]);
    expect([...plan.get(a.P.clientProjects.id)!.next.keys()]).toEqual([a.P.projectTasks.id]);

    const docs = [...a.ports.state.docs.values()];
    const clients = docs.filter((d) => d.parentId === a.clients && !d.deletedAt);
    const loads: number[] = [];
    await loadRelated(clients, plan, async (ids) => {
      loads.push(ids.length);
      return docs.filter((d) => ids.includes(d.id));
    });
    expect(loads).toEqual([2, 4]);

    // A formula that only counts the links opens no page: no second hop.
    const counts = clientProps.map((p) =>
      p.id === a.P.allTasks.id ? { ...p, config: { expression: "Projects.length" } } : p,
    );
    expect(planRelated(counts, lookup).get(a.P.clientProjects.id)!.next.size).toBe(0);
  });
});
