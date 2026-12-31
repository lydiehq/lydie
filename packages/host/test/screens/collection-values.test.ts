import { afterEach, beforeEach, expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import type { DatabaseProperty, Document, PropertyConfig, PropertyType } from "@lydie/contract";
import { pageRowViewParams } from "@lydie/contract/collection";
import {
  allProperties,
  headProperties,
  optionChoices,
  pageRow,
  personChoices,
  pickOption,
  relationChoices,
  relationParams,
  toggled,
  typedValue,
  valueParts,
  withDay,
  withEnd,
  withTime,
} from "@lydie/contract/screens";
import type { Runtime } from "@lydie/runtime";
import { queryDefinition } from "@lydie/store";
import type { Store } from "@lydie/store";
import { openNodeStore } from "@lydie/store/node";

import { openLocalWorkspace } from "../../src/index.ts";
import { pressButton, setValue } from "./over.ts";

let dir: string;
let store: Store;
let runtime: Runtime;
let workspaceId: string;
let databaseId: string;

beforeEach(async () => {
  dir = mkdtempSync(join(tmpdir(), "lydie-mobile-"));
  store = await openNodeStore({ path: join(dir, "workspace.sqlite") });
  const workspace = await openLocalWorkspace(store);
  runtime = workspace.runtime as unknown as Runtime;
  workspaceId = workspace.workspaceId;
  databaseId = (await runtime.ops.database.create({ workspaceId, title: "Tasks" })).database.id;
});

afterEach(async () => {
  await store.close();
  rmSync(dir, { recursive: true, force: true });
});

const addProperty = (name: string, type: PropertyType, config = {}) =>
  runtime.ops.database.addProperty({ databaseId, name, type, config });
const addRow = (title: string, values = {}) =>
  runtime.ops.database.createRow({ databaseId, title, values });
const definition = async (id = databaseId) => (await queryDefinition(store, id))[0]!;
const page = async (id: string): Promise<Document> => (await store.getDoc(id))!.document;
const property = (type: PropertyType, config: PropertyConfig = {}) =>
  ({ id: "p", name: "P", key: "P", type, config }) as DatabaseProperty;
const names = new Map([
  ["u1", "Ada"],
  ["u2", "Grace"],
]);

test("the head pins, cuts and hides by the page's layout, the same whatever its values are", async () => {
  const kind = await addProperty("Kind", "select", { options: [{ name: "Bug" }] });
  const rest: DatabaseProperty[] = [];
  for (const name of ["A", "B", "C", "D"]) rest.push(await addProperty(name, "text"));
  const [a, , , d] = rest;
  await runtime.ops.database.update({
    id: databaseId,
    pageLayouts: {
      by: kind.id,
      layouts: [
        {
          id: crypto.randomUUID(),
          name: "Bug",
          match: ["Bug"],
          pinned: [d!.id],
          hidden: [a!.id],
        },
        { id: crypto.randomUUID(), name: "Other", match: [], pinned: [], hidden: [] },
      ],
    },
  });
  const seen = await definition();
  const head = (properties: Document["properties"], limit?: number) => {
    const { shown, more } = headProperties(seen, { properties }, limit);
    return [shown.map((p) => p.name).join(""), more];
  };
  expect(head({ Kind: "Bug" })).toEqual(["DKindBC", 1]);
  expect(head({ Kind: "Bug", B: "long text", D: "x" })).toEqual(["DKindBC", 1]);
  expect(head({})).toEqual(["KindABCD", 0]);
  expect(head({}, 3)).toEqual(["KindAB", 2]);
  // One left over takes no more room than the line that would announce it.
  expect(head({}, 4)).toEqual(["KindABCD", 0]);
  expect(allProperties(seen, { properties: { Kind: "Bug" } }).map((p) => p.name)).toEqual([
    "D",
    "Kind",
    "B",
    "C",
    "A",
  ]);
});

test("typed text becomes the value to write", async () => {
  expect(typedValue("number", "1,250.5")).toBe(1250.5);
  expect(typedValue("number", " ")).toBeNull();
  expect(typedValue("number", "soon")).toBeUndefined();
  expect(typedValue("text", "  indented")).toBe("  indented");
  expect(typedValue("url", "")).toBeNull();
});

test("values are written, cleared and refused as the contract says", async () => {
  const points = await addProperty("Points", "number");
  const status = await addProperty("Status", "status", {
    options: [{ name: "Done", group: "complete" }],
  });
  const row = await addRow("Paint", { [points.id]: 1 });
  await setValue({ runtime }, points, row.id, 5);
  // A name no option has yet makes the option.
  await setValue({ runtime }, status, row.id, "Waiting");
  expect((await page(row.id)).properties).toEqual({ Points: 5, Status: "Waiting" });
  const options = (await definition()).properties.find((p) => p.id === status.id)!.config.options;
  expect(options!.map((o) => [o.name, o.group])).toEqual([
    ["Waiting", "todo"],
    ["Done", "complete"],
  ]);
  await setValue({ runtime }, points, row.id, null);
  expect((await page(row.id)).properties).toEqual({ Status: "Waiting" });
  const refused = await setValue({ runtime }, points, row.id, "many").then(
    () => null,
    (error: Error) => error.message,
  );
  expect(refused).toContain("Points");
  expect((await page(row.id)).properties).toEqual({ Status: "Waiting" });
});

test("options are found by name, by status group, and offered when new", () => {
  const status = property("status", {
    options: [
      { id: "1", name: "Done", color: "green", group: "complete" },
      { id: "2", name: "Doing", color: "blue", group: "inProgress" },
      { id: "3", name: "Todo", color: "red", group: "todo" },
    ],
  });
  const found = (typed: string) => {
    const { choices, create } = optionChoices(status, "Doing", typed);
    return [choices.map((o) => (o.selected ? `[${o.name}]` : o.name)), create];
  };
  expect(found("")).toEqual([["Todo", "[Doing]", "Done"], null]);
  expect(found("do ")).toEqual([["Todo", "[Doing]", "Done"], "do"]);
  expect(found("done")).toEqual([["Done"], null]);
  expect(pickOption(status, "Doing", "Done")).toBe("Done");
  expect(pickOption(status, "Doing", "Doing")).toBeNull();
  const tags = property("multiSelect");
  expect(pickOption(tags, ["a"], "b")).toEqual(["a", "b"]);
  expect(pickOption(tags, ["a"], "a")).toBeNull();
});

test("people are the workspace's, and those a value still names", () => {
  expect(personChoices(names, ["u2", "gone"], "")).toEqual([
    { id: "u1", label: "Ada", selected: false },
    { id: "u2", label: "Grace", selected: true },
    { id: "gone", label: "gone", selected: true },
  ]);
  expect(personChoices(names, null, "gra").map((p) => p.id)).toEqual(["u2"]);
});

test("a page's own row has its relations, rollups and formulas, and who made it", async () => {
  const points = await addProperty("Points", "number");
  const twice = await addProperty("Twice", "formula", { expression: "Points * 2" });
  const by = await addProperty("By", "createdBy");
  const row = await addRow("Untitled", { [points.id]: 4 });
  await addRow("Untitled", { [points.id]: 9 });
  const { rows } = await store.queryView(pageRowViewParams(await definition(), row));
  const shown = pageRow({ ...(await page(row.id)), createdBy: "agent:claude:1:u1" }, rows);
  expect(valueParts(twice, shown, names)).toEqual([{ key: twice.id, text: "8" }]);
  expect(valueParts(by, shown, names)).toEqual([{ key: by.id, text: "Claude" }]);
  expect(valueParts(points, pageRow(await page(row.id), []), names)[0]?.text).toBe("4");
});

test("a relation offers what its filter allows, and both sides hold a link", async () => {
  const projects = await runtime.ops.database.create({ workspaceId, title: "Projects" });
  const projectsId = projects.database.id;
  const active = await runtime.ops.database.addProperty({
    databaseId: projectsId,
    name: "Active",
    type: "checkbox",
  });
  const project = (title: string, on: boolean) =>
    runtime.ops.database.createRow({
      databaseId: projectsId,
      title,
      values: { [active.id]: on },
    });
  const house = await project("House", true);
  await project("Boat", false);
  const garden = await project("Garden", true);
  const relation = await addProperty("Project", "relation", {
    relation: {
      databaseId: projectsId,
      twoWay: true,
      filter: { type: "condition", propertyId: active.id, op: "eq", value: true },
    },
  });
  const reverse = (await definition(projectsId)).properties.find((p) => p.type === "relation")!;
  const row = await addRow("Paint");
  const asking = { me: "local", today: "2027-01-05" };
  const offered = async (typed: string, everything = false) => {
    const target = await definition(projectsId);
    const own = await store.queryView(pageRowViewParams(await definition(), row));
    const found = await store.queryView(
      relationParams(relation, target, asking, typed, everything),
    );
    return relationChoices(relation, pageRow(await page(row.id), own.rows), found.rows, typed).map(
      (choice) => (choice.selected ? `[${choice.label}]` : choice.label),
    );
  };
  expect(await offered("")).toEqual(["House", "Garden"]);
  expect(await offered("", true)).toEqual(["House", "Boat", "Garden"]);
  expect(await offered("gar")).toEqual(["Garden"]);

  await setValue({ runtime }, relation, row.id, toggled(null, garden.id));
  expect(await offered("")).toEqual(["[Garden]", "House"]);
  expect((await page(garden.id)).properties[reverse.key]).toEqual([row.id]);
  await setValue({ runtime }, relation, row.id, toggled([garden.id], house.id, true));
  expect((await page(garden.id)).properties[reverse.key]).toBeUndefined();
  expect((await page(house.id)).properties[reverse.key]).toEqual([row.id]);
});

test("a date keeps its time, and a range never ends before it starts", () => {
  expect(withDay(null, "start", "2027-02-01", false)).toBe("2027-02-01");
  expect(withDay(null, "start", "2027-02-01", true)).toBe("2027-02-01T09:00");
  expect(withDay("2027-01-05T14:30", "start", "2027-02-01", true)).toBe("2027-02-01T14:30");
  expect(withDay("2027-01-05/2027-01-08", "start", "2027-01-10", false)).toBe(
    "2027-01-10/2027-01-10",
  );
  expect(withDay("2027-01-05/2027-01-08", "end", "2027-01-02", false)).toBe(
    "2027-01-02/2027-01-02",
  );
  expect(withEnd("2027-01-05", true, "2027-03-01")).toBe("2027-01-05/2027-01-05");
  expect(withEnd("2027-01-05/2027-01-08", false, "2027-03-01")).toBe("2027-01-05");
  expect(withEnd(null, true, "2027-03-01")).toBe("2027-03-01/2027-03-01");

  expect(withTime("2027-01-05T09:00", "start", "14:30")).toBe("2027-01-05T14:30");
  expect(withTime("2027-01-05T09:00", "start", "2 pm")).toBe("2027-01-05T14:00");
  expect(withTime("2027-01-05T09:00", "start", "25:00")).toBeNull();
  expect(withTime("2027-01-05T09:00", "start", "")).toBeNull();
  expect(withTime("2027-01-05T09:00/2027-01-05T10:00", "end", "8:00")).toBeNull();
});

test("a button runs its actions on the page", async () => {
  const points = await addProperty("Points", "number");
  const button = await addProperty("Start", "button", {
    button: { actions: [{ type: "setValues", values: { [points.id]: 3 } }] },
  });
  const row = await addRow("Paint");
  await pressButton({ runtime }, button.id, row.id);
  expect((await page(row.id)).properties).toEqual({ Points: 3 });
});
