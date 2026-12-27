import { afterEach, beforeEach, expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import type { ChartSettings, DatabaseProperty, ViewConfigInput } from "@lydie/contract";
import { chartQuery, heatmap } from "@lydie/contract/collection";
import type { Runtime } from "@lydie/runtime";
import { queryDefinition } from "@lydie/store";
import type { Store } from "@lydie/store";
import { openNodeStore } from "@lydie/store/node";

import { listParams } from "./collection";
import { createChartReader, ringTicks, thinned } from "./collection-chart";
import type { Chart, ChartReader } from "./collection-chart";
import { createLiveCache } from "./live-cache";
import type { LiveCache } from "./live-cache";
import { openLocalWorkspace } from "./local-workspace";

let dir: string;
let store: Store;
let runtime: Runtime;
let live: LiveCache;
let databaseId: string;
let status: DatabaseProperty;
let day: DatabaseProperty;
let points: DatabaseProperty;
let twice: DatabaseProperty;

const asking = { me: "local", today: "2027-03-10" };

beforeEach(async () => {
  dir = mkdtempSync(join(tmpdir(), "lydie-mobile-"));
  store = await openNodeStore({ path: join(dir, "workspace.sqlite") });
  const workspace = await openLocalWorkspace(store);
  runtime = workspace.runtime as unknown as Runtime;
  live = createLiveCache(store);
  const { ops } = runtime;
  const made = await ops.database.create({ workspaceId: workspace.workspaceId, title: "Tasks" });
  databaseId = made.database.id;
  status = await ops.database.addProperty({
    databaseId,
    name: "Status",
    type: "select",
    config: {
      options: [
        { name: "Todo", color: "red" },
        { name: "Done", color: "green" },
      ],
    },
  });
  day = await ops.database.addProperty({ databaseId, name: "Day", type: "date" });
  points = await ops.database.addProperty({ databaseId, name: "Points", type: "number" });
  twice = await ops.database.addProperty({
    databaseId,
    name: "Twice",
    type: "formula",
    config: { expression: "Points * 2" },
  });
  await ops.database.writeRows({
    databaseId,
    rows: [
      { title: "A", values: { Status: "Todo", Day: "2027-01-05", Points: 1 } },
      { title: "B", values: { Status: "Todo", Day: "2027-01-20", Points: 4 } },
      { title: "C", values: { Status: "Done", Day: "2027-03-09", Points: 10 } },
      { title: "D", values: { Status: "Done", Day: "2027-03-10" } },
    ],
  });
});

afterEach(async () => {
  live.close();
  await store.close();
  rmSync(dir, { recursive: true, force: true });
});

async function until(check: () => boolean): Promise<void> {
  const deadline = Date.now() + 30_000;
  while (!check()) {
    if (Date.now() > deadline) throw new Error("Timed out");
    await new Promise((resolve) => setTimeout(resolve, 5));
  }
}

async function ask(
  reader: ChartReader,
  settings: ChartSettings,
  config: Partial<ViewConfigInput> = {},
  search = "",
) {
  const made = await runtime.ops.database.createView({
    databaseId,
    name: "Chart",
    type: "chart",
    config: { ...config, layout: { chart: settings } } as ViewConfigInput,
  });
  const definition = (await queryDefinition(store, databaseId))[0]!;
  // As it is read back: with every setting of a view filled in.
  const view = definition.views.find((v) => v.id === made.id)!;
  const params = listParams(definition, view, asking, search);
  reader.ask({
    query: chartQuery(definition, view, params, asking.today),
    settings: view.config.layout.chart,
    today: asking.today,
  });
}

async function draw(settings: ChartSettings, config: Partial<ViewConfigInput> = {}) {
  const reader = createChartReader(live);
  const off = reader.subscribe(() => {});
  await ask(reader, settings, config);
  await until(() => reader.getSnapshot().chart !== null);
  const { chart } = reader.getSnapshot();
  off();
  return chart!;
}

const said = (chart: Chart | null) =>
  chart && "marks" in chart ? chart.marks.map((m) => `${m.label} ${m.text} ${m.color}`) : chart;

test("counts, sums and averages by option, in the options' colours", async () => {
  const groupBy = { propertyId: status.id };
  expect(said(await draw({ measure: "count" }, { groupBy }))).toEqual([
    "Todo 2 red",
    "Done 2 green",
  ]);
  const measurePropertyId = points.id;
  expect(said(await draw({ measure: "sum", measurePropertyId }, { groupBy }))).toEqual([
    "Todo 5 red",
    "Done 10 green",
  ]);
  expect(said(await draw({ measure: "average", measurePropertyId }, { groupBy }))).toEqual([
    "Todo 2.5 red",
    "Done 10 green",
  ]);
  // A formula has no summary in the database: it is added up from the pages.
  const formula = { measure: "sum", measurePropertyId: twice.id } as const;
  expect(said(await draw(formula, { groupBy }))).toEqual(["Todo 10 red", "Done 20 green"]);
});

test("a running total by month goes through the empty ones", async () => {
  const groupBy = { propertyId: day.id, dateBucket: "month" } as const;
  const line = await draw({ kind: "line", cumulative: true }, { groupBy });
  expect(said(line)).toEqual(["Jan 2 blue", "Feb 2 blue", "Mar 4 blue"]);
  const columns = await draw({ kind: "bar" }, { groupBy });
  expect(columns.kind).toBe("columns");
  expect(said(columns)).toEqual(["Jan 2 blue", "Mar 2 blue"]);
});

test("one number, with how far it is to its goal", async () => {
  const settings = { kind: "number", measurePropertyId: points.id, goal: 20 } as const;
  expect(await draw({ ...settings, measure: "sum" })).toEqual({
    kind: "number",
    text: "15",
    caption: "Total points",
    goal: { text: "20", share: 0.75 },
  });
  expect(await draw({ kind: "number", measure: "sum", measurePropertyId: twice.id })).toEqual({
    kind: "number",
    text: "30",
    caption: "Total twice",
    goal: null,
  });
});

test("a heatmap has the days of its weeks", async () => {
  const chart = await draw({
    kind: "heatmap",
    measure: "sum",
    measurePropertyId: points.id,
    datePropertyId: day.id,
    weeks: 8,
  });
  if (chart.kind !== "heatmap") throw new Error(chart.kind);
  // March 10 2027 is a Wednesday; eight weeks before its Sunday start on January 18.
  const map = heatmap(chart.values, chart.today, chart.weeks);
  expect(map.weeks[0]!.map((cell) => cell.value)).toEqual([0, 0, 4, 0, 0, 0, 0]);
  expect(map.weeks[7]!.map((cell) => cell.value)).toEqual([0, 10, 0, 0, 0, 0, 0]);
  expect(map.total).toBe(14);
  expect(map.currentStreak).toBe(1);
});

test("a chart follows its pages and a search, and is never blank between", async () => {
  const groupBy = { propertyId: status.id };
  const settings = { measure: "sum", measurePropertyId: twice.id } as const;
  const reader = createChartReader(live);
  const seen: (Chart | null)[] = [];
  const off = reader.subscribe(() => seen.push(reader.getSnapshot().chart));
  const now = () => JSON.stringify(said(reader.getSnapshot().chart));
  await ask(reader, settings, { groupBy });
  await until(() => now() === '["Todo 10 red","Done 20 green"]');

  await runtime.ops.database.createRow({
    databaseId,
    title: "E",
    values: { [status.id]: "Todo", [points.id]: 5 },
  });
  await until(() => now() === '["Todo 20 red","Done 20 green"]');

  await ask(reader, settings, { groupBy }, "C");
  await until(() => now().includes("Done 20") && !now().includes("Todo 20"));
  expect(seen).not.toContain(null);
  off();
});

test("a long line keeps its peak", () => {
  const values = Array.from({ length: 1000 }, (_, i) => ({ value: i === 501 ? 90 : i % 3 }));
  const kept = thinned(values, 100);
  expect(kept.length).toBeLessThanOrEqual(100);
  expect(kept).toContainEqual({ value: 90 });
  expect(kept.at(-1)).toBe(values.at(-1)!);
});

test("a ring is shared out by value", () => {
  expect(ringTicks([2, 0, 1, 1], 8)).toEqual([0, 0, 0, 0, 2, 2, 3, 3]);
  expect(ringTicks([0, 0], 3)).toEqual([null, null, null]);
});
