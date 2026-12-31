// What an export made today holds, and what becomes of it (the shapes: test/today.ts, from exports made
// in December 2026).
import { describe, expect, test } from "bun:test";

import type { AppApi } from "@lydie/plugin-api";
import type { ImportEntry, ImportPage, ImportPlan } from "@lydie/plugin-api/import";

import { fullPage, href, id, inline, page, property, remote, status } from "../test/today.ts";
import type { ViewRow } from "../test/today.ts";
import { planFromEntries, WITHOUT_SUBPAGES } from "./read.ts";

const read = (files: Record<string, string>): Promise<ImportPlan> =>
  planFromEntries(
    Object.entries(files).map(([path, content]): ImportEntry => ({
      path,
      size: content.length,
      read: async () => new TextEncoder().encode(content),
      text: async () => content,
    })),
    {
      app: { editor: { fromHtml: (html: string) => html } } as unknown as AppApi,
      onProgress: () => {},
      signal: new AbortController().signal,
    },
  );

// "Home", "  Tasks", "    Write" …: the pages as a tree.
function outline(plan: ImportPlan): string[] {
  const byId = new Map(plan.pages.map((p) => [p.id, p]));
  const depth = (p: ImportPage): number => (p.parentId ? depth(byId.get(p.parentId)!) + 1 : 0);
  return plan.pages.map((p) => "  ".repeat(depth(p)) + p.title);
}

const find = (plan: ImportPlan, title: string) => plan.pages.find((p) => p.title === title)!;
const types = (p: ImportPage) => p.database!.properties.map((c) => `${c.name}: ${c.type}`);

function valuesOf(plan: ImportPlan, database: ImportPage, row: string) {
  const names = new Map(database.database!.properties.map((p) => [p.id, p.name]));
  const page = plan.pages.find((p) => p.parentId === database.id && p.title === row)!;
  return Object.fromEntries(Object.entries(page.values ?? {}).map(([k, v]) => [names.get(k), v]));
}

const embed = (p: ImportPage) => `data-target="lydie-import:${p.id}.base"`;

const HOME = `Home ${id("a")}.html`;
const COLUMNS: [string, string][] = [
  ["burst", "Status"],
  ["font", "Task"],
  ["calendar", "Due"],
  ["hashtag", "Points"],
];
const WRITE = `Home/Tasks/Write ${id("1")}.html`;
const SHIP = `Home/Tasks/Ship ${id("2")}.html`;
const row = (digit: string, title: string, link: string | null, ...cells: string[]): ViewRow => ({
  id: id(digit),
  title,
  link,
  cells,
});

const CSV = [
  "﻿Task,Assignee,Due,Points,Status",
  'Ship,Ada,"January 24, 2026",,Not started',
  'Write,Ada,"January 23, 2026",,Done',
  "Plan,Grace,,,Not started",
  "Rest,Grace,,,Not started",
].join("\r\n");

// The view on the page is filtered to one row, and hides a property.
const withSubpages = {
  [HOME]: page(
    "Home",
    inline(id("b"), "Tasks", COLUMNS, [
      row("1", "Write", WRITE, status("Done", "green"), '<time datetime="2026-01-23">x</time>'),
    ]) +
      // Linked views of it: one with fewer columns, one whose filter matches nothing.
      inline(id("c"), "Tasks", [["font", "Task"]], [row("2", "Ship", SHIP)]) +
      inline(id("d"), "Tasks", COLUMNS.slice(0, 2), []),
    undefined,
    "📒",
  ),
  [`Home/Tasks ${id("b")}.csv`]: CSV,
  [WRITE]: page(
    "Write",
    `<figure class="link-to-page"><a href="${href(`Write/Notes ${id("5")}.html`)}">Notes</a></figure>`,
    property("date", "calendar", "Due", '<time datetime="2026-01-23">January 23, 2026</time>') +
      property("status", "burst", "Status", status("Done", "green")),
  ),
  [`Home/Tasks/Write/Notes ${id("5")}.html`]: page("Notes", "<p>Inside a row.</p>"),
  [SHIP]: page(
    "Ship",
    "",
    property("date", "calendar", "Due", '<time datetime="2026-01-24">January 24, 2026</time>') +
      property("status", "burst", "Status", status("Not started")),
  ),
  [`Home/Tasks/Plan ${id("3")}.html`]: page("Plan", "<p>First.</p>", ""),
  [`Home/Tasks/Rest ${id("4")}.html`]: page("Rest", "", ""),
  // In the folder but not in the CSV: a template for new rows.
  [`Home/Tasks/Weekly ${id("6")}.html`]: page("Weekly", "<p>Every week:</p>", ""),
};

