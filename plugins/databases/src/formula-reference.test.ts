import { describe, expect, it } from "bun:test";

import { FORMULA_FUNCTIONS, tryParseExpression } from "@lydie/plugin-api/databases";
import type { DatabaseProperty } from "@lydie/plugin-api/databases";

import {
  insertItem,
  propertyRef,
  referenceItems,
  relationExample,
  searchReference,
} from "./formula-reference.ts";

const prop = (
  id: string,
  name: string,
  type: DatabaseProperty["type"],
  config: DatabaseProperty["config"] = {},
) => ({ id, name, key: name, type, config }) as DatabaseProperty;

const properties = [
  prop("1", "Name", "title"),
  prop("2", "Estimate", "number"),
  prop("3", "Due date", "date"),
  prop("4", "Tasks", "relation", {
    relation: { databaseId: "tasks", twoWay: false, reversePropertyId: null, limit: "many" },
  }),
  prop("5", "Total", "formula", { expression: "" }),
  prop("6", "Hours", "rollup"),
];

describe("formula reference", () => {
  it("reads each property the way the evaluator does", () => {
    expect(properties.map(propertyRef)).toEqual([
      "file.name",
      "note.Estimate",
      'note["Due date"]',
      "note.Tasks",
      "formula.Total",
      "formula.Hours",
    ]);
  });

  it("lists the properties but the formula itself, then every function", () => {
    const items = referenceItems(properties, "5");
    expect(items.filter((i) => i.kind === "property").map((i) => i.label)).toEqual([
      "Name",
      "Estimate",
      "Due date",
      "Tasks",
      "Hours",
    ]);
    expect(items.length).toBe(5 + FORMULA_FUNCTIONS.length);
    expect(items.find((i) => i.label === "Tasks")?.relationTo).toBe("tasks");
    // Every insert and example parses.
    for (const i of items) {
      expect(tryParseExpression(i.example)).not.toBeNull();
      expect(
        tryParseExpression(`x${i.insert.startsWith(".") ? i.insert : ` + ${i.insert}`}`),
      ).not.toBeNull();
    }
  });

  it("finds by name, group and description, exact names first", () => {
    const items = referenceItems(properties);
    const found = searchReference(items, "sum");
    expect(found[0]!.group).toBe("List");
    expect(found[0]!.items[0]!.label).toBe("sum");
    expect(searchReference(items, "linked pages").map((g) => g.group)).toContain("Properties");
    expect(searchReference(items, "zzz")).toEqual([]);
    const all = searchReference(items, "");
    expect(all.map((g) => g.group)).toEqual([
      "Properties",
      "Global",
      "List",
      "Link",
      "File",
      "Text",
      "Number",
      "Date",
      "Any",
      "Object",
    ]);
  });

  it("inserts at the cursor, inside the parentheses of a call", () => {
    const items = referenceItems(properties);
    const filter = items.find((i) => i.id === "List:filter")!;
    const today = items.find((i) => i.id === "Global:today")!;
    const length = items.find((i) => i.id === "List:length")!;
    const tasks = items.find((i) => i.label === "Tasks")!;
    expect(insertItem("", 0, 0, tasks)).toEqual({ text: "note.Tasks", caret: 10 });
    expect(insertItem("note.Tasks", 10, 10, filter)).toEqual({
      text: "note.Tasks.filter()",
      caret: 18,
    });
    // A dot already typed is not doubled.
    expect(insertItem("note.Tasks.", 11, 11, filter).text).toBe("note.Tasks.filter()");
    expect(insertItem("Tasks", 5, 5, length)).toEqual({ text: "Tasks.length", caret: 12 });
    // After a name, a function gets a space; a selection is replaced.
    expect(insertItem("a <", 1, 3, today)).toEqual({ text: "a today()", caret: 9 });
    expect(insertItem("if(, 1)", 3, 3, tasks).text).toBe("if(note.Tasks, 1)");
  });

  it("writes relation examples with the linked collection's properties", () => {
    expect(relationExample("note.Tasks", [prop("a", "Done", "checkbox")])).toBe(
      "note.Tasks.filter(!value.asFile().properties.Done).length",
    );
    expect(relationExample("note.Tasks", [prop("b", "Story points", "number")])).toBe(
      'note.Tasks.map(value.asFile().properties["Story points"]).sum()',
    );
    expect(relationExample("note.Tasks", null)).toBe(
      'note.Tasks.filter(value.asFile().hasTag("todo")).length',
    );
  });
});
