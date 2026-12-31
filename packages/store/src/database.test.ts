import { afterEach, describe, expect, it, setSystemTime } from "bun:test";

import { FOLDED_LETTERS, foldText, SUMMARY_NAMES } from "@lydie/contract";
import type {
  FilterNode,
  GroupBy,
  PropertyValue,
  RollupFunction,
  ViewConfigInput,
  ViewRow,
  ViewWindowInput,
} from "@lydie/contract";
import type { ViewItem } from "@lydie/contract/collection";
import { createRuntime } from "@lydie/runtime";
import type { Runtime } from "@lydie/runtime";
import { createMemoryPorts } from "@lydie/runtime/memory";

import { liveDefinition } from "./live-definition.ts";
import { queries } from "./queries.ts";
import { closeTestStores, nextLive, openTestStore, waitFor } from "./test-utils.ts";
import { fold } from "./views.ts";

afterEach(closeTestStores);

const WS = "ws1";
const ME = "u1";
const TODAY = "2026-03-01";

function deterministic() {
  let tick = Date.parse("2026-02-20T10:00:00.000Z");
  let n = 0;
  const uuid = () => `0193a5e2-7c3b-7000-8000-${String(n++).padStart(12, "0")}`;
  return { clock: { now: () => new Date((tick += 3_600_000)) }, ids: { uuid } };
}

// A tasks database with every stored type, a related projects database, messy hand-edited values
// and a trashed row. Returns the property ids.
async function scenario(runtime: Runtime) {
  const { ops } = runtime;
  const projects = await ops.database.create({ workspaceId: WS, title: "Projects" });
  const tasks = await ops.database.create({ workspaceId: WS, title: "Tasks" });
  const db = tasks.database.id;
  const add = (
    name: string,
    type: Parameters<typeof ops.database.addProperty>[0]["type"],
    config = {},
  ) => ops.database.addProperty({ databaseId: db, name, type, config });
  const P = {
    title: tasks.properties[0]!,
    status: await add("Status", "status"),
    priority: await add("Priority", "select", {
      options: [
        { name: "High", color: "red" },
        { name: "Low", color: "gray" },
      ],
    }),
    tags: await add("Tags", "multiSelect", { options: [{ name: "b" }, { name: "a" }] }),
    estimate: await add("Estimate", "number"),
    due: await add("Due", "date", { range: true, includeTime: true }),
    done: await add("Done", "checkbox"),
    url: await add("Link", "url"),
    notes: await add("Notes", "text"),
    owner: await add("Owner", "person"),
    files: await add("Files", "files"),
    created: await add("Created", "createdTime"),
    by: await add("Created by", "createdBy"),
    project: await ops.database.addProperty({
      databaseId: db,
      name: "Project",
      type: "relation",
      config: { relation: { databaseId: projects.database.id, twoWay: true } },
    }),
  };
  const budget = await ops.database.addProperty({
    databaseId: projects.database.id,
    name: "Budget",
    type: "number",
  });
  const pr = [];
  for (const [title, b] of [
    ["Atlas", 100],
    ["Boreal", 40],
    ["Cirrus", 7],
  ] as const) {
    pr.push(
      await ops.database.createRow({
        databaseId: projects.database.id,
        title,
        values: { [budget.id]: b },
      }),
    );
  }
  const words = ["alpha", "Beta", "gamma", "delta", "Épsilon", "zeta", "", "eta"];
  const rows = [];
  for (let i = 0; i < 40; i++) {
    const values: Record<string, PropertyValue> = {};
    const pick = <T>(list: readonly T[], k: number) => list[(i * k + 3) % list.length]!;
    if (i % 5 !== 0) values[P.status.id] = pick(["Not started", "In progress", "Done"], 7);
    if (i % 3 !== 0) values[P.priority.id] = pick(["High", "Low", "Medium"], 5);
    if (i % 4 !== 1) values[P.tags.id] = pick([["a"], ["b"], ["a", "b"], ["c"]], 3);
    if (i % 6 !== 2) values[P.estimate.id] = pick([0, 1, 2.5, 8, -3, 13], 11);
    if (i % 7 !== 3) {
      values[P.due.id] = pick(
        [
          "2026-02-27",
          "2026-03-01",
          "2026-03-01T09:30",
          "2026-03-04/2026-03-06",
          "2026-03-15",
          "2026-04-02",
          "2025-12-31T23:00",
        ],
        13,
      );
    }
    if (i % 2 === 0) values[P.done.id] = i % 4 === 0;
    if (i % 3 === 1) values[P.url.id] = `https://example.com/${pick(words, 3)}`;
    values[P.notes.id] = pick(words, 9);
    if (i % 4 !== 3) values[P.owner.id] = pick([[ME], ["ana"], [ME, "ana"]], 5);
    if (i % 9 === 0) values[P.files.id] = ["https://x/1.png"];
    if (i % 3 !== 2) values[P.project.id] = [pr[i % 3]!.id];
    const title = `${pick(["Write", "review", "Ship", "plan", "Ádd"], 3)} ${pick(words, 5)} ${i}`;
    rows.push(await ops.database.createRow({ databaseId: db, title, values }));
  }
  // Hand-edited values of the wrong shape, as a file could hold them.
  await ops.doc.setProperties({
    id: rows[0]!.id,
    set: { Estimate: "12", Notes: true, Status: ["Done"] },
  });
  await ops.doc.setProperties({ id: rows[1]!.id, set: { Tags: "a", Due: "", Priority: 5 } });
  await ops.doc.setProperties({ id: rows[2]!.id, set: { Owner: "solo", Done: "true" } });
  // An item listed twice, and text that differs from another row's only in case.
  await ops.doc.setProperties({
    id: rows[4]!.id,
    set: { Tags: ["a", "a"], Owner: [ME, ME], Notes: "ALPHA" },
  });
  await ops.doc.delete({ id: rows[3]!.id });
  // A row created by an agent, for createdBy filters.
  await runtime
    .as({ type: "agent", id: "a1", app: "claude", onBehalfOf: ME })
    .database.createRow({ databaseId: db, title: "From agent" });
  return { db, P, projects, budget };
}

// Links and people whose ids sort otherwise than what they show, added to `scenario`: a project
// titled as another but for case, tasks that link trashed and missing pages (beside a live one, and
// alone), text and a boolean in a number property, and text that differs in case and accents alone.
async function labelScenario(runtime: Runtime, s: Awaited<ReturnType<typeof scenario>>) {
  const { ops } = runtime;
  const project = (title: string) =>
    ops.database.createRow({ databaseId: s.projects.database.id, title });
  const first = await project("zulu");
  const same = await project("atlas");
  const accented = await project("Épic");
  const unlinked = await project("Nobody links here");
  const gone = await project("Gone");
  await ops.doc.delete({ id: gone.id });
  const tasks = (
    await ops.database.query({
      databaseId: s.db,
      view: { type: "table", config: { sorts: [{ propertyId: s.P.title.id }] } },
      window: { limit: 100 },
    })
  ).rows;
  const missing = "01930000-0000-7000-8000-00000000dead";
  const set = (i: number, values: Record<string, PropertyValue>) =>
    ops.doc.setProperties({ id: tasks[i]!.id, set: values });
  await set(0, { Project: [first.id, gone.id, same.id, first.id], Estimate: "n/a" });
  await set(1, { Project: [gone.id], Estimate: "Later" });
  await set(2, { Project: [missing], Estimate: true });
  await set(3, { Project: [accented.id], Estimate: "1e1" });
  await set(4, { Project: same.id, Estimate: "0x10" });
  const plain = await project("epic");
  const upper = await project("ÉPIC");
  await set(5, { Project: [plain.id], Notes: "Århus", Link: "https://example.com/Ærø" });
  await set(6, { Project: [upper.id], Notes: "ÅRHUS", Link: "https://example.com/ÆRØ" });
  await set(7, { Project: [accented.id, same.id], Notes: "arhus" });
  await set(8, { Project: [plain.id, first.id], Notes: "Straße Жук" });
  await set(9, { Notes: "STRASSE Жук" });
  await set(10, { Notes: "épsilon", Estimate: "Été" });
  await set(11, { Notes: "漢字 é", Estimate: "ete" });
  for (const [i, title] of ["Émile", "emile", "ÉMILE", "Emile", "Ørsted", "Zoe"].entries()) {
    await ops.doc.rename({ id: tasks[12 + i]!.id, title });
  }
  return { gone: gone.id, missing, unlinked: unlinked.id, first: first.id };
}

const PEOPLE = [
  { id: ME, name: "zoe" },
  { id: "ana", name: "Bo" },
];

