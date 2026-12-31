// Views read window by window (arranged.ts): the same answers as read whole, and the work of a page.
import { afterEach, describe, expect, spyOn, test } from "bun:test";

import type { PropertyConfigInput, PropertyType, ViewConfigInput } from "@lydie/contract";
import { createRuntime } from "@lydie/runtime";
import { createMemoryPorts } from "@lydie/runtime/memory";

import type { Store } from "./store.ts";
import { closeTestStores, openTestStore } from "./test-utils.ts";

const WS = "ws1";
const TODAY = "2027-01-05";
const id = (n: number) => `01934000-0000-7000-8000-${String(n).padStart(12, "0")}`;
const [TASKS, PROJECTS] = [id(1), id(2)];
const P = { points: id(11), stage: id(12), project: id(13), double: id(14) };
const projectOf = (n: number) => id(100 + n);
const taskOf = (n: number) => id(1000 + n);

afterEach(closeTestStores);

// Two of them given the same work make the same rows.
function runtimeOf(ports: Pick<Store["ports"], "db" | "search">) {
  let [now, minted] = [Date.parse("2027-01-05T09:00:00Z"), 5000];
  return createRuntime({
    ...ports,
    actor: { type: "user", id: "u1" },
    clock: { now: () => new Date((now += 1000)) },
    ids: { uuid: () => id(++minted) },
  });
}
type Runtime = ReturnType<typeof runtimeOf>;

async function seed({ ops }: Runtime, rows: number) {
  for (const [database, title] of [
    [PROJECTS, "Projects"],
    [TASKS, "Tasks"],
  ] as const) {
    const { id: page } = await ops.doc.create({ workspaceId: WS, id: database, title });
    await ops.database.create({ workspaceId: WS, documentId: page });
  }
  const add = (of: string, name: string, type: PropertyType, config: PropertyConfigInput = {}) =>
    ops.database.addProperty({ databaseId: TASKS, id: of, name, type, config });
  await add(P.points, "Points", "number");
  await add(P.stage, "Stage", "select");
  await add(P.project, "Project", "relation", { relation: { databaseId: PROJECTS } });
  await add(P.double, "Double", "formula", { expression: "Points * 2" });
  for (let n = 0; n < 5; n++)
    await ops.database.createRow({
      databaseId: PROJECTS,
      id: projectOf(n),
      title: `Project ${n}`,
    });
  for (let n = 0; n < rows; n++)
    await ops.database.createRow({
      databaseId: TASKS,
      id: taskOf(n),
      title: `Task ${n}`,
      values: {
        [P.points]: (n * 7) % 13,
        ...(n % 4 ? { [P.stage]: `Stage ${n % 3}` } : {}),
        [P.project]: n % 5 ? [projectOf(n % 5), projectOf((n * 3) % 5)] : [],
      },
    });
}

const by = (propertyId: string) => ({ propertyId });
const SHAPES: Record<string, ViewConfigInput> = {
  plain: {},
  sorted: { sorts: [{ ...by(P.points), direction: "desc" }] },
  grouped: { groupBy: by(P.stage), sorts: [by(P.points)], summaries: { [P.points]: "Sum" } },
  "in two groups at once": { groupBy: by(P.project), summaries: { [P.project]: "Unique" } },
  "sub-grouped": { groupBy: by(P.stage), subGroupBy: by(P.project) },
  limited: { sorts: [by(P.points)], limit: 11 },
  filtered: { filter: { type: "condition", propertyId: P.project, op: "isEmpty" } },
  "sorted by a formula": { sorts: [by(P.double)], groupBy: by(P.stage) },
};
const WINDOWS = [
  { limit: 0 },
  { limit: 4 },
  { offset: 4, limit: 4 },
  { offset: 1000, limit: 4 },
  { group: "Stage 1", limit: 3 },
  { group: null, offset: 1, limit: 3 },
  { group: "Stage 2", subGroup: projectOf(1), limit: 5 },
];

const viewStatements = (ran: readonly string[]) => ran.filter((sql) => /^\s*WITH /.test(sql));
function statementsOf(store: Store) {
  const ran: string[] = [];
  const getAll = store.db.getAll.bind(store.db);
  spyOn(store.db, "getAll").mockImplementation(((sql: string, params?: unknown[]) => {
    ran.push(sql);
    return getAll(sql, params);
  }) as typeof store.db.getAll);
  return ran;
}

