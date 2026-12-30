import { expect, test } from "bun:test";

import type { ExportPage } from "./document.ts";
import { pagePayload, splitArgs } from "./send.ts";

test.each([
  ["", []],
  ["{pdf}", ["{pdf}"]],
  ['-a "Apple Mail"  {pdf}', ["-a", "Apple Mail", "{pdf}"]],
  ['--subject="x"', ['--subject="x"']],
])("the arguments %j are %j", (line, args) => {
  expect(splitArgs(line)).toEqual(args);
});

test("a target's data has every value by its key, computed ones and empty ones too", () => {
  const page: ExportPage = {
    id: "p1",
    title: "Invoice 14",
    markdown: "Total `= this.total`\n",
    properties: [{ id: "a", key: "total", name: "Total", text: "€1,200.00" }],
    values: [
      { id: "a", key: "total", name: "Total", text: "€1,200.00" },
      { id: "b", key: "paid_on", name: "Paid on", text: "" },
    ],
    collectionId: "db",
    collection: null,
  };
  expect(pagePayload(page, "<p>Total €1,200.00</p>")).toEqual({
    version: 1,
    id: "p1",
    title: "Invoice 14",
    properties: { total: "€1,200.00", paid_on: "" },
    names: { total: "Total", paid_on: "Paid on" },
    markdown: "Total `= this.total`\n",
    html: "<p>Total €1,200.00</p>",
  });
});