describe("an export with subpages", () => {
  test("a page, its folder and its inline database are one tree", async () => {
    const plan = await read(withSubpages);
    expect(outline(plan)).toEqual([
      "Home",
      "  Tasks",
      "    Write",
      "      Notes",
      "    Ship",
      "    Plan",
      "    Rest",
      "    Weekly",
    ]);
    expect(find(plan, "Home").properties).toEqual({ icon: "📒" });
    expect(plan.warnings).toEqual([]);
    expect(plan.files).toEqual([]);
  });

  test("the database has every property and row, whatever its views show", async () => {
    const plan = await read(withSubpages);
    const tasks = find(plan, "Tasks");
    expect(tasks.database!.titleName).toBe("Task");
    // Points has no value anywhere: its icon says it is a number. Assignee is only in the CSV.
    expect(types(tasks)).toEqual([
      "Status: status",
      "Due: date",
      "Points: number",
      "Assignee: select",
    ]);
    expect(valuesOf(plan, tasks, "Write")).toEqual({
      Status: "Done",
      Due: "2026-01-23",
      Assignee: "Ada",
    });
    expect(valuesOf(plan, tasks, "Plan")).toEqual({ Status: "Not started", Assignee: "Grace" });
    expect(tasks.database!.templates).toEqual([find(plan, "Weekly").id]);
  });

  test("linked views show the same collection, also one that matches nothing", async () => {
    const plan = await read(withSubpages);
    const home = find(plan, "Home").markdown;
    expect(plan.pages.filter((p) => p.database)).toHaveLength(1);
    expect(home.split(embed(find(plan, "Tasks")))).toHaveLength(4);
    expect(home).not.toContain("<table");
  });

  test("pages with one title keep what is theirs: their folders have part of the id", async () => {
    const first = `98cb${"0".repeat(24)}6c30`;
    const second = `1751${"0".repeat(24)}f921`;
    const plan = await read({
      [`Grammar ${first}.html`]: page("Grammar", "<p>One</p>"),
      [`Grammar ${second}.html`]: page("Grammar", "<p>Two</p>"),
      [`Grammar 98cb-6c30/Articles ${id("1")}.html`]: page("Articles", ""),
      [`Grammar/Tenses ${id("2")}.html`]: page("Tenses", ""),
    });
    const parent = (title: string) =>
      plan.pages.find((p) => p.id === find(plan, title).parentId)!.markdown;
    expect(plan.pages).toHaveLength(4);
    expect(parent("Articles")).toBe("<p>One</p>");
    expect(parent("Tenses")).toBe("<p>Two</p>");
  });

  test("a database with a page of its own is that page, not one shown in itself", async () => {
    const rows = [row("1", "Dune", `Books/Dune ${id("1")}.html`, "Frank Herbert")];
    const plan = await read({
      [`Books ${id("b")}.html`]: page(
        "Books",
        fullPage(
          [
            ["font", "Book"],
            ["description", "Author"],
          ],
          rows,
        ),
      ),
      [`Books ${id("b")}.csv`]: "Book,Author\nDune,Frank Herbert",
      [`Books/Dune ${id("1")}.html`]: page("Dune", "<p>Spice.</p>", ""),
    });
    expect(outline(plan)).toEqual(["Books", "  Dune"]);
    expect(find(plan, "Books").markdown).toBe("");
    expect(valuesOf(plan, find(plan, "Books"), "Dune")).toEqual({ Author: "Frank Herbert" });
  });

  test("a database's data sources: one is the database, several are in it", async () => {
    const day = (n: string) => page(`Day ${n}`, "", property("text", "description", "Note", n));
    const one = await read({
      [`Home ${id("a")}.html`]: page("Home", ""),
      [`Home/Log ${id("b")}_New data source ${id("c")}.csv`]: "Name,Note\nDay 1,1",
      [`Home/Log/New data source/Day 1 ${id("1")}.html`]: day("1"),
    });
    expect(outline(one)).toEqual(["Home", "  Log", "    Day 1"]);
    expect(valuesOf(one, find(one, "Log"), "Day 1")).toEqual({ Note: "1" });

    const two = await read({
      [`Home ${id("a")}.html`]: page("Home", ""),
      [`Home/Log ${id("b")}_Work ${id("c")}.csv`]: "Name,Note\nDay 1,1",
      [`Home/Log ${id("b")}_Life ${id("d")}.csv`]: "Name,Note\nDay 2,2",
      [`Home/Log/Work/Day 1 ${id("1")}.html`]: day("1"),
      [`Home/Log/Life/Day 2 ${id("2")}.html`]: day("2"),
    });
    expect(outline(two)).toEqual([
      "Home",
      "  Log",
      "    Life",
      "      Day 2",
      "    Work",
      "      Day 1",
    ]);
    expect(find(two, "Log").database).toBeUndefined();
  });
});

