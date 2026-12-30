import { expect, test } from "bun:test";

import { inlineValueKey, inlineValueText, pageValues } from "./page-values.ts";
import type { PageValue } from "./page-values.ts";

test.each([
  ["= this.total", "total"],
  ["=this.Due date", "Due date"],
  ["  = this.file.name ", "file.name"],
  ["= total", null],
  ["this.total", null],
  ["= this.", null],
  ["x = this.total", null],
])("inline code %j names %j", (code, key) => {
  expect(inlineValueKey(code)).toBe(key);
});

const values: PageValue[] = [
  { id: "p1", key: "total", name: "Total", text: "€1,200.00" },
  { id: "p2", key: "due_date", name: "Due date", text: "Jan 18, 2027" },
  { id: "p3", key: "name", name: "Total", text: "wrong" },
  { id: "p4", key: "notes", name: "Notes", text: "" },
];

test.each([
  ["total", "€1,200.00"],
  ["Total", "€1,200.00"],
  ["due-date", "Jan 18, 2027"],
  ["Due date", "Jan 18, 2027"],
  ["file.name", "Invoice 14"],
  ["notes", ""],
  ["missing", null],
])("this.%s is %j", (key, text) => {
  expect(inlineValueText(key, "Invoice 14", values)).toBe(text);
});

test("a page outside a collection has its frontmatter, without its page options", () => {
  expect(
    pageValues({ icon: "📄", client: "Acme", tags: ["a", "b"], paid: false }, null, null),
  ).toEqual([
    { id: "client", key: "client", name: "client", text: "Acme" },
    { id: "tags", key: "tags", name: "tags", text: "a, b" },
    { id: "paid", key: "paid", name: "paid", text: "No" },
  ]);
});