// Rollups over the projects (LYD-486), added to `scenario`: every function SQL computes, over a
// number, a checkbox, a list and the title, plus some only JavaScript computes; tasks that point
// at a trashed project, at an id that names nothing, at one project twice, and at one by a
// scalar id.
async function rollupScenario(runtime: Runtime, s: Awaited<ReturnType<typeof scenario>>) {
  const { ops } = runtime;
  const projectsDb = s.projects.database.id;
  const add = (
    name: string,
    type: Parameters<typeof ops.database.addProperty>[0]["type"],
    config = {},
  ) => ops.database.addProperty({ databaseId: projectsDb, name, type, config });
  const active = await add("Active", "checkbox");
  const labels = await add("Labels", "multiSelect", { options: [{ name: "x" }, { name: "Y" }] });
  const code = await add("Code", "text");
  const title = (await ops.database.get({ id: projectsDb })).properties.find(
    (p) => p.type === "title",
  )!;
  const projects = (
    await ops.database.query({
      databaseId: projectsDb,
      view: { type: "table", config: { sorts: [{ propertyId: title.id }] } },
    })
  ).rows;
  const [atlas, boreal, cirrus] = projects.map((r) => r.id);
  const set = (id: string, values: Record<string, PropertyValue>) =>
    ops.database.setValues({ databaseId: projectsDb, rowIds: [id], set: values });
  await set(atlas!, { [active.id]: true, [labels.id]: ["x", "Y"], [code.id]: "A-1" });
  await set(boreal!, { [active.id]: false, [labels.id]: ["Y"], [code.id]: "" });
  await set(cirrus!, { [labels.id]: [], [code.id]: "C-3" });
  // Hand-edited values: a number as text, a boolean in a text property, a number in a list.
  await ops.doc.setProperties({ id: cirrus!, set: { Budget: "12", Labels: 5 } });
  const delta = await ops.database.createRow({
    databaseId: projectsDb,
    title: "delta",
    values: { [s.budget.id]: 12, [active.id]: true, [code.id]: "A-1", [labels.id]: ["y", "X"] },
  });
  await ops.doc.setProperties({ id: delta.id, set: { Code: true } });
  const gone = await ops.database.createRow({
    databaseId: projectsDb,
    title: "Gone",
    values: { [s.budget.id]: 1000, [active.id]: true, [labels.id]: ["x"] },
  });
  await ops.doc.delete({ id: gone.id });
  const tasks = (
    await ops.database.query({
      databaseId: s.db,
      view: { type: "table", config: { sorts: [{ propertyId: s.P.title.id }] } },
      window: { limit: 100 },
    })
  ).rows;
  await ops.doc.setProperties({ id: tasks[0]!.id, set: { Project: [atlas!, atlas!, gone.id] } });
  await ops.doc.setProperties({
    id: tasks[1]!.id,
    set: { Project: ["not-an-id", "01930000-0000-7000-8000-00000000dead", delta.id] },
  });
  await ops.doc.setProperties({ id: tasks[2]!.id, set: { Project: delta.id } });
  await ops.doc.setProperties({ id: tasks[4]!.id, set: { Project: [gone.id] } });
  await ops.doc.setProperties({ id: tasks[5]!.id, set: { Project: [cirrus!, delta.id, boreal!] } });

  // Rollups of computed targets (LYD-487), in JavaScript in every engine: a formula of the
  // projects, a rollup of the projects over their tasks (two hops: back to the tasks), and a
  // formula that reads that rollup.
  const taskEstimate = await ops.database.addProperty({
    databaseId: projectsDb,
    name: "Task estimate",
    type: "rollup",
    config: {
      rollup: {
        relationPropertyId: s.P.project.config.relation!.reversePropertyId!,
        targetPropertyId: s.P.estimate.id,
        function: "sum",
      },
    },
  });
  const weight = await add("Weight", "formula", { expression: "Budget * 2" });
  const mixed = await add("Mixed", "formula", {
    expression: 'if(Budget, formula["Task estimate"] * 100 + Budget, 0)',
  });

  // Projects of the projects, one of them trashed: a rollup of links reads two hops.
  const parts = await add("Parts", "relation", { relation: { databaseId: projectsDb } });
  await set(atlas!, { [parts.id]: [delta.id, boreal!] });
  await ops.doc.setProperties({ id: boreal!, set: { Parts: [gone.id] } });
  await ops.doc.setProperties({ id: cirrus!, set: { Parts: [boreal!] } });
  const opened = await add("Opened", "createdTime");
  const links = await add("Links", "formula", { expression: "note.Parts" });

  const R: Record<string, string> = {};
  const rollup = async (name: string, target: { id: string }, fn: string) => {
    const p = await ops.database.addProperty({
      databaseId: s.db,
      name,
      type: "rollup",
      config: {
        rollup: {
          relationPropertyId: s.P.project.id,
          targetPropertyId: target.id,
          function: fn as RollupFunction,
        },
      },
    });
    R[name] = p.id;
  };
  for (const fn of [
    "count",
    "sum",
    "average",
    "min",
    "max",
    "range",
    "countValues",
    "countUnique",
    "countEmpty",
    "countNotEmpty",
    "percentEmpty",
    "percentNotEmpty",
    "checked",
    "unchecked",
    "median",
    "showOriginal",
    "earliest",
  ]) {
    await rollup(`budget ${fn}`, s.budget, fn);
  }
  for (const fn of [
    "checked",
    "unchecked",
    "percentChecked",
    "percentUnchecked",
    "countUnique",
    "countEmpty",
    "sum",
  ]) {
    await rollup(`active ${fn}`, active, fn);
  }
  for (const fn of ["countValues", "countUnique", "countEmpty", "earliest", "latest", "sum"]) {
    await rollup(`labels ${fn}`, labels, fn);
  }
  for (const fn of ["earliest", "latest", "countUnique", "percentChecked", "average"]) {
    await rollup(`title ${fn}`, title, fn);
  }
  for (const fn of ["countUnique", "percentEmpty", "countValues", "latest"]) {
    await rollup(`code ${fn}`, code, fn);
  }
  for (const fn of ["min", "max", "latest", "range"]) await rollup(`opened ${fn}`, opened, fn);
  for (const fn of ["showOriginal", "showUnique", "countUnique", "countEmpty", "latest"]) {
    await rollup(`parts ${fn}`, parts, fn);
    await rollup(`links ${fn}`, links, fn);
  }
  await rollup("weight sum", weight, "sum");
  await rollup("task estimate sum", taskEstimate, "sum");
  await rollup("mixed max", mixed, "max");
  return R;
}

// The view cases over those rollups: filters, sorts (both directions, empties last), groups with
// windows, and mixes, including some that only JavaScript runs.
function rollupCases(P: Awaited<ReturnType<typeof scenario>>["P"], R: Record<string, string>) {
  const c = (propertyId: string, op: string, value?: unknown): FilterNode =>
    ({
      type: "condition",
      propertyId,
      op,
      ...(value === undefined ? {} : { value }),
    }) as FilterNode;
  const cases: { config: ViewConfigInput; window: ViewWindowInput }[] = [];
  const byTitle = { propertyId: P.title.id };
  // Every function computes its value once; the operators compile the same whichever function
  // gave the value, so they run on a few rollups only.
  for (const id of Object.values(R)) {
    cases.push({ config: { sorts: [{ propertyId: id }, byTitle] }, window: {} });
  }
  for (const name of ["budget sum", "budget percentEmpty", "active percentChecked"]) {
    const id = R[name]!;
    for (const filter of [
      c(id, "gt", 10),
      c(id, "lte", 0),
      c(id, "eq", 47),
      c(id, "eq", "0.5"),
      c(id, "between", [0.5, 100]),
      c(id, "in", [2, 147, "x"]),
      c(id, "notIn", [0, 1]),
      c(id, "neq", 40),
      c(id, "isEmpty"),
      c(id, "isNotEmpty"),
    ]) {
      cases.push({ config: { filter, sorts: [byTitle] }, window: {} });
    }
    cases.push({ config: { sorts: [{ propertyId: id, direction: "desc" }] }, window: {} });
  }
  {
    const id = R["title latest"]!;
    for (const filter of [
      c(id, "eq", "Atlas"),
      c(id, "contains", "a"),
      c(id, "notContains", "y"),
      c(id, "startsWith", "b"),
      c(id, "endsWith", "S"),
      c(id, "gt", "Boreal"),
      c(id, "in", ["x", "Y"]),
      c(id, "isEmpty"),
      c(id, "isNotEmpty"),
    ]) {
      cases.push({ config: { filter, sorts: [byTitle] }, window: {} });
    }
    cases.push({ config: { sorts: [{ propertyId: id, direction: "desc" }, byTitle] }, window: {} });
  }
  for (const name of [
    "budget count",
    "budget countUnique",
    "active checked",
    "labels countValues",
    "title earliest",
    "labels latest",
    "title countUnique",
  ]) {
    const id = R[name]!;
    for (const window of [{}, { offset: 2, limit: 4 }, { group: "1" }, { group: null }]) {
      cases.push({ config: { groupBy: { propertyId: id, direction: "asc" } }, window });
    }
    cases.push({
      config: {
        groupBy: { propertyId: id, direction: "desc", hideEmpty: true },
        sorts: [{ propertyId: R["budget sum"]!, direction: "desc" }],
      },
      window: {},
    });
  }
  cases.push({
    config: {
      filter: {
        type: "group",
        combinator: "and",
        children: [c(R["budget sum"]!, "gt", 0), c(R["active percentChecked"]!, "lt", 1)],
      },
      groupBy: { propertyId: R["budget count"]!, direction: "asc", order: ["2", "1", null] },
      subGroupBy: { propertyId: P.done.id, direction: "asc" },
      sorts: [{ propertyId: R["title latest"]!, direction: "desc" }],
      limit: 9,
    },
    window: { offset: 1, limit: 5 },
  });
  {
    const id = R["opened max"]!;
    for (const filter of [
      c(id, "eq", "Feb 20, 2026"),
      c(id, "between", ["2026-02-21", "2026-02-20"]),
      c(id, "gt", "2026-02-20T13:00"),
      c(id, "notIn", ["2026-02-20", "someday"]),
      c(id, "contains", "2026-02"),
    ]) {
      cases.push({ config: { filter, sorts: [byTitle] }, window: {} });
    }
  }
  // Only JavaScript: a median, a list of values, the earliest of numbers, a number's text, and
  // grouping by a sum.
  cases.push({ config: { sorts: [{ propertyId: R["budget median"]! }] }, window: {} });
  cases.push({ config: { filter: c(R["budget showOriginal"]!, "contains", "40") }, window: {} });
  cases.push({ config: { filter: c(R["parts showOriginal"]!, "startsWith", "bor") }, window: {} });
  cases.push({
    config: { filter: c(R["budget sum"]!, "contains", "4"), sorts: [byTitle] },
    window: {},
  });
  cases.push({
    config: { groupBy: { propertyId: R["budget sum"]!, direction: "asc" } },
    window: {},
  });
  cases.push({ config: { filter: c(R["code latest"]!, "isNotEmpty") }, window: {} });
  cases.push({
    config: { groupBy: { propertyId: R["parts showUnique"]!, direction: "asc" }, sorts: [byTitle] },
    window: {},
  });
  return cases;
}