describe("an export without subpages", () => {
  test("every row comes from the table and the CSV, and the plan says what is missing", async () => {
    const plan = await read({
      [HOME]: page(
        "Home",
        inline(id("b"), "Tasks", COLUMNS, [
          row("1", "Write", null, status("Done", "green"), '<time datetime="2026-01-23">x</time>'),
        ]) + inline(id("c"), "Tasks", [["font", "Task"]], [row("2", "Ship", null)]),
      ),
      [`Home/Tasks ${id("b")}.csv`]: CSV,
    });
    const tasks = find(plan, "Tasks");
    expect(outline(plan)).toEqual([
      "Home",
      "  Tasks",
      "    Write",
      "    Ship",
      "    Plan",
      "    Rest",
    ]);
    expect(types(tasks)).toEqual([
      "Status: status",
      "Due: date",
      "Points: number",
      "Assignee: select",
    ]);
    expect(valuesOf(plan, tasks, "Write")).toEqual({
      Status: "Done",
      Due: "2026-01-23",
      Assignee: "Ada",
    });
    expect(valuesOf(plan, tasks, "Rest")).toEqual({ Status: "Not started", Assignee: "Grace" });
    const status_ = tasks.database!.properties.find((p) => p.name === "Status")!;
    expect(status_.config!.options!.map((o) => [o.name, o.color])).toEqual([
      ["Not started", "default"],
      ["Done", "green"],
    ]);
    expect(plan.warnings).toEqual([{ message: WITHOUT_SUBPAGES }]);
    expect(tasks.database!.templates).toBeUndefined();
  });

  test("sub-pages it only links to", async () => {
    const body = `<figure class="link-to-page"><a href="${remote("Plan", id("1"))}">Plan</a></figure>`;
    const plan = await read({ [HOME]: page("Home", body) });
    expect(plan.warnings).toEqual([{ message: WITHOUT_SUBPAGES }]);
  });
});

test("an export without folders: rows and databases go where pages show them", async () => {
  const plan = await read(
    Object.fromEntries(
      Object.entries(withSubpages).map(([path, content]) => [
        path.split("/").pop()!,
        content.replaceAll(/href="(?:[^":]*\/)/g, 'href="'),
      ]),
    ),
  );
  expect(outline(plan)).toEqual([
    "Home",
    "  Tasks",
    "    Write",
    "      Notes",
    "    Ship",
    "    Plan",
    "    Rest",
    "Weekly",
  ]);
});

test("views of a database that is not in the export share one collection of what they show", async () => {
  const view = (block: string, rows: ViewRow[]) =>
    inline(
      block,
      "Team tasks",
      [
        ["font", "Task"],
        ["arrow-circle-down", "Area"],
      ],
      rows,
    );
  const area = (name: string) =>
    `<span class="selected-value select-value-color-blue">${name}</span>`;
  const plan = await read({
    [HOME]: page("Home", view(id("b"), [row("1", "Write", null, area("Docs"))])),
    [`Home/Work ${id("c")}.html`]: page(
      "Work",
      view(id("d"), [row("1", "Write", null, area("Docs")), row("2", "Ship", null, area("App"))]),
    ),
  });
  expect(outline(plan)).toEqual(["Home", "  Team tasks", "    Write", "    Ship", "  Work"]);
  const tasks = find(plan, "Team tasks");
  expect(find(plan, "Work").markdown).toContain(embed(tasks));
  expect(valuesOf(plan, tasks, "Ship")).toEqual({ Area: "App" });
  expect(plan.warnings).toEqual([
    { source: "Team tasks", message: expect.stringContaining("not in the export") },
  ]);
});

test("a CSV's relations and files are those of the export", async () => {
  const plan = await read({
    [HOME]: page("Home", ""),
    [`Home/Tasks ${id("b")}.csv`]: [
      "Name,Project,Spec",
      `Write,"Lydie (Projects/Lydie%20${id("1")}.html), Rex (${remote("Rex", id("2"))})",Tasks/a%20b.pdf`,
    ].join("\n"),
    [`Home/Tasks/Write ${id("3")}.html`]: page("Write", "", ""),
    [`Home/Tasks/a b.pdf`]: "pdf",
    [`Home/Projects ${id("c")}.csv`]: "Name\nLydie\nRex",
    [`Home/Projects/Lydie ${id("1")}.html`]: page("Lydie", "", ""),
    [`Home/Projects/Rex ${id("2")}.html`]: page("Rex", "", ""),
  });
  const tasks = find(plan, "Tasks");
  expect(types(tasks)).toEqual(["Project: relation", "Spec: files"]);
  expect(valuesOf(plan, tasks, "Write")).toEqual({
    Project: [find(plan, "Lydie").id, find(plan, "Rex").id],
    Spec: [`lydie-file:${plan.files[0]!.id}`],
  });
});

