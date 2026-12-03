import { describe, expect, test } from "bun:test";

import { columnNames, tableFromRows, tableFromText, titleFromFileName } from "./table-import.ts";

describe("tables", () => {
  test("names: empty ones numbered by column, duplicates get a number", () => {
    expect(columnNames(["", "Price", "", "price", "Price"], 6)).toEqual([
      "Name",
      "Price",
      "Column 3",
      "price 2",
      "Price 3",
      "Column 6",
    ]);
  });

  test("first column titles the pages, the rest are typed values", () => {
    const table = tableFromText(
      "Task,Due,Points,Done,Status\n" +
        "Write,13/11/2026,3,yes,Todo\n" +
        "Ship,02/12/2026,,no,Todo\n" +
        ",,,,\n" +
        "  Plan  ,01/11/2026,5,yes,Done\n" +
        "Review,03/11/2026,1,no,Done\n",
    );
    expect(table.titleName).toBe("Task");
    expect(table.properties.map((p) => [p.name, p.type])).toEqual([
      ["Due", "date"],
      ["Points", "number"],
      ["Done", "checkbox"],
      ["Status", "select"],
    ]);
    expect(table.rows).toEqual([
      { title: "Write", values: ["2026-11-13", 3, true, "Todo"] },
      // A day over 12 in the column: every slashed date in it is day first.
      { title: "Ship", values: ["2026-12-02", null, false, "Todo"] },
      { title: "Plan", values: ["2026-11-01", 5, true, "Done"] },
      { title: "Review", values: ["2026-11-03", 1, false, "Done"] },
    ]);
  });

  test("ragged lines are padded; text keeps its line breaks", () => {
    const table = tableFromRows([["Name", "Notes"], ["Ada", "one\ntwo"], ["Grace"]]);
    expect(table.rows).toEqual([
      { title: "Ada", values: ["one\ntwo"] },
      { title: "Grace", values: [null] },
    ]);
  });

  test("a file's name without its extension", () => {
    expect(titleFromFileName("Q3 budget.csv")).toBe("Q3 budget");
    expect(titleFromFileName("people.TSV")).toBe("people");
    expect(titleFromFileName(".csv")).toBe("Imported collection");
  });
});
