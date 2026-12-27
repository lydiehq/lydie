import { expect, test } from "bun:test";

import { ViewConfig } from "@lydie/contract";
import type { DatabaseDefinition, DatabaseProperty, DatabaseView } from "@lydie/contract";
import { tableColumns as columnsOf } from "@lydie/contract/screens";

import { cellPress, tableColumns as fitted } from "./collection-table";

const property = (id: string, type: DatabaseProperty["type"]) =>
  ({ id, name: id, key: id, type, config: {} }) as DatabaseProperty;
const properties = [
  property("note", "text"),
  property("name", "title"),
  property("done", "checkbox"),
  property("plan", "text"),
];
const definition = { properties } as DatabaseDefinition;
const view = (config: object) =>
  ({ type: "table", config: ViewConfig.parse(config) }) as DatabaseView;

const tableColumns = (view: DatabaseView, screen: number, scale: number) =>
  fitted(columnsOf(definition, view, true), screen, scale);

test("the title leaves room for a column at any width it was given on the desktop", () => {
  const columns = [
    { propertyId: "name", width: 600 },
    { propertyId: "plan", width: 900 },
    { propertyId: "note", visible: false },
  ];
  const table = tableColumns(view({ columns }), 400, 1);
  expect(table.titleWidth).toBe(208);
  expect(table.columns.map((c) => [c.id, c.width])).toEqual([
    ["plan", 280],
    ["done", 88],
  ]);
  expect(table.offsets).toEqual([0, 280, 368]);
});

test("a table of titles alone fills the screen", () => {
  const columns = ["note", "done", "plan"].map((propertyId) => ({ propertyId, visible: false }));
  expect(tableColumns(view({ columns }), 400, 1)).toEqual({
    titleWidth: 400,
    columns: [],
    offsets: [0],
  });
});

test("a tap never writes for someone who may only read", () => {
  expect(properties.map((p) => cellPress(p, true))).toEqual(["open", "open", "open", "open"]);
  expect(cellPress(property("done", "checkbox"), false)).toBe("toggle");
  expect(cellPress(property("total", "formula"), false)).toBe("open");
});