async function both() {
  const memoryPorts = createMemoryPorts();
  const memory = createRuntime({
    ...memoryPorts,
    actor: { type: "user", id: ME },
    ...deterministic(),
  });
  memoryPorts.state.people.set(WS, PEOPLE);
  const { store } = await openTestStore();
  for (const { id, name } of PEOPLE) {
    await store.db.execute(
      "INSERT INTO workspace_members (id, workspace_id, user_id, role, user_name, user_email) VALUES (?, ?, ?, 'member', ?, 'x@example.com')",
      [`m-${id}`, WS, id, name],
    );
  }
  const sqlite = createRuntime({
    ...store.ports,
    actor: { type: "user", id: ME },
    ...deterministic(),
  });
  const a = await scenario(memory);
  const b = await scenario(sqlite);
  expect(b.db).toBe(a.db);
  return { memory, sqlite, store, memoryPorts, scenarios: { memory: a, sqlite: b }, ...a };
}

describe("database view parity (SQL vs JavaScript)", () => {
  it("gives identical results for filters, sorts, groups and windows", async () => {
    const { memory, sqlite, db, P, store, scenarios } = await both();
    const L = await labelScenario(memory, scenarios.memory);
    expect(await labelScenario(sqlite, scenarios.sqlite)).toEqual(L);
    // The store runs views in SQL; the memory backend in JavaScript.
    expect(store.ports.db).toBeDefined();
    const c = (propertyId: string, op: string, value?: unknown): FilterNode =>
      ({
        type: "condition",
        propertyId,
        op,
        ...(value === undefined ? {} : { value }),
      }) as FilterNode;
    const and = (...children: FilterNode[]): FilterNode => ({
      type: "group",
      combinator: "and",
      children,
    });
    const or = (...children: FilterNode[]): FilterNode => ({
      type: "group",
      combinator: "or",
      children,
    });
    const none = (...children: FilterNode[]): FilterNode => ({
      type: "group",
      combinator: "not",
      children,
    });
    const g = (propertyId: string, extra: Partial<GroupBy> = {}): GroupBy => ({
      propertyId,
      direction: "asc",
      ...extra,
    });

    const filters: FilterNode[] = [
      c(P.status.id, "eq", "Done"),
      c(P.status.id, "neq", "Done"),
      c(P.status.id, "in", ["Done", "Not started"]),
      c(P.status.id, "notIn", ["Done"]),
      c(P.status.id, "isEmpty"),
      c(P.priority.id, "eq", "Medium"),
      c(P.tags.id, "contains", "a"),
      c(P.tags.id, "notContains", "a"),
      c(P.tags.id, "in", ["b", "c"]),
      c(P.tags.id, "isEmpty"),
      c(P.tags.id, "isNotEmpty"),
      c(P.estimate.id, "gt", 1),
      c(P.estimate.id, "lte", 0),
      c(P.estimate.id, "eq", 12),
      c(P.estimate.id, "between", [0, 8]),
      c(P.estimate.id, "neq", 8),
      c(P.estimate.id, "isEmpty"),
      c(P.due.id, "eq", "2026-03-01"),
      c(P.due.id, "lt", { relative: "today" }),
      c(P.due.id, "gte", { relative: "today", amount: 1, unit: "week" }),
      c(P.due.id, "between", [
        { relative: "today", amount: -1, unit: "week" },
        { relative: "today", amount: 1, unit: "week" },
      ]),
      c(P.due.id, "gt", "2026-03-01T09:00"),
      c(P.due.id, "isEmpty"),
      c(P.done.id, "eq", true),
      c(P.done.id, "eq", false),
      c(P.url.id, "contains", "EXAMPLE"),
      c(P.url.id, "startsWith", "https://example.com/b"),
      c(P.url.id, "endsWith", "ta"),
      c(P.notes.id, "contains", "ps"),
      c(P.notes.id, "eq", "true"),
      c(P.notes.id, "eq", "Alpha"),
      c(P.notes.id, "neq", "BETA"),
      c(P.notes.id, "in", ["ALPHA", "zeta", "épsilon"]),
      c(P.status.id, "eq", "done"),
      c(P.estimate.id, "between", [8, 0]),
      c(P.estimate.id, "in", ["250%", "x", 8]),
      c(P.estimate.id, "contains", "1"),
      c(P.due.id, "between", ["2026-03-15", "2026-03-01"]),
      c(P.due.id, "between", ["2026-03-04", "2026-03-01T09:30"]),
      c(P.due.id, "eq", "Mar 1, 2026"),
      c(P.due.id, "gte", "2026"),
      c(P.due.id, "neq", "someday"),
      c(P.done.id, "eq", "yes"),
      c(P.owner.id, "contains", "ANA"),
      c(P.notes.id, "notContains", "a"),
      c(P.notes.id, "isNotEmpty"),
      c(P.notes.id, "gt", "delta"),
      c(P.title.id, "startsWith", "write"),
      c(P.title.id, "contains", "ád"),
      c(P.title.id, "contains", "AD"),
      c(P.title.id, "eq", "émile"),
      c(P.title.id, "startsWith", "ør"),
      c(P.notes.id, "contains", "ÅRH"),
      c(P.notes.id, "notContains", "é"),
      c(P.notes.id, "in", ["århus", "strasse жук", "Strasse Жук"]),
      c(P.notes.id, "endsWith", "É"),
      c(P.notes.id, "startsWith", "straß"),
      c(P.url.id, "endsWith", "aero"),
      c(P.owner.id, "contains", { me: true }),
      c(P.owner.id, "in", ["solo", "ana"]),
      c(P.files.id, "isNotEmpty"),
      c(P.project.id, "contains", "01933e6f-2284-0000-0000-000000000000"),
      c(P.project.id, "contains", L.first),
      c(P.project.id, "isEmpty"),
      c(P.project.id, "isNotEmpty"),
      c(P.created.id, "gte", "2026-02-22"),
      c(P.by.id, "eq", { me: true }),
      c(P.by.id, "neq", ME),
      and(c(P.done.id, "eq", false), or(c(P.estimate.id, "gt", 2), c(P.tags.id, "contains", "b"))),
      none(c(P.status.id, "eq", "Done"), c(P.priority.id, "eq", "Low")),
      or(),
    ];
    const sorts = [
      [{ propertyId: P.title.id }],
      [{ propertyId: P.title.id, direction: "desc" }],
      [{ propertyId: P.notes.id }, { propertyId: P.created.id, direction: "desc" }],
      [{ propertyId: P.notes.id, direction: "desc" }, { propertyId: P.title.id }],
      [{ propertyId: P.project.id, direction: "desc" }],
      [{ propertyId: P.status.id }, { propertyId: P.estimate.id, direction: "desc" }],
      [{ propertyId: P.priority.id, direction: "desc" }],
      [{ propertyId: P.tags.id }],
      [{ propertyId: P.due.id, direction: "desc" }],
      [{ propertyId: P.done.id }, { propertyId: P.notes.id }],
      [{ propertyId: P.owner.id, direction: "desc" }, { propertyId: P.url.id }],
      [{ propertyId: P.project.id }, { propertyId: P.created.id, direction: "desc" }],
      [{ propertyId: P.by.id, direction: "desc" }, { propertyId: P.owner.id }],
      [{ propertyId: P.owner.id }, { propertyId: P.by.id }],
    ];
    const groupings: Pick<ViewConfigInput, "groupBy" | "subGroupBy">[] = [
      { groupBy: g(P.status.id) },
      { groupBy: g(P.status.id, { direction: "desc", hideEmpty: true }) },
      { groupBy: g(P.priority.id, { order: ["Low", null, "High"] }) },
      { groupBy: g(P.tags.id) },
      { groupBy: g(P.due.id, { dateBucket: "week" }) },
      { groupBy: g(P.due.id, { dateBucket: "day", direction: "desc" }) },
      { groupBy: g(P.due.id, { dateBucket: "year" }) },
      { groupBy: g(P.done.id) },
      { groupBy: g(P.estimate.id, { direction: "desc" }) },
      { groupBy: g(P.owner.id) },
      { groupBy: g(P.notes.id) },
      { groupBy: g(P.notes.id, { direction: "desc" }) },
      { groupBy: g(P.project.id) },
      { groupBy: g(P.project.id, { direction: "desc", hideEmpty: true }) },
      { groupBy: g(P.project.id, { order: [L.gone, L.unlinked, null, L.first, L.missing] }) },
      { groupBy: g(P.project.id), subGroupBy: g(P.owner.id, { direction: "desc" }) },
      { groupBy: g(P.by.id), subGroupBy: g(P.project.id) },
      { groupBy: g(P.owner.id, { order: ["ana", "solo", null] }) },
      { groupBy: g(P.estimate.id) },
      { groupBy: g(P.by.id) },
      { groupBy: g(P.status.id), subGroupBy: g(P.owner.id) },
      { groupBy: g(P.tags.id), subGroupBy: g(P.priority.id, { order: ["High", "Low"] }) },
    ];
    const windows: ViewWindowInput[] = [
      { offset: 0, limit: 100 },
      { offset: 3, limit: 5 },
      { offset: 0, limit: 10, group: "Done" },
      { offset: 0, limit: 10, group: null },
      {
        offset: 0,
        limit: 50,
        range: { propertyId: P.due.id, start: "2026-03-01", end: "2026-03-05" },
      },
    ];

    const cases: { config: ViewConfigInput; window: ViewWindowInput }[] = [];
    for (const filter of filters)
      cases.push({ config: { filter, sorts: [{ propertyId: P.title.id }] }, window: {} });
    for (const s of sorts)
      cases.push({ config: { sorts: s as ViewConfigInput["sorts"] }, window: {} });
    for (const grouping of groupings) {
      for (const window of windows)
        cases.push({ config: { ...grouping, sorts: [{ propertyId: P.estimate.id }] }, window });
    }
    cases.push({
      config: { limit: 7, groupBy: g(P.status.id), sorts: [{ propertyId: P.due.id }] },
      window: {},
    });
    cases.push({
      config: { filter: c(P.estimate.id, "gt", 0), groupBy: g(P.tags.id) },
      window: { offset: 2, limit: 3 },
    });

    let checked = 0;
    for (const { config, window } of cases) {
      const input = {
        databaseId: db,
        view: { type: "table" as const, config },
        window,
        today: TODAY,
      };
      const [expected, actual] = await Promise.all([
        memory.ops.database.query(input),
        sqlite.ops.database.query(input),
      ]);
      const summary = (r: typeof actual) => ({
        total: r.total,
        groups: r.groups,
        rows: r.rows.map((x) => `${x.title}|${x.group}|${x.subGroup}`),
      });
      if (JSON.stringify(summary(actual)) !== JSON.stringify(summary(expected))) {
        console.log("MISMATCH", JSON.stringify({ config, window }));
      }
      expect({ config, window, result: summary(actual) }).toEqual({
        config,
        window,
        result: summary(expected),
      });
      expect(actual).toEqual(expected);
      checked++;
    }
    expect(checked).toBe(cases.length);
  });

  it("folds text in SQL as foldText does", async () => {
    const { store } = await openTestStore();
    const texts = [
      ...FOLDED_LETTERS.keys(),
      [...FOLDED_LETTERS.keys()].join(""),
      "",
      "Plain 'ASCII' ~ text",
      "ÅRHUS straße ÆØ, ŁÓDŹ",
      "ΑΒΓ Жук É 漢字 é漢 😀Ä😀",
      "E\u0301 × ÷ \u00a0İ",
      "Tab\tÉ\nLine\u0001\u007fÉnd",
    ];
    const folded = fold({ s: "value", p: [] });
    const rows = await store.db.getAll<{ folded: string }>(
      `SELECT ${folded.s} AS folded FROM json_each(?) ORDER BY key`,
      [...folded.p, JSON.stringify(texts)],
    );
    expect(rows.map((r) => r.folded)).toEqual(texts.map(foldText));
  });

  it("agrees on values a file holds in another type than their property's", async () => {
    const { memory, sqlite, store, memoryPorts, db, P } = await both();
    // By row: numbers where text belongs, days that are none, options by number and objects.
    const rows: Record<string, unknown>[] = [
      { Notes: 1e-5, Status: 1, Tags: ["c", "a"], Due: "now", Estimate: true },
      { Notes: 1e21, Status: 2, Tags: ["a", "b"], Due: "2026", Estimate: 1 },
      { Notes: 2.5, Status: "2", Tags: ["b", "a"], Due: "12:00", Estimate: false },
      { Notes: "2.5", Status: 1e-7, Tags: ["b"], Due: "2026-02-30", Estimate: 1e-7 },
      { Notes: false, Status: true, Tags: { a: "b", c: "a" }, Due: "2026-13-01" },
      { Notes: { a: 1 }, Status: { a: 1 }, Tags: [{ a: "b" }, "a"], Due: { a: 1 } },
      { Notes: 7, Status: 10, Tags: [1e-7, "a"], Due: 20260301, Owner: { x: ME } },
      { Notes: "b", Status: "1", Tags: 5, Due: "2026-03-01 later", Owner: [1e-7] },
      { Notes: "B", Status: null, Tags: [], Due: "2026-03-02/then", Owner: [true, ME] },
    ];
    const ids: string[] = [];
    for (const runtime of [memory, sqlite]) {
      await runtime.ops.database.updateProperty({
        id: P.status.id,
        config: {
          options: [
            { name: "2", group: "todo" },
            { name: "1", group: "inProgress" },
            { name: "1e-7", group: "complete" },
          ],
        },
      });
      for (const [i] of rows.entries()) {
        const { id } = await runtime.ops.database.createRow({ databaseId: db, title: `odd ${i}` });
        if (runtime === memory) ids.push(id);
      }
    }
    // Past the operations, which take no objects: a synced row may hold them.
    for (const ports of [memoryPorts, store.ports]) {
      await ports.db.write(async (tx) => {
        for (const [i, properties] of rows.entries()) {
          await tx.docs.update(ids[i]!, {
            properties: properties as Record<string, PropertyValue>,
          });
        }
      });
    }
    const odd = { type: "condition", propertyId: P.title.id, op: "startsWith", value: "odd" };
    const query = async (runtime: Runtime, config: ViewConfigInput) => {
      const r = await runtime.ops.database.query({
        databaseId: db,
        view: { type: "table", config: { filter: odd as FilterNode, ...config } },
        today: TODAY,
      });
      return {
        groups: r.groups.map((g) => `${g.key} ${g.count}`),
        rows: r.rows.map((x) => `${x.title.slice(4)} ${x.group}`),
      };
    };
    const configs: ViewConfigInput[] = [];
    for (const p of [P.notes, P.status, P.tags, P.due, P.estimate, P.owner, P.files, P.project]) {
      for (const direction of ["asc", "desc"] as const) {
        configs.push({ sorts: [{ propertyId: p.id, direction }] });
        configs.push({ groupBy: { propertyId: p.id, direction } });
      }
    }
    for (const dateBucket of ["day", "week", "month", "year"] as const) {
      configs.push({ groupBy: { propertyId: P.due.id, direction: "asc", dateBucket } });
    }
    for (const config of configs) {
      const expected = await query(memory, config);
      expect({ config, ...(await query(sqlite, config)) }).toEqual({ config, ...expected });
    }

    const order = async (p: { id: string }) =>
      (await query(sqlite, { sorts: [{ propertyId: p.id }] })).rows.map((r) => r.split(" ")[0]);
    // Options 2, 1, 1e-7, then the names that are none; `true` reads as 1.
    expect(await order(P.status)).toEqual(["1", "2", "0", "4", "7", "3", "5", "6", "8"]);
    // Options b, a, c (`scenario` adds it), then the rest; an object is one item.
    expect(await order(P.tags)).toEqual(["3", "2", "1", "0", "4", "7", "5", "6", "8"]);
    const weeks = await query(sqlite, {
      groupBy: { propertyId: P.due.id, direction: "asc", dateBucket: "week" },
    });
    // Sunday March 1st and Monday the 2nd; the other seven start on no day.
    expect(weeks.groups).toEqual(["2026-02-23 1", "2026-03-02 1", "null 7"]);
  });

  it("agrees on computed columns, and on views that need JavaScript", async () => {
    const { memory, sqlite, db, P, budget } = await both();
    for (const runtime of [memory, sqlite]) {
      await runtime.ops.database.addProperty({
        databaseId: db,
        id: "01934000-0000-0000-0000-0000000c02d6",
        name: "Budget",
        type: "rollup",
        config: {
          rollup: {
            relationPropertyId: P.project.id,
            targetPropertyId: budget.id,
            function: "sum",
          },
        },
      });
      await runtime.ops.database.addProperty({
        databaseId: db,
        id: "01934000-0000-0000-0000-000000f0628a",
        name: "Score",
        type: "formula",
        config: { expression: "if(Estimate, Estimate * 2, 0) + Tags.length" },
      });
      // A button has no value: sorting, grouping or filtering by one runs in JavaScript.
      await runtime.ops.database.addProperty({
        databaseId: db,
        id: "01934000-0000-0000-0000-0000000b0770",
        name: "Finish",
        type: "button",
        config: { button: { actions: [{ type: "setValues", values: { Status: "Done" } }] } },
      });
    }
    const button = "01934000-0000-0000-0000-0000000b0770";
    const configs: ViewConfigInput[] = [
      { sorts: [{ propertyId: button }, { propertyId: P.title.id }] },
      { groupBy: { propertyId: button, direction: "asc" } },
      { filter: { type: "condition", propertyId: button, op: "isEmpty" } },
      {
        sorts: [
          { propertyId: "01934000-0000-0000-0000-0000000c02d6", direction: "desc" },
          { propertyId: P.title.id },
        ],
      },
      {
        filter: {
          type: "condition",
          propertyId: "01934000-0000-0000-0000-000000f0628a",
          op: "gt",
          value: 4,
        },
      },
      { filter: { type: "expression", expression: 'Notes.contains("a") || Estimate > 5' } },
      { groupBy: { propertyId: "01934000-0000-0000-0000-000000f0628a", direction: "desc" } },
      { sorts: [{ propertyId: P.estimate.id }] },
    ];
    for (const config of configs) {
      const input = { databaseId: db, view: { type: "table" as const, config }, today: TODAY };
      expect(await sqlite.ops.database.query(input)).toEqual(
        await memory.ops.database.query(input),
      );
    }
  });

  it("agrees on formulas that read linked pages (LYD-500)", async () => {
    const { memory, sqlite, db, P, projects } = await both();
    const projectsDb = projects.database.id;
    const reverse = (await memory.ops.database.get({ id: projectsDb })).properties.find(
      (p) => p.id === P.project.config.relation!.reversePropertyId,
    )!;
    const tasksOf = `note[${JSON.stringify(reverse.key)}]`;
    const formulas = [
      {
        databaseId: projectsDb,
        id: "01934000-0000-0000-0000-0000000f0501",
        name: "Open estimate",
        expression: `${tasksOf}.filter(!value.asFile().properties.Done).map(value.asFile().properties.Estimate).reduce(acc + value, 0)`,
      },
      {
        databaseId: db,
        id: "01934000-0000-0000-0000-0000000f0502",
        name: "Project budget",
        expression: "Project.map(value.asFile().properties.Budget).sum()",
      },
      {
        // Two hops: the tasks of this task's project.
        databaseId: db,
        id: "01934000-0000-0000-0000-0000000f0503",
        name: "Siblings",
        expression: `Project.map(value.asFile().properties[${JSON.stringify(reverse.key)}].length).sum()`,
      },
    ];
    for (const runtime of [memory, sqlite]) {
      for (const f of formulas) {
        await runtime.ops.database.addProperty({
          databaseId: f.databaseId,
          id: f.id,
          name: f.name,
          type: "formula",
          config: { expression: f.expression },
        });
      }
    }
    const [, budget, siblings] = formulas.map((f) => f.id) as [string, string, string];
    const cases: { databaseId: string; config: ViewConfigInput; window?: ViewWindowInput }[] = [
      { databaseId: projectsDb, config: { sorts: [{ propertyId: formulas[0]!.id }] } },
      { databaseId: db, config: {}, window: { limit: 100 } },
      { databaseId: db, config: {}, window: { offset: 5, limit: 10 } },
      {
        databaseId: db,
        config: {
          filter: { type: "condition", propertyId: budget, op: "gt", value: 10 },
          sorts: [{ propertyId: siblings, direction: "desc" }, { propertyId: P.title.id }],
        },
      },
      {
        databaseId: db,
        config: {
          filter: {
            type: "expression",
            expression: "Project.filter(value.asFile().properties.Budget < 50).length > 0",
          },
        },
      },
      {
        databaseId: db,
        config: { groupBy: { propertyId: siblings, direction: "asc" } },
        window: { offset: 0, limit: 5, group: "13" },
      },
    ];
    for (const { databaseId, config, window } of cases) {
      const input = {
        databaseId,
        view: { type: "table" as const, config },
        ...(window ? { window } : {}),
        today: TODAY,
      };
      expect(await sqlite.ops.database.query(input)).toEqual(
        await memory.ops.database.query(input),
      );
    }
    // The formulas have values, not all empty.
    const all = await sqlite.ops.database.query({ databaseId: db, window: { limit: 100 } });
    expect(
      all.rows.some((r) => typeof r.computed[budget] === "number" && r.computed[budget] > 0),
    ).toBe(true);
    expect(
      all.rows.some((r) => typeof r.computed[siblings] === "number" && r.computed[siblings] > 1),
    ).toBe(true);
    const open = await sqlite.ops.database.query({ databaseId: projectsDb });
    expect(open.rows.some((r) => r.computed[formulas[0]!.id] !== 0)).toBe(true);
  });

  it("agrees on rollups computed in SQL (LYD-486)", async () => {
    const { memory, sqlite, store, db, P, projects, budget } = await both();
    const s = { db, P, projects, budget };
    const R = await rollupScenario(memory, s);
    expect(await rollupScenario(sqlite, s)).toEqual(R);
    // Statements with rollups compiled (the `ru` CTE), through the store's own views.
    let compiled = 0;
    const getAll = store.db.getAll.bind(store.db);
    (store.db as { getAll: typeof getAll }).getAll = ((sql: string, params?: unknown[]) => {
      if (sql.includes("ru AS MATERIALIZED")) compiled++;
      return getAll(sql, params);
    }) as typeof getAll;
    const summary = (r: { total: number; groups: unknown; rows: ViewRow[] }) => ({
      total: r.total,
      groups: r.groups,
      rows: r.rows.map((x) => `${x.title}|${x.group}|${x.subGroup}`),
    });
    const cases = rollupCases(P, R);
    for (const { config, window } of cases) {
      const input = {
        databaseId: db,
        view: { type: "table" as const, config },
        window,
        today: TODAY,
      };
      const [expected, actual] = await Promise.all([
        memory.ops.database.query(input),
        sqlite.ops.database.query(input),
      ]);
      if (JSON.stringify(summary(actual)) !== JSON.stringify(summary(expected))) {
        console.log("MISMATCH", JSON.stringify({ config, window }));
      }
      expect({ config, window, result: summary(actual) }).toEqual({
        config,
        window,
        result: summary(expected),
      });
      expect(actual).toEqual(expected);
      const { viewType: _, ...viaStore } = await store.queryView({ ...input, me: ME });
      const { hasMore: __, ...plain } = expected;
      expect(viaStore).toEqual(plain);
    }
    // Most cases ran in SQL; the JavaScript-only ones at the end did not.
    console.log(`rollup views: ${cases.length} cases, ${compiled} compiled to SQL`);
    // The rollups of computed targets have values (not all empty).
    const all = await sqlite.ops.database.query({ databaseId: db, window: { limit: 100 } });
    const valuesOf = (name: string) => all.rows.map((r) => r.computed[R[name]!]);
    expect(
      valuesOf("task estimate sum").filter((v) => typeof v === "number" && v !== 0).length,
    ).toBeGreaterThan(5);
    // Atlas listed twice: 2 × 100 × 2.
    expect(valuesOf("weight sum")).toContain(400);
    expect(valuesOf("mixed max").some((v) => typeof v === "number" && v > 100)).toBe(true);
    expect(compiled).toBeGreaterThan(cases.length * 0.8);
    expect(compiled).toBeLessThan(cases.length);
    // Over 100 cases on two runtimes: slow when every package's tests run at once beside it.
  }, 120_000);

  it("agrees on the day of a created time in a time zone", async () => {
    const memoryPorts = createMemoryPorts();
    const { store } = await openTestStore();
    // Copenhagen: 23:30 on Feb 28, 00:30 on Mar 1 (a Sunday) and Jul 2, both sides of summer time.
    const instants = [
      "2026-02-28T22:30:00.000Z",
      "2026-02-28T23:30:00.000Z",
      "2026-03-01T22:59:59.999Z",
      "2026-07-01T21:59:00.000Z",
      "2026-07-01T22:30:00.000Z",
    ];
    const cases = async (ports: typeof memoryPorts | typeof store.ports) => {
      let at = "2026-02-01T00:00:00.000Z";
      const { ops } = createRuntime({
        ...ports,
        actor: { type: "user", id: ME },
        clock: { now: () => new Date(at) },
      });
      const { database } = await ops.database.create({ workspaceId: WS, title: "Log" });
      const databaseId = database.id;
      const created = await ops.database.addProperty({
        databaseId,
        name: "Created",
        type: "createdTime",
      });
      const due = await ops.database.addProperty({ databaseId, name: "Due", type: "date" });
      for (const [i, instant] of instants.entries()) {
        at = instant;
        await ops.database.createRow({
          databaseId,
          title: String(i),
          values: { [due.id]: "2026-02-28T23:30" },
        });
      }
      at = "2026-03-01T12:00:00.000Z";
      const query = async (
        config: ViewConfigInput,
        window: ViewWindowInput = {},
        timeZone: string | undefined = "Europe/Copenhagen",
      ) =>
        ops.database.query({
          databaseId,
          view: { type: "table", config },
          window,
          ...(timeZone ? { timeZone } : {}),
        });
      const filtered = async (p: { id: string }, op: string, value: unknown, zone?: string) =>
        (
          await query(
            { filter: { type: "condition", propertyId: p.id, op, value } as FilterNode },
            {},
            zone,
          )
        ).rows.map((r) => r.title);
      const grouped = async (p: { id: string }, dateBucket: GroupBy["dateBucket"]) =>
        (await query({ groupBy: { propertyId: p.id, direction: "asc", dateBucket } })).groups.map(
          (g) => `${g.key} ${g.count}`,
        );
      return {
        today: await filtered(created, "eq", { relative: "today" }),
        todayInUtc: await filtered(created, "eq", { relative: "today" }, "UTC"),
        before: await filtered(created, "lt", "2026-03-01"),
        since: await filtered(created, "gte", "2026-02-28T23:30:00.000Z"),
        days: await grouped(created, "day"),
        weeks: await grouped(created, "week"),
        months: await grouped(created, "month"),
        calendar: (
          await query(
            {},
            { range: { propertyId: created.id, start: "2026-03-01", end: "2026-07-02" } },
          )
        ).rows.map((r) => r.title),
        dates: await grouped(due, "day"),
      };
    };
    const expected = {
      today: ["1", "2"],
      todayInUtc: ["2"],
      before: ["0"],
      since: ["1", "2", "3", "4"],
      days: ["2026-02-28 1", "2026-03-01 2", "2026-07-01 1", "2026-07-02 1"],
      weeks: ["2026-02-23 3", "2026-06-29 2"],
      months: ["2026-02 1", "2026-03 2", "2026-07 2"],
      calendar: ["1", "2", "3"],
      dates: ["2026-02-28 5"],
    };
    expect(await cases(memoryPorts)).toEqual(expected);
    expect(await cases(store.ports)).toEqual(expected);
  });

  it("agrees on every database operation's results", async () => {
    const { memory, sqlite, db, P } = await both();
    for (const runtime of [memory, sqlite]) {
      const { ops } = runtime;
      const tags = (await ops.database.get({ id: db })).properties.find((p) => p.id === P.tags.id)!;
      await ops.database.updateOption({
        propertyId: tags.id,
        optionId: tags.config.options![1]!.id,
        name: "aa",
      });
      await ops.database.changePropertyType({ id: P.priority.id, type: "multiSelect" });
      await ops.database.updateProperty({ id: P.notes.id, key: "Notes 2" });
      await ops.database.createView({ databaseId: db, name: "Board", type: "board" });
      const rows = (await ops.database.query({ databaseId: db, window: { limit: 5 } })).rows;
      await ops.database.setValues({
        databaseId: db,
        rowIds: rows.map((r) => r.id),
        set: { [P.status.id]: "Blocked" },
      });
      await ops.database.duplicateRows({ databaseId: db, rowIds: [rows[0]!.id] });
      await runtime.history.undo();
      await runtime.history.undo();
    }
    expect(await sqlite.ops.database.get({ id: db })).toEqual(
      await memory.ops.database.get({ id: db }),
    );
    const input = {
      databaseId: db,
      view: { type: "table" as const, config: { sorts: [{ propertyId: P.title.id }] } },
      today: TODAY,
    };
    expect(await sqlite.ops.database.query(input)).toEqual(await memory.ops.database.query(input));
    expect((await sqlite.ops.database.list({ workspaceId: WS })).databases).toEqual(
      (await memory.ops.database.list({ workspaceId: WS })).databases,
    );
  });
});

