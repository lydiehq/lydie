import { describe, expect, test } from "bun:test";

import type {
  DatabaseDefinition,
  DatabaseProperty,
  DatabaseView,
  ViewRow,
} from "@lydie/plugin-api/databases";

import { fileName, markdownFile, pageFragment } from "./document.ts";
import type { ExportPage } from "./document.ts";
import { regionPaper } from "./settings.ts";
import { tableHtml } from "./tables.ts";

const escape = (text: string) =>
  text.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");

const page: ExportPage = {
  id: "p1",
  title: "Quote <Acme & Sons>",
  markdown: "Body text.\n",
  properties: [
    { id: "number", key: "number", name: "Number", text: "2027-014" },
    { id: "note", key: "note", name: "Note: internal", text: 'margin "40%" <keep quiet>' },
  ],
  values: [],
  collectionId: "db",
  collection: null,
};

describe("a page as HTML", () => {
  test("shows only the chosen properties, and escapes what comes from the page", () => {
    expect(
      pageFragment(page, "<p>Body text.</p>", { title: true, properties: ["note"] }, escape),
    ).toBe(
      '<h1 class="page-title">Quote &lt;Acme &amp; Sons&gt;</h1>' +
        '<dl class="page-properties"><dt>Note: internal</dt>' +
        "<dd>margin &quot;40%&quot; &lt;keep quiet&gt;</dd></dl>" +
        "<p>Body text.</p>",
    );
  });

  test("without a title or properties it is the body alone", () => {
    expect(pageFragment(page, "<p>Body text.</p>", { title: false, properties: [] }, escape)).toBe(
      "<p>Body text.</p>",
    );
  });
});

test("a Markdown file's frontmatter survives colons and quotes in names and values", () => {
  expect(markdownFile(page, { title: false, properties: ["note"] })).toBe(
    '---\n"Note: internal": "margin \\"40%\\" <keep quiet>"\n---\n\nBody text.\n',
  );
});

test("a file is named after the page, without what a file name cannot have", () => {
  expect(fileName('Q1/Q2: "plan"?', "pdf")).toBe("Q1-Q2- -plan--.pdf");
  expect(fileName("   ", "html")).toBe("Untitled.html");
});

test.each([
  ["en-US", "letter"],
  ["fr-CA", "letter"],
  ["en-GB", "a4"],
  ["da-DK", "a4"],
  ["de", "a4"],
])("paper for %s is %s", (locale, paper) => {
  expect(regionPaper(locale)).toBe(paper as "a4" | "letter");
});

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
const row = (title: string, properties: Record<string, unknown>): ViewRow => ({
  id: title,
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
  prop("Item", "title"),
  prop("Cost", "number", { numberFormat: "currency", currency: "EUR" }),
  prop("Pay", "button"),
  prop("Secret", "text"),
];
const view = {
  id: "v1",
  name: "All",
  type: "table",
  config: {
    filter: null,
    sorts: [],
    groupBy: null,
    subGroupBy: null,
    columns: [{ propertyId: "Secret", visible: false }],
    summaries: { Cost: "Sum" },
    layout: {},
  },
} as unknown as DatabaseView;
const definition = {
  database: { id: "db" },
  properties,
  views: [view],
} as unknown as DatabaseDefinition;

describe("a collection's view as a table", () => {
  test("has the view's visible columns without buttons, numbers to the right, and its sums", () => {
    const rows = [
      row("Design <logo>", { Cost: 1200.5, Secret: "x" }),
      row("Hosting", { Cost: 30, Secret: "y" }),
    ];
    expect(tableHtml(definition, view, rows, escape, "Line items")).toBe(
      '<div class="collection"><p class="collection-title">Line items</p><table>' +
        '<thead><tr><th>Item</th><th class="number">Cost</th></tr></thead>' +
        '<tbody><tr><td>Design &lt;logo&gt;</td><td class="number">€1,200.50</td></tr>' +
        '<tr><td>Hosting</td><td class="number">€30.00</td></tr></tbody>' +
        '<tfoot><tr><td></td><td class="number"><span class="summary-name">Sum</span>€1,230.50</td></tr></tfoot>' +
        "</table></div>",
    );
  });

  test("says so when the view has no pages", () => {
    expect(tableHtml(definition, view, [], escape, null)).toBe(
      '<div class="collection"><p class="collection-empty">No pages</p></div>',
    );
  });
});
