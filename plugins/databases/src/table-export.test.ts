import { describe, expect, test } from "bun:test";

import type {
  DatabaseDefinition,
  DatabaseProperty,
  DatabaseView,
  ViewConfig,
  ViewRow,
} from "@lydie/plugin-api/databases";
import { parseTableText } from "@lydie/plugin-api/grid";

import { csvFile, csvFileName, readViewRows, toCsv, viewMatrix } from "./table-export.ts";
import { tableFromText } from "./table-import.ts";

const T = "2026-11-13T00:00:00.000Z";
const prop = (
  name: string,
  type: DatabaseProperty["type"],
  config: DatabaseProperty["config"] = {},
): DatabaseProperty => ({
  id: name,
  workspaceId: "ws",
  databaseId: "db",
  name,
  type,
  key: name,
  config,
  sortKey: name,
  createdAt: T,
  updatedAt: T,
  deletedAt: null,
});
const row = (title: string, properties: Record<string, unknown> = {}): ViewRow => ({
  id: crypto.randomUUID(),
  title,
  sortKey: "a",
  properties,
  createdAt: T,
  updatedAt: T,
  createdBy: null,
  updatedBy: null,
  group: null,
  subGroup: null,
  computed: {},
});

const properties = [
  prop("Task", "title"),
  prop("Due", "date"),
  prop("Cost", "number", { numberFormat: "currency", currency: "EUR" }),
  prop("Done", "checkbox"),
  prop("Status", "select", {
    options: [
      { id: "o1", name: "Todo", color: "blue" },
      { id: "o2", name: "Done", color: "green" },
    ],
  }),
  prop("Notes", "text"),
  prop("Secret", "text"),
];
const view: DatabaseView = {
  id: "v1",
  workspaceId: "ws",
  databaseId: "db",
  name: "All",
  type: "table",
  sortKey: "a",
  config: {
    filter: null,
    sorts: [],
    groupBy: null,
    subGroupBy: null,
    columns: [{ propertyId: "Secret", visible: false }],
    summaries: {},
    layout: {},
  },
  createdAt: T,
  updatedAt: T,
  deletedAt: null,
} as unknown as DatabaseView;
const definition = {
  database: { id: "db" },
  properties,
  views: [view],
} as unknown as DatabaseDefinition;

const rows = [
  row("Write, then ship", {
    Due: "2026-11-13",
    Cost: 1200.5,
    Done: true,
    Status: "Todo",
    Notes: 'She said "fine"\nand left',
    Secret: "x",
  }),
  row("Plan", { Due: "2026-12-02", Cost: 30, Done: false, Status: "Done", Notes: "" }),
  row("Review", { Due: "2026-12-03", Cost: 4, Done: false, Status: "Todo" }),
  row("Ship", { Due: "2026-12-04", Cost: 8, Done: true, Status: "Done" }),
];

describe("CSV", () => {
  test("RFC 4180 quoting and CRLF", () => {
    expect(
      toCsv([
        ["a", "b,c"],
        ['say "hi"', "two\nlines"],
        [" padded", ""],
      ]),
    ).toBe('a,"b,c"\r\n"say ""hi""","two\nlines"\r\n" padded",\r\n');
  });

  test("the visible columns in order, values as the table copies them, a BOM first", () => {
    const matrix = viewMatrix(definition, view, rows);
    expect(matrix[0]).toEqual(["Task", "Due", "Cost", "Done", "Status", "Notes"]);
    expect(matrix[1]).toEqual([
      "Write, then ship",
      "Nov 13, 2026",
      "€1,200.50",
      "Yes",
      "Todo",
      'She said "fine"\nand left',
    ]);
    expect(csvFile(matrix).startsWith("﻿Task,Due,")).toBe(true);
  });

  test("file names keep what a file name can have", () => {
    expect(csvFileName("Q3: plans/ideas", "All")).toBe("Q3- plans-ideas - All.csv");
    expect(csvFileName("", " ")).toBe("Untitled - View.csv");
  });

  test("importing an export gives the same table back", () => {
    const text = csvFile(viewMatrix(definition, view, rows));
    expect(parseTableText(text)).toEqual(viewMatrix(definition, view, rows));
    const table = tableFromText(text);
    expect(table.titleName).toBe("Task");
    expect(table.properties.map((p) => [p.name, p.type, p.config])).toEqual([
      ["Due", "date", {}],
      ["Cost", "number", { numberFormat: "currency", currency: "EUR" }],
      ["Done", "checkbox", {}],
      ["Status", "select", expect.anything()],
      ["Notes", "text", {}],
    ]);
    expect(table.rows.map((r): unknown[] => [r.title, ...r.values])).toEqual(
      rows.map((r) => [
        r.title,
        r.properties.Due,
        r.properties.Cost,
        r.properties.Done,
        r.properties.Status,
        r.properties.Notes || null,
      ]),
    );
  });
});

describe("reading a view", () => {
  test("every page in pages of 1,000", async () => {
    const all = Array.from({ length: 2500 }, (_, i) => row(`Page ${i}`));
    const calls: unknown[] = [];
    const backend = {
      query: async (_name: string, params: { window: { offset: number; limit: number } }) => {
        calls.push(params);
        const { offset, limit } = params.window;
        return all.slice(offset, offset + limit).map((r) => ({ kind: "row", key: r.id, row: r }));
      },
    };
    const read = await readViewRows(backend as never, definition, view, { sorts: [] });
    expect(read).toHaveLength(2500);
    expect(calls).toHaveLength(3);
    expect(calls[0]).toMatchObject({
      viewId: "v1",
      view: { config: { sorts: [] } },
      window: { offset: 0, limit: 1000 },
    });
  });

  // Two groups shown, "Done" first, a page in both; "Later" is only in a hidden group.
  test.each([
    ["board", ["Ship", "Plan"]],
    ["calendar", ["Plan", "Ship", "Later"]],
  ] as const)("a %s's pages as it shows them, each once", async (type, expected) => {
    const [plan, ship, later] = [row("Plan"), row("Ship"), row("Later")];
    const groupBy = { propertyId: "Status", direction: "asc" as const, order: ["Done", "Todo"] };
    const grouped = { ...view, type, config: { ...view.config, groupBy } };
    const backend = {
      query: async (_name: string, params: { view: { config: Partial<ViewConfig> } }) => {
        const config = { ...grouped.config, ...params.view.config };
        const shown = config.groupBy ? [ship, plan, ship] : [plan, ship, later];
        return shown.map((r) => ({ kind: "row", key: r.id, row: r }));
      },
    };
    const read = await readViewRows(backend as never, definition, grouped, {});
    expect(read.map((r) => r.title)).toEqual([...expected]);
  });
});