// Summaries over seeded random values of every shape a page can hold, set through the
// operations and hand-edited as a file could hold them.
async function summaryScenario(runtime: Runtime, db: string, P: Record<string, { id: string }>) {
  const { ops } = runtime;
  const extra = [
    { id: "01934000-0000-0000-0000-00000000a001", name: "Ref", type: "uniqueId" as const },
    { id: "01934000-0000-0000-0000-00000000a002", name: "Edited", type: "updatedTime" as const },
    { id: "01934000-0000-0000-0000-00000000a003", name: "Edited by", type: "updatedBy" as const },
    { id: "01934000-0000-0000-0000-00000000a004", name: "Go", type: "button" as const },
  ];
  for (const p of extra) await ops.database.addProperty({ databaseId: db, ...p });
  let seed = 7;
  const random = () => {
    seed = (seed * 1103515245 + 12345) % 2147483648;
    return seed / 2147483648;
  };
  const any = <T>(list: readonly T[]) => list[Math.floor(random() * list.length)]!;
  const messy = [
    "",
    [],
    "x",
    "Zed",
    "12",
    "2026-01-05",
    "2026-01-05T08:00/2026-02-01",
    "2025-06-30/2025-07-02",
    3,
    2.75,
    0.1,
    -1,
    1e3,
    true,
    false,
    ["a"],
    ["a", "b"],
  ];
  const keys = ["Estimate", "Notes", "Due", "Done", "Tags", "Owner", "Status", "Priority", "Link"];
  for (let i = 0; i < 60; i++) {
    const values: Record<string, PropertyValue> = {};
    if (random() < 0.7) values[P.estimate!.id] = any([0, 1, 2.5, 0.1, 0.2, 7, -3, 13, 0.3]);
    if (random() < 0.7)
      values[P.due!.id] = any([
        "2026-02-27",
        "2026-03-01T09:30",
        "2026-03-04/2026-03-06",
        "2025-12-31",
      ]);
    if (random() < 0.6) values[P.done!.id] = random() < 0.5;
    if (random() < 0.6) values[P.priority!.id] = any(["High", "Low"]);
    if (random() < 0.6) values[P.tags!.id] = any([["a"], ["b"], ["a", "b"]]);
    if (random() < 0.5) values[P.notes!.id] = any(["one", "two", "", "Two"]);
    const row = await ops.database.createRow({
      databaseId: db,
      title: any(["A", "b", "A", "Ç"]),
      values,
    });
    if (random() < 0.4) {
      const key = any(keys);
      await ops.doc.setProperties({ id: row.id, set: { [key]: any(messy) as PropertyValue } });
    }
  }
}

