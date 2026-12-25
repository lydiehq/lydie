import { afterEach, beforeEach, expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import type { DatabaseDefinition, DatabaseProperty, ViewConfigInput } from "@lydie/contract";
import type { Runtime } from "@lydie/runtime";
import { queryDefinition } from "@lydie/store";
import type { Store } from "@lydie/store";
import { openNodeStore } from "@lydie/store/node";

import { createRow, placingDate } from "./collection";
import {
  calendarParams,
  pagesBetween,
  rowsByDay,
  saysMore,
  selectedDay,
  shownDays,
} from "./collection-calendar";
import { openLocalWorkspace } from "./local-workspace";

let dir: string;
let store: Store;
let runtime: Runtime;
let databaseId: string;
let due: DatabaseProperty;

const asking = { me: "local", today: "2027-01-13" };

beforeEach(async () => {
  dir = mkdtempSync(join(tmpdir(), "lydie-mobile-"));
  store = await openNodeStore({ path: join(dir, "workspace.sqlite") });
  const workspace = await openLocalWorkspace(store);
  runtime = workspace.runtime as unknown as Runtime;
  const { ops } = runtime;
  const made = await ops.database.create({ workspaceId: workspace.workspaceId, title: "Plans" });
  databaseId = made.database.id;
  due = await ops.database.addProperty({
    databaseId,
    name: "Due",
    type: "date",
    config: { range: true },
  });
});

afterEach(async () => {
  await store.close();
  rmSync(dir, { recursive: true, force: true });
});

const add = (title: string, date: string | null) =>
  runtime.ops.database.createRow({ databaseId, title, values: date ? { [due.id]: date } : {} });

const addCalendar = (config: Partial<ViewConfigInput> = {}) =>
  runtime.ops.database.createView({
    databaseId,
    name: "Calendar",
    type: "calendar",
    config: config as ViewConfigInput,
  });

const definition = async (): Promise<DatabaseDefinition> =>
  (await queryDefinition(store, databaseId))[0]!;

test("a month has its pages, with a range over its edge on every day of it, and no others", async () => {
  await add("Late", "2027-01-20T18:00");
  await add("Early", "2027-01-20T09:00");
  await add("Trip", "2027-02-26/2027-03-02");
  // The six weeks drawn for January end on February 7.
  await add("Sunday after", "2027-02-07");
  await add("Past the grid", "2027-02-08");
  await add("Some day", null);
  // Grouped as a list once was: a calendar has no groups, and names no date of its own here.
  const view = await addCalendar({ groupBy: { propertyId: due.id } });
  const def = await definition();
  const property = placingDate(def, view)!;
  const month = async (anchor: string) => {
    const { rows } = await store.queryView(calendarParams(def, view, property, asking, anchor));
    const found = [...rowsByDay(property, rows, shownDays(view, anchor))];
    return {
      read: rows.length,
      days: Object.fromEntries(found.map(([day, on]) => [day, on.map((row) => row.title)])),
    };
  };
  expect(await month("2027-01-01")).toEqual({
    read: 3,
    days: { "2027-01-20": ["Early", "Late"], "2027-02-07": ["Sunday after"] },
  });
  expect((await month("2027-03-01")).days).toEqual({
    "2027-03-01": ["Trip"],
    "2027-03-02": ["Trip"],
  });
  expect(Object.keys((await month("2027-02-01")).days)).toEqual([
    "2027-02-07",
    "2027-02-08",
    "2027-02-26",
    "2027-02-27",
    "2027-02-28",
    "2027-03-01",
    "2027-03-02",
  ]);
});

test("a page made on a day has that date, whatever the view's filter implies", async () => {
  const view = await addCalendar({
    filter: { type: "condition", propertyId: due.id, op: "eq", value: "2027-01-01" },
  });
  const { id, created } = createRow({ store, runtime, hosted: null }, await definition(), {
    viewId: view.id,
    values: { [due.id]: "2027-01-20" },
  });
  await created;
  expect((await store.getDoc(id))?.document.properties.Due).toBe("2027-01-20");
});

test("the day listed is one on screen", async () => {
  const month = await addCalendar();
  const weekdays = await addCalendar({ layout: { showWeekends: false } });
  const week = await addCalendar({ layout: { calendarMode: "week" } });
  const january = "2027-01-01";
  expect(selectedDay(month, january, "2027-01-20", asking.today)).toBe("2027-01-20");
  expect(selectedDay(month, january, null, asking.today)).toBe("2027-01-13");
  expect(selectedDay(month, "2027-02-01", "2027-01-20", asking.today)).toBe("2027-02-01");
  // May 1 2027 is a Saturday, January 16 too.
  expect(selectedDay(weekdays, "2027-05-01", null, asking.today)).toBe("2027-05-03");
  expect(selectedDay(weekdays, january, null, "2027-01-16")).toBe("2027-01-15");
  // A week over the turn of the month keeps the days of both.
  expect(selectedDay(week, "2027-02-01", null, "2027-02-02")).toBe("2027-02-02");
  expect(selectedDay(week, "2026-12-30", "2027-01-02", asking.today)).toBe("2027-01-02");
});

test("how far a day is to page", () => {
  expect(pagesBetween("month", "2026-11-30", "2027-01-01")).toBe(2);
  expect(pagesBetween("month", "2027-01-31", "2026-12-01")).toBe(-1);
  // Sunday, then the Monday after it.
  expect(pagesBetween("week", "2027-01-10", "2027-01-11")).toBe(1);
  expect(pagesBetween("week", "2027-01-11", "2027-01-17")).toBe(0);
});

test("a row repeats its date only for a time or a range", async () => {
  await add("Day", "2027-01-20");
  await add("Time", "2027-01-20T09:00");
  await add("Range", "2027-01-20/2027-01-22");
  const { rows } = await store.queryView({ databaseId });
  expect(rows.map((row) => [row.title, saysMore(due, row)])).toEqual([
    ["Day", false],
    ["Time", true],
    ["Range", true],
  ]);
});