describe("a view read window by window", () => {
  test.each(Object.entries(SHAPES))(
    "%s: each window is the whole view's, also after every kind of change",
    async (_, config) => {
      const { store } = await openTestStore();
      const sqlite = runtimeOf(store.ports);
      const memory = runtimeOf(createMemoryPorts());
      for (const runtime of [sqlite, memory]) await seed(runtime, 24);
      const agree = async (what: string) => {
        // Three times: read as it is, arranged, and from the arranged.
        for (const time of [1, 2, 3])
          for (const window of WINDOWS) {
            const input = { databaseId: TASKS, today: TODAY, view: { config }, window };
            const { hasMore, ...expected } = await memory.ops.database.query(input);
            const { viewType, ...seen } = await store.queryView({ ...input, aggregates: true });
            expect(viewType).toBe("table");
            const answers = [await sqlite.ops.database.query(input), seen];
            expect({ what, time, window, answers }).toEqual({
              what,
              time,
              window,
              answers: [{ ...expected, hasMore }, expected] as never,
            });
          }
      };
      await agree("at first");
      const changes: Record<string, (runtime: Runtime) => Promise<unknown>> = {
        "a value": ({ ops }) =>
          ops.database.setValues({
            databaseId: TASKS,
            rowIds: [taskOf(3)],
            set: { [P.points]: 99, [P.stage]: "Stage 1" },
          }),
        "a page in the trash": ({ ops }) => ops.doc.delete({ id: taskOf(5) }),
        "a page moved out": ({ ops }) => ops.doc.move({ id: taskOf(6), parentId: null }),
        "a related page renamed": ({ ops }) =>
          ops.doc.rename({ id: projectOf(1), title: "A first" }),
        "related pages in the trash": async ({ ops }) => {
          for (const n of [1, 2, 4]) await ops.doc.delete({ id: projectOf(n) });
        },
        "a related page back": ({ ops }) => ops.doc.restore({ id: projectOf(1) }),
        "a property gone": ({ ops }) => ops.database.deleteProperty({ id: P.stage }),
      };
      for (const [what, change] of Object.entries(changes)) {
        for (const runtime of [sqlite, memory]) await change(runtime);
        await agree(what);
      }
    },
    60_000,
  );

  test("what a write saw and took back is not kept", async () => {
    const { store } = await openTestStore();
    const runtime = runtimeOf(store.ports);
    await seed(runtime, 3);
    const query = async ({ database }: Pick<Runtime["ops"], "database">) => {
      const input = { databaseId: TASKS, today: TODAY, window: { offset: 3, limit: 1 } };
      return (await database.query(input)).rows.map(({ title }) => title);
    };
    await runtime
      .transaction("Fails", async (ops) => {
        await ops.database.createRow({ databaseId: TASKS, title: "Never" });
        for (let n = 0; n < 3; n++) expect(await query(ops)).toEqual(["Never"]);
        throw new Error("no");
      })
      .catch(() => undefined);
    // The next write brings the counter to where that one had it.
    await runtime.ops.database.createRow({ databaseId: TASKS, title: "Fourth" });
    for (let n = 0; n < 3; n++) expect(await query(runtime.ops)).toEqual(["Fourth"]);
  });

  test.each(["sorted", "sorted by a formula"])(
    "%s: the pages after the second are read by themselves",
    async (shape) => {
      const { store } = await openTestStore();
      await seed(runtimeOf(store.ports), 60);
      const ran = statementsOf(store);
      const all = /FROM doc_props\s+WHERE parent_id = \?/;
      const wholeReads: number[] = [];
      for (let offset = 0; offset < 60; offset += 10) {
        ran.length = 0;
        const { rows, total } = await store.queryView({
          databaseId: TASKS,
          today: TODAY,
          view: { config: SHAPES[shape]! },
          window: { offset, limit: 10 },
        });
        expect([rows.length, total]).toEqual([10, 60]);
        wholeReads.push(viewStatements(ran).length + ran.filter((sql) => all.test(sql)).length);
      }
      expect(wholeReads).toEqual([1, 1, 0, 0, 0, 0]);
    },
  );
});