describe("view summaries (SQL vs JavaScript)", () => {
  it("agree for every summary and property type, over the view and per group", async () => {
    const { memory, sqlite, db, P, store } = await both();
    for (const runtime of [memory, sqlite]) await summaryScenario(runtime, db, P);
    const properties = (await memory.ops.database.get({ id: db })).properties;
    const g = (propertyId: string, extra: Partial<GroupBy> = {}): GroupBy => ({
      propertyId,
      direction: "asc",
      ...extra,
    });
    const shapes: ViewConfigInput[] = [
      {},
      { groupBy: g(P.priority.id) },
      { groupBy: g(P.tags.id) },
      { groupBy: g(P.due.id, { dateBucket: "month" }) },
      { groupBy: g(P.status.id), subGroupBy: g(P.priority.id) },
      { filter: { type: "condition", propertyId: P.estimate.id, op: "gt", value: 0 } },
      { sorts: [{ propertyId: P.title.id }], limit: 25, groupBy: g(P.done.id) },
      { filter: { type: "expression", expression: 'Notes.contains("o") || Estimate > 5' } },
    ];
    // SQLite adds fractions with compensation (see views.ts): sums and averages may differ from
    // JavaScript's in the last bits.
    const round = (x: unknown): unknown =>
      typeof x === "number"
        ? Number(x.toPrecision(12))
        : Array.isArray(x)
          ? x.map(round)
          : x && typeof x === "object"
            ? Object.fromEntries(Object.entries(x).map(([k, v]) => [k, round(v)]))
            : x;
    let compared = 0;
    for (const name of SUMMARY_NAMES) {
      const summaries = Object.fromEntries(properties.map((p) => [p.id, name]));
      for (const shape of shapes) {
        const input = {
          databaseId: db,
          view: { type: "table" as const, config: { ...shape, summaries } },
          window: { limit: 0 },
          today: TODAY,
        };
        const [expected, actual] = await Promise.all([
          memory.ops.database.query(input),
          sqlite.ops.database.query(input),
        ]);
        expect({ name, shape, result: round(actual) }).toEqual({
          name,
          shape,
          result: round(expected),
        });
        const { viewType: _, ...live } = await store.queryView({
          ...input,
          me: ME,
          aggregates: true,
        });
        const { hasMore: __, ...plain } = expected;
        expect(round(live)).toEqual(round(plain));
        compared += Object.keys(actual.summaries ?? {}).length;
      }
    }
    // Every stored property and column, for each summary that applies to it.
    expect(compared).toBeGreaterThan(SUMMARY_NAMES.length * shapes.length * 10);
  }, 120_000);
});