test("the sides of a two-way relation are connected, and a relation without pages is never lost silently", async () => {
  const link = (title: string, digit: string, folder: string) =>
    `<a href="${href(`../${folder}/${title} ${id(digit)}.html`)}">${title}</a>`;
  const relation = (name: string, value: string) =>
    property("relation", "arrow-northeast", name, value);
  const SITE = `Home/Projects/Site ${id("2")}.html`;
  const plan = await read({
    [HOME]: page("Home", ""),
    [`Home/Tasks ${id("b")}.html`]: page(
      "Tasks",
      fullPage(
        [
          ["font", "Name"],
          ["arrow-northeast", "Project"],
          ["arrow-northeast", "Clients"],
          ["arrow-northeast", "Reviews"],
        ],
        [row("1", "Write", WRITE, link("Site", "2", "Projects"), "", "")],
      ),
    ),
    [WRITE]: page("Write", "", relation("Project", link("Site", "2", "Projects"))),
    [`Home/Projects ${id("c")}.html`]: page(
      "Projects",
      fullPage(
        [
          ["font", "Name"],
          ["arrow-northeast", "Tasks"],
        ],
        [row("2", "Site", SITE, link("Write", "1", "Tasks"))],
      ),
    ),
    [SITE]: page("Site", "", relation("Tasks", link("Write", "1", "Tasks"))),
    [`Home/Clients ${id("d")}.html`]: page("Clients", fullPage([["font", "Name"]], [])),
  });
  const [tasks, projects, clients] = ["Tasks", "Projects", "Clients"].map((t) => find(plan, t));
  const [project, named, unknown] = tasks!.database!.properties;
  const [back] = projects!.database!.properties;
  expect(project!.config!.relation).toEqual({
    databaseId: projects!.id,
    twoWay: true,
    reversePropertyId: back!.id,
  });
  expect(back!.config!.relation).toEqual({
    databaseId: tasks!.id,
    twoWay: true,
    reversePropertyId: project!.id,
  });
  expect(named!.config!.relation).toEqual({ databaseId: clients!.id });
  expect(unknown).toMatchObject({ name: "Reviews", type: "text" });
  expect(plan.warnings).toEqual([
    { source: "Tasks", message: expect.stringContaining("“Reviews” is a relation without any") },
  ]);
});

test("a relation reaches rows only a CSV has, and says how many pages it links to are not in the export", async () => {
  // Notion links rows outside the export by address, with the page's icon in the link.
  const link = (title: string, digit: string) =>
    `<a href="https://www.notion.so/${title}-${id(digit)}?pvs=21"><span class="icon">📁</span>${title}</a>`;
  const csvLink = (title: string, digit: string) =>
    `${title} (https://www.notion.so/${title}-${id(digit)}?pvs=21)`;
  const plan = await read({
    [HOME]: page(
      "Home",
      inline(
        id("b"),
        "Tasks",
        [
          ["font", "Name"],
          ["arrow-northeast", "Project"],
        ],
        [
          row(
            "1",
            "Write",
            null,
            ["Site", "Archive", "Gone"].map((t, i) => link(t, String(i + 2))).join(", "),
          ),
        ],
      ) + inline(id("c"), "Projects", [["font", "Name"]], [row("2", "Site", null)]),
    ),
    // The view of Projects hides Archive, which only its CSV has.
    [`Home/Tasks ${id("b")}.csv`]: `Name,Project\nWrite,"${["Site", "Archive", "Gone"].map((t, i) => csvLink(t, String(i + 2))).join(", ")}"`,
    [`Home/Projects ${id("c")}.csv`]: "Name\nSite\nArchive",
  });
  const [tasks, projects] = ["Tasks", "Projects"].map((t) => find(plan, t));
  const rowId = (title: string) =>
    plan.pages.find((p) => p.parentId === projects!.id && p.title === title)!.id;
  expect(valuesOf(plan, tasks!, "Write")).toEqual({ Project: [rowId("Site"), rowId("Archive")] });
  expect(plan.warnings).toContainEqual({
    source: "Tasks",
    message: "“Project”: 1 linked page not in the export was left out.",
  });
});

test("an amount in kr is a number without a currency: the export does not say whose krone", async () => {
  const plan = await read({
    [`Budget ${id("a")}.html`]: page(
      "Budget",
      inline(
        id("b"),
        "Costs",
        [
          ["font", "Name"],
          ["hashtag", "Price"],
          ["hashtag", "Fee"],
        ],
        [row("1", "Rent", null, "kr 22,000", "€1,200")],
      ),
    ),
  });
  const costs = find(plan, "Costs");
  expect(costs.database!.properties.map((p) => p.config)).toMatchObject([
    { numberFormat: "commas" },
    { numberFormat: "currency", currency: "EUR" },
  ]);
  expect(valuesOf(plan, costs, "Rent")).toEqual({ Price: 22000, Fee: 1200 });
});