describe("row templates (LYD-209)", () => {
  it("are left out of views, counts and groups in SQL and JavaScript, and listed on their own", async () => {
    const { memory, sqlite, db, P, store } = await both();
    for (const runtime of [memory, sqlite]) {
      const { ops } = runtime;
      const all = (await ops.database.query({ databaseId: db, window: { limit: 1000 } })).rows;
      const template = all.find((r) => r.title.startsWith("Ship"))!;
      const outside = await ops.doc.create({ workspaceId: WS, title: "Loose template" });
      await ops.database.update({ id: db, templateIds: [template.id, outside.id] });
      const after = await ops.database.query({
        databaseId: db,
        view: { type: "table", config: { groupBy: { propertyId: P.status.id } } },
        window: { limit: 1000 },
        today: TODAY,
      });
      expect(after.total).toBe(all.length - 1);
      expect(after.rows.map((r) => r.id)).not.toContain(template.id);
      expect(after.groups.reduce((n, g) => n + g.count, 0)).toBe(all.length - 1);
      expect(
        (await ops.database.listTemplates({ databaseId: db })).templates.map((d) => d.title),
      ).toEqual([template.title, "Loose template"]);
      // Still a document, reachable by id, and usable as a template.
      expect((await ops.doc.get({ id: template.id })).document.parentId).toBe(db);
      const made = await ops.database.createRow({
        databaseId: db,
        title: "From template",
        templateId: template.id,
      });
      expect(made.parentId).toBe(db);
    }
    // A view that needs JavaScript (a formula sort) agrees too.
    for (const runtime of [memory, sqlite]) {
      await runtime.ops.database.addProperty({
        databaseId: db,
        id: "01934000-0000-0000-0000-000000f0628b",
        name: "Twice",
        type: "formula",
        config: { expression: "Estimate * 2" },
      });
    }
    for (const config of [
      { sorts: [{ propertyId: "01934000-0000-0000-0000-000000f0628b" }] },
      { filter: { type: "condition", propertyId: P.status.id, op: "isNotEmpty" } },
    ] as ViewConfigInput[]) {
      const input = { databaseId: db, view: { type: "table" as const, config }, today: TODAY };
      expect(await sqlite.ops.database.query(input)).toEqual(
        await memory.ops.database.query(input),
      );
    }
    // The store's live query for the "New" menu and its live view agree.
    const listed = await store.query(queries.databaseTemplates(db));
    expect(listed.map((d) => d.title)).toEqual(
      (await sqlite.ops.database.listTemplates({ databaseId: db })).templates.map((d) => d.title),
    );
    const view = store.liveView({ databaseId: db, window: { limit: 1000 }, today: TODAY });
    try {
      const items = await nextLive(view, (i) => i.length > 0);
      const ids = items.flatMap((i) => (i.kind === "row" ? [i.row.id] : []));
      expect(ids).not.toContain(listed[0]!.id);
    } finally {
      await view.close();
    }
  });
});

describe("live views", () => {
  it("re-run only when their rows, related rows or definition change", async () => {
    const { store, runtime } = await openTestStore();
    const { db, P, projects } = await scenario(runtime);
    const runs = { n: 0 };
    const getAll = store.db.getAll.bind(store.db);
    (store.db as { getAll: typeof getAll }).getAll = ((sql: string, params?: unknown[]) => {
      if (sql.includes("WITH f AS MATERIALIZED")) runs.n++;
      return getAll(sql, params);
    }) as typeof getAll;
    const view = store.liveView({
      databaseId: db,
      view: { config: { sorts: [{ propertyId: P.title.id }] } },
      window: { limit: 10 },
      today: TODAY,
    });
    try {
      await nextLive(view, (items) => items.length > 0);
      // Only proves that nothing more runs, so a short wait is all there is to do.
      const settle = () => new Promise((r) => setTimeout(r, 80));
      await settle();
      const base = runs.n;
      // A note elsewhere in the workspace: no re-run.
      const note = await runtime.ops.doc.create({ workspaceId: WS, title: "Elsewhere" });
      await runtime.ops.doc.updateBody({ id: note.id, markdown: "typing" });
      await runtime.ops.doc.rename({ id: note.id, title: "Elsewhere 2" });
      await settle();
      expect(runs.n).toBe(base);
      // Another collection's schema and views: no re-run.
      const other = await runtime.ops.database.create({ workspaceId: WS, title: "Other" });
      await runtime.ops.database.addProperty({
        databaseId: other.database.id,
        name: "Size",
        type: "number",
      });
      await runtime.ops.database.updateView({ id: other.views[0]!.id, type: "list" });
      await settle();
      expect(runs.n).toBe(base);
      // A property of its own collection: re-run.
      await runtime.ops.database.addProperty({ databaseId: db, name: "Extra", type: "text" });
      expect(
        await waitFor(
          () => runs.n,
          (n) => n > base,
        ),
      ).toBe(base + 1);
      await settle();
      const afterSchema = runs.n;
      // A related row (a project the tasks point at) changes their relation titles: re-run.
      const [project] = await store.query(queries.children(WS, projects.database.id));
      await runtime.ops.doc.rename({ id: project!.id, title: "Renamed project" });
      expect(
        await waitFor(
          () => runs.n,
          (n) => n > afterSchema,
        ),
      ).toBe(afterSchema + 1);
      // A row moved in from elsewhere: re-run, and it shows.
      await runtime.ops.doc.move({ id: note.id, parentId: db });
      const moved = await nextLive(view, (items) =>
        items.some((i) => i.kind === "meta" && i.total === 41),
      );
      expect(moved.length).toBeGreaterThan(0);
    } finally {
      await view.close();
    }
  });

  it("name their groups anew when a page is renamed or a member's name arrives", async () => {
    const { store, runtime } = await openTestStore();
    const { db, P, projects } = await scenario(runtime);
    const labels = (propertyId: string) => {
      const view = store.liveView({
        databaseId: db,
        view: { config: { groupBy: { propertyId, direction: "asc" } } },
        window: { limit: 0 },
        today: TODAY,
      });
      const has = (label: string) => (items: readonly ViewItem[]) =>
        items.some((i) => i.kind === "group" && i.group.label === label);
      return { view, has };
    };
    const pages = labels(P.project.id);
    const people = labels(P.owner.id);
    try {
      await nextLive(pages.view, pages.has("Atlas"));
      await nextLive(people.view, (items) => items.length > 0);
      const [atlas] = (await store.query(queries.children(WS, projects.database.id))).filter(
        (d) => d.title === "Atlas",
      );
      await runtime.ops.doc.rename({ id: atlas!.id, title: "Zephyr" });
      await nextLive(pages.view, pages.has("Zephyr"));
      await store.db.execute(
        "INSERT INTO workspace_members (id, workspace_id, user_id, role, user_name) VALUES ('m1', ?, 'ana', 'member', 'Ana Lund')",
        [WS],
      );
      await nextLive(people.view, people.has("Ana Lund"));
    } finally {
      await pages.view.close();
      await people.view.close();
    }
  });

  it("repaint on changes and keep unchanged rows", async () => {
    const { store, runtime } = await openTestStore();
    const { db, P } = await scenario(runtime);
    const view = store.liveView({
      databaseId: db,
      view: { config: { sorts: [{ propertyId: P.title.id }] } },
      window: { limit: 10 },
      today: TODAY,
    });
    try {
      const first = await nextLive(view, (items) => items.length > 0);
      const meta = first.find((i) => i.kind === "meta");
      expect(meta).toMatchObject({ kind: "meta", total: 40, viewType: "table" });
      const rows = first.filter((i) => i.kind === "row");
      expect(rows).toHaveLength(10);
      const target = rows[4]!;
      if (target.kind !== "row") throw new Error("expected a row");

      await runtime.ops.database.setValues({
        databaseId: db,
        rowIds: [target.row.id],
        set: { [P.estimate.id]: 99 },
      });
      const second = await nextLive(view, (items) =>
        items.some(
          (i) => i.kind === "row" && i.row.id === target.row.id && i.row.properties.Estimate === 99,
        ),
      );
      // Only the changed row is a new object.
      const kept = second.filter((i, n) => i === first[n]).length;
      expect(kept).toBe(first.length - 1);
      expect(view.result?.rows).toHaveLength(10);

      // A related row's title shows in the relation column of the rows that point at it.
      const withProject = second.find(
        (i) => i.kind === "row" && (i.row.computed[P.project.id] as unknown[]).length > 0,
      );
      if (!withProject || withProject.kind !== "row") throw new Error("expected a related row");
      const related = (withProject.row.computed[P.project.id] as { id: string }[])[0]!;
      await runtime.ops.doc.rename({ id: related.id, title: "Renamed project" });
      await nextLive(view, (items) =>
        items.some(
          (i) =>
            i.kind === "row" &&
            i.row.id === withProject.row.id &&
            JSON.stringify(i.row.computed[P.project.id]).includes("Renamed project"),
        ),
      );
    } finally {
      await view.close();
    }
  });

  it("follow a linked page wherever it is, and no page they do not read", async () => {
    const { store, runtime } = await openTestStore();
    const { ops } = runtime;
    const linked = await ops.database.create({ workspaceId: WS, title: "Projects" });
    const projects = linked.database.id;
    const databaseId = (await ops.database.create({ workspaceId: WS, title: "Tasks" })).database.id;
    const project = await ops.database.addProperty({
      databaseId,
      name: "Project",
      type: "relation",
      config: { relation: { databaseId: projects } },
    });
    const add = async (id: string, title: string, values = {}) =>
      (await ops.database.createRow({ databaseId: id, title, values })).id;
    const zeta = await add(projects, "Zeta");
    const mid = await add(projects, "Mid");
    const spare = await add(projects, "Spare");
    await add(databaseId, "one", { [project.id]: [zeta] });
    await add(databaseId, "two", { [project.id]: [mid] });
    await ops.doc.move({ id: zeta, parentId: null });
    const count = await ops.database.addProperty({
      databaseId,
      name: "Projects",
      type: "rollup",
      config: {
        rollup: {
          relationPropertyId: project.id,
          targetPropertyId: linked.properties[0]!.id,
          function: "count",
        },
      },
    });
    const runs = { n: 0 };
    const getAll = store.db.getAll.bind(store.db);
    (store.db as { getAll: typeof getAll }).getAll = ((sql: string, params?: unknown[]) => {
      if (sql.includes("f AS MATERIALIZED")) runs.n++;
      return getAll(sql, params);
    }) as typeof getAll;
    const open = (config: ViewConfigInput, limit: number) =>
      store.liveView({ databaseId, view: { config }, window: { limit }, today: TODAY });
    const cells = open({}, 10);
    // One row each: the other row's page is read only to sort or filter.
    const sorted = open({ sorts: [{ propertyId: project.id }] }, 1);
    const counted = open(
      { filter: { type: "condition", propertyId: count.id, op: "gt", value: 0 } },
      0,
    );
    const shown = (items: readonly ViewItem[]) =>
      items.flatMap((i) =>
        i.kind === "row"
          ? (i.row.computed[project.id] as { title: string }[]).map((r) => r.title)
          : [],
      );
    const total = (items: readonly ViewItem[]) =>
      items.flatMap((i) => (i.kind === "meta" ? [i.total] : []))[0];
    try {
      await nextLive(cells, (items) => shown(items).join() === "Zeta,Mid");
      await nextLive(sorted, (items) => shown(items).join() === "Mid");
      await nextLive(counted, (items) => total(items) === 2);
      const settle = () => new Promise((r) => setTimeout(r, 80));
      await settle();
      const base = runs.n;
      await ops.doc.rename({ id: spare, title: "Spare 2" });
      await settle();
      expect(runs.n).toBe(base);

      await ops.doc.rename({ id: zeta, title: "Alpha" });
      await nextLive(cells, (items) => shown(items).join() === "Alpha,Mid");
      await nextLive(sorted, (items) => shown(items).join() === "Alpha");
      await ops.doc.delete({ id: zeta });
      await nextLive(cells, (items) => shown(items).join() === "Mid");
      await nextLive(counted, (items) => total(items) === 1);
      // Looked for and not found, then there again.
      await ops.doc.restore({ id: zeta });
      await nextLive(cells, (items) => shown(items).join() === "Alpha,Mid");
      await nextLive(counted, (items) => total(items) === 2);
    } finally {
      await Promise.all([cells.close(), sorted.close(), counted.close()]);
    }
  });

  it("move on to the next day's rows at midnight, with nothing written", async () => {
    const { store, runtime } = await openTestStore();
    const { ops } = runtime;
    const { database } = await ops.database.create({ workspaceId: WS, title: "Tasks" });
    const databaseId = database.id;
    const due = await ops.database.addProperty({ databaseId, name: "Due", type: "date" });
    for (const day of ["2026-03-01", "2026-03-02"])
      await ops.database.createRow({ databaseId, title: day, values: { [due.id]: day } });
    const titles = (items: readonly ViewItem[]) =>
      items.flatMap((i) => (i.kind === "row" ? [i.row.title] : []));
    setSystemTime(new Date(2026, 2, 1, 23, 59, 59, 950));
    const view = store.liveView({
      databaseId,
      view: {
        config: {
          filter: {
            type: "condition",
            propertyId: due.id,
            op: "eq",
            value: { relative: "today" },
          },
        },
      },
    });
    try {
      expect(titles(await nextLive(view, (items) => items.length > 0))).toEqual(["2026-03-01"]);
      setSystemTime(new Date(2026, 2, 2));
      const next = await nextLive(view, (items) => !titles(items).includes("2026-03-01"));
      expect(titles(next)).toEqual(["2026-03-02"]);
    } finally {
      setSystemTime();
      await view.close();
    }
  });

  it.each([
    ["none", { op: "isEmpty" }, [], ["Task"]],
    ["some", { op: "isNotEmpty" }, ["Task"], []],
  ] as const)(
    "filtered by the pages of a relation (%s), follow those into the trash",
    async (_, condition, before, after) => {
      const { store, runtime } = await openTestStore();
      const { ops } = runtime;
      const make = async (title: string) =>
        (await ops.database.create({ workspaceId: WS, title })).database.id;
      const [projects, tasks] = [await make("Projects"), await make("Tasks")];
      const { id: project } = await ops.database.addProperty({
        databaseId: tasks,
        name: "Project",
        type: "relation",
        config: { relation: { databaseId: projects } },
      });
      const apollo = await ops.database.createRow({ databaseId: projects, title: "Apollo" });
      const values = { [project]: [apollo.id] };
      await ops.database.createRow({ databaseId: tasks, title: "Task", values });
      const view = store.liveView({
        databaseId: tasks,
        view: { config: { filter: { type: "condition", propertyId: project, ...condition } } },
        today: TODAY,
      });
      const titles = (items: readonly ViewItem[]) =>
        items.flatMap((i) => (i.kind === "row" ? [i.row.title] : []));
      try {
        expect(titles(await nextLive(view, (items) => items.length > 0))).toEqual([...before]);
        await ops.doc.delete({ id: apollo.id });
        const next = await nextLive(view, (items) => titles(items).length === after.length);
        expect(titles(next)).toEqual([...after]);
      } finally {
        await view.close();
      }
    },
  );

  it("re-emit their summaries when a value changes, without reading rows", async () => {
    const { store, runtime } = await openTestStore();
    const { db, P } = await scenario(runtime);
    const view = store.liveView({
      databaseId: db,
      view: { config: { summaries: { [P.estimate.id]: "Sum" }, groupBy: null } },
      window: { limit: 0 },
      today: TODAY,
      aggregates: true,
    });
    const sum = (items: readonly { kind: string }[]) => {
      const meta = items.find((i) => i.kind === "meta") as { summaries?: Record<string, unknown> };
      return meta?.summaries?.[P.estimate.id];
    };
    try {
      const before = sum(await nextLive(view, (items) => sum(items) !== undefined)) as number;
      const row = await runtime.ops.database.createRow({ databaseId: db, title: "Late" });
      await runtime.ops.database.setValues({
        databaseId: db,
        rowIds: [row.id],
        set: { [P.estimate.id]: 250 },
      });
      const after = await nextLive(view, (items) => sum(items) === before + 250);
      expect(after.filter((i) => i.kind === "row")).toHaveLength(0);
    } finally {
      await view.close();
    }
  });

  it("read one row by its id, past the filters and as a template, in SQL and JavaScript", async () => {
    const { store, runtime } = await openTestStore();
    const { ops } = runtime;
    const { database, properties } = await ops.database.create({ workspaceId: WS, title: "Tasks" });
    const db = database.id;
    const n = await ops.database.addProperty({ databaseId: db, name: "N", type: "number" });
    const twice = await ops.database.addProperty({
      databaseId: db,
      name: "Twice",
      type: "formula",
      config: { expression: "N * 2" },
    });
    const add = (value: number) =>
      ops.database.createRow({ databaseId: db, title: "Untitled", values: { [n.id]: value } });
    await add(1);
    const wanted = await add(2);
    await ops.database.update({
      id: db,
      templateIds: [wanted.id],
      filter: { type: "condition", propertyId: properties[0]!.id, op: "eq", value: "Other" },
    });
    for (const sort of [n, twice]) {
      const result = await store.queryView({
        databaseId: db,
        rowId: wanted.id,
        view: { config: { sorts: [{ propertyId: sort.id }] } },
      });
      expect(result.rows.map((r) => [r.id, r.computed[twice.id]])).toEqual([[wanted.id, 4]]);
      expect(result.total).toBe(1);
    }
  });

  it("follow a database's definition until it is turned back into a page", async () => {
    const { store, runtime } = await openTestStore();
    const { database } = await runtime.ops.database.create({ workspaceId: WS, title: "Tasks" });
    const definition = liveDefinition(store, database.id);
    try {
      await nextLive(definition, (d) => d[0]?.views.length === 1);
      await runtime.ops.database.delete({ id: database.id });
      await nextLive(definition, (d) => d.length === 0);
    } finally {
      await definition.close();
    }
  });

  it("serves definitions and the database list as live queries", async () => {
    const { store, runtime } = await openTestStore();
    const { db } = await scenario(runtime);
    const list = await store.query(queries.databases(WS));
    expect(list.map((d) => d.title)).toEqual(["Projects", "Tasks"]);
    const props = await store.query(queries.databaseProperties(db));
    expect(props[0]).toMatchObject({ type: "title", key: "name" });
    expect((await store.query(queries.databaseViews(db))).map((v) => v.name)).toEqual(["Table"]);
    await runtime.ops.doc.delete({ id: db });
    expect((await store.query(queries.databases(WS))).map((d) => d.title)).toEqual(["Projects"]);
  });
});

describe("team and access tables", () => {
  it("are empty locally and read hosted rows", async () => {
    const { store, runtime } = await openTestStore();
    const doc = await runtime.ops.doc.create({ workspaceId: WS, title: "Page" });
    expect(await store.query(queries.teamspaces(WS))).toEqual([]);
    expect(await store.query(queries.myAccess(doc.id))).toEqual([
      {
        documentId: doc.id,
        teamspaceId: null,
        privateOwnerId: null,
        restricted: false,
        scopeId: null,
        level: null,
      },
    ]);
    // What sync would write (local mode allows writing the views directly).
    const at = "2026-03-01T00:00:00.000Z";
    await store.db.execute(
      "INSERT INTO teamspaces (id, workspace_id, name, description, icon, visibility, is_default, created_by, created_at, updated_at) VALUES ('t1', ?, 'Eng', '', NULL, 'closed', 1, 'u1', ?, ?)",
      [WS, at, at],
    );
    await store.db.execute(
      "INSERT INTO teamspace_members (id, workspace_id, teamspace_id, user_id, role, created_at) VALUES ('m1', ?, 't1', 'u1', 'owner', ?)",
      [WS, at],
    );
    await store.db.execute(
      "INSERT INTO workspace_members (id, workspace_id, user_id, role, user_name, user_email, created_at) VALUES ('w1', ?, 'u1', 'owner', 'Ada', 'ada@x', ?)",
      [WS, at],
    );
    await store.db.execute(
      "INSERT INTO access_scope_members (id, scope_id, workspace_id, level) VALUES ('s1', 'scope1', ?, 'edit')",
      [WS],
    );
    await store.db.execute(
      "UPDATE documents SET teamspace_id = 't1', scope_id = 'scope1', restricted = 0 WHERE id = ?",
      [doc.id],
    );
    await store.db.execute(
      "INSERT INTO document_grants (id, workspace_id, document_id, principal_type, principal_id, level, scope_id, created_by, created_at, updated_at) VALUES ('g1', ?, ?, 'user', 'u2', 'view', 'scope1', 'u1', ?, ?)",
      [WS, doc.id, at, at],
    );
    expect(await store.query(queries.teamspaces(WS))).toEqual([
      {
        id: "t1",
        workspaceId: WS,
        name: "Eng",
        description: "",
        icon: null,
        visibility: "closed",
        isDefault: true,
        createdBy: "u1",
        createdAt: at,
        updatedAt: at,
      },
    ]);
    expect((await store.query(queries.teamspaceMembers("t1")))[0]).toMatchObject({
      userId: "u1",
      role: "owner",
    });
    expect(await store.query(queries.teamspaceMemberships(WS, "u1"))).toEqual([
      { id: "m1", workspaceId: WS, teamspaceId: "t1", userId: "u1", role: "owner", createdAt: at },
    ]);
    expect(await store.query(queries.teamspaceMemberships(WS, "u2"))).toEqual([]);
    expect((await store.query(queries.workspaceMembers(WS)))[0]).toMatchObject({
      userName: "Ada",
      role: "owner",
    });
    expect((await store.query(queries.grants(doc.id)))[0]).toMatchObject({
      principalId: "u2",
      level: "view",
    });
    expect((await store.query(queries.myAccess(doc.id)))[0]).toMatchObject({
      teamspaceId: "t1",
      level: "edit",
      restricted: false,
    });
  });

  it("finds the public link that reaches a page", async () => {
    const { store, runtime } = await openTestStore();
    const { ops } = runtime;
    const top = await ops.doc.create({ workspaceId: WS, title: "Top" });
    const mid = await ops.doc.create({ workspaceId: WS, title: "Mid", parentId: top.id });
    const leaf = await ops.doc.create({ workspaceId: WS, title: "Leaf", parentId: mid.id });
    const shut = await ops.doc.create({ workspaceId: WS, title: "Shut", parentId: top.id });
    const under = await ops.doc.create({ workspaceId: WS, title: "Under", parentId: shut.id });
    expect(await store.query(queries.publicPages(WS))).toEqual([]);
    expect(await store.query(queries.publicAccess(leaf.id))).toEqual([]);

    await store.db.execute("UPDATE documents SET restricted = 1 WHERE id = ?", [shut.id]);
    const at = "2026-03-01 00:00:00Z";
    const link = (id: string, doc: string, subpages: boolean, expires: string | null = null) =>
      store.db.execute(
        "INSERT INTO share_links (id, workspace_id, document_id, include_subpages, expires_at, scope_id, created_by, created_at, updated_at) VALUES (?, ?, ?, ?, ?, 'scope1', 'u1', ?, ?)",
        [id, WS, doc, subpages ? 1 : 0, expires, at, at],
      );
    await link("l1", top.id, true);
    await link("l2", top.id, false);
    await link("l3", mid.id, false);
    // Expired: counts for nothing.
    await link("l4", leaf.id, false, "2000-01-01 00:00:00Z");

    expect(await store.query(queries.publicPages(WS))).toEqual(
      [
        { documentId: top.id, includeSubpages: true },
        { documentId: mid.id, includeSubpages: false },
      ].sort((a, b) => a.documentId.localeCompare(b.documentId)),
    );
    expect(await store.query(queries.publicAccess(top.id))).toEqual([
      { documentId: top.id, sourceId: top.id, sourceTitle: "Top", links: 2 },
    ]);
    // The nearest page wins, even when a link further up has more reach.
    expect(await store.query(queries.publicAccess(mid.id))).toEqual([
      { documentId: mid.id, sourceId: mid.id, sourceTitle: "Mid", links: 1 },
    ]);
    // Mid's link leaves out subpages; Top's with subpages reaches Leaf.
    expect(await store.query(queries.publicAccess(leaf.id))).toEqual([
      { documentId: leaf.id, sourceId: top.id, sourceTitle: "Top", links: 1 },
    ]);
    // A restricted page and what is under it are not reached from above.
    expect(await store.query(queries.publicAccess(shut.id))).toEqual([]);
    expect(await store.query(queries.publicAccess(under.id))).toEqual([]);

    // Pages in the trash are not on the web (the subtree goes with Top).
    await ops.doc.delete({ id: top.id });
    expect(await store.query(queries.publicPages(WS))).toEqual([]);
    expect(await store.query(queries.publicAccess(leaf.id))).toEqual([]);
  });
});

describe("Yjs persistence", () => {
  it("appends, compacts, flags dirty documents and clears", async () => {
    const { store } = await openTestStore();
    const y = store.yjs;
    await y.append("d1", new Uint8Array([1, 2, 3]));
    await y.append("d1", new Uint8Array([4]));
    expect((await y.load("d1")).map((u) => [...u])).toEqual([[1, 2, 3], [4]]);
    await y.setDirty("d1", true);
    await y.setDirty("d2", true);
    expect(await y.dirty()).toEqual(["d1", "d2"]);
    await y.replace("d1", new Uint8Array([9, 9]));
    await y.append("d1", new Uint8Array([5]));
    expect((await y.load("d1")).map((u) => [...u])).toEqual([[9, 9], [5]]);
    expect(await y.dirty()).toEqual(["d1", "d2"]);
    expect(await y.stored()).toEqual(["d1", "d2"]);
    await y.setDirty("d1", false);
    await y.clear("d2");
    expect(await y.dirty()).toEqual([]);
    expect(await y.stored()).toEqual(["d1"]);
    expect(await y.load("d2")).toEqual([]);
    const big = new Uint8Array(200_000).map((_, i) => i % 251);
    await y.replace("d3", big);
    expect((await y.load("d3"))[0]).toEqual(big);
  });
});
