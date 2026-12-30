import { BLANK } from "@lydie/contract/screens";
import type { CollectionAction, Personal, Script, SeedStep, Step } from "@lydie/contract/screens";

import { WORKSPACE } from "./written.ts";

const uuid = (n: number) => `00000000-0000-7000-8000-${n.toString(16).padStart(12, "0")}`;

export const TASKS = uuid(0x10);
export const P = {
  title: uuid(0x20),
  status: uuid(0x21),
  due: uuid(0x22),
  points: uuid(0x23),
  twice: uuid(0x24),
  paid: uuid(0x25),
  owner: uuid(0x26),
  finish: uuid(0x27),
};
export const V = {
  table: uuid(0x30),
  list: uuid(0x31),
  grouped: uuid(0x32),
  board: uuid(0x33),
  calendar: uuid(0x34),
  chart: uuid(0x35),
  heatmap: uuid(0x36),
};
export const R = { paint: uuid(0x40), plan: uuid(0x41), buy: uuid(0x42), sand: uuid(0x43) };

const run = (operation: string, input: unknown, repeat?: number): SeedStep => ({
  operation,
  input,
  ...(repeat ? { repeat } : {}),
});
const property = (id: string, name: string, type: string, config: object = {}) =>
  run("database.addProperty", { databaseId: TASKS, id, name, type, config });
export const view = (id: string, name: string, type: string, config: object) =>
  run("database.createView", { databaseId: TASKS, id, name, type, config });
export const row = (id: string, title: string, values: object) =>
  run("database.createRow", { databaseId: TASKS, id, title, values });

const create = (viewType: string) =>
  run("database.create", {
    workspaceId: WORKSPACE,
    id: TASKS,
    title: "Tasks",
    titlePropertyId: P.title,
    viewId: V.table,
    viewType,
  });

const schema: SeedStep[] = [
  create("table"),
  property(P.status, "Status", "status", {
    options: [
      { name: "Todo", color: "red", group: "todo" },
      { name: "Doing", color: "blue", group: "inProgress" },
      { name: "Done", color: "green", group: "complete" },
    ],
  }),
  property(P.due, "Due", "date", { range: true }),
  property(P.points, "Points", "number"),
  property(P.paid, "Paid", "checkbox"),
];

const rows: SeedStep[] = [
  row(R.paint, "Paint", {
    [P.status]: "Todo",
    [P.due]: "2027-01-05",
    [P.points]: 1,
    [P.paid]: true,
  }),
  row(R.plan, "Plan", { [P.status]: "Doing", [P.due]: "2027-01-04", [P.points]: 3 }),
  row(R.buy, "Buy", { [P.status]: "Todo", [P.due]: "2027-01-06/2027-01-08", [P.points]: 2 }),
];
export const tasks = [...schema, ...rows];

export const context = {
  me: "u1",
  today: "2027-01-05",
  names: { u1: "Ada" },
  canEdit: true,
  hosted: false,
};

// In a sheet over it: what this person alone sees of a view.
const arrange = (viewId: string, patch: Personal): Step => ({ do: "arrange", view: viewId, patch });
const does = (action: CollectionAction): Step => ({ do: "dispatch", action });
const change = (operation: string, input: unknown): Step => ({ do: "change", operation, input });
const column = (name: string) => JSON.stringify(name);

type Rest = Pick<Script, "seed" | "steps"> & Partial<Script>;
const script = (name: string, about: string, rest: Rest): Script => ({
  name,
  about,
  screen: "collection",
  open: TASKS,
  context,
  ...rest,
});

const numberedRows = (count: number) =>
  run(
    "database.createRow",
    {
      databaseId: TASKS,
      id: "00000000-0000-7000-8001-00000000{nnnn}",
      title: "Row {nnnn}",
      values: {},
    },
    count,
  );
const numbered = (first: number, last: number) =>
  Array.from(
    { length: last - first + 1 },
    (_, i) => `00000000-0000-7000-8001-${String(first + i).padStart(12, "0")}`,
  );

export const collectionScripts: Script[] = [
  script("list", "a list with a checkbox in front, a page added and renamed elsewhere, a search", {
    seed: [...tasks, view(V.list, "Checklist", "list", {})],
    steps: [
      does({ type: "showViews" }),
      does({ type: "openView", view: V.list }),
      does({ type: "pressPage", page: R.plan }),
      does({ type: "openPage", page: R.plan }),
      { do: "change", ...row(R.sand, "Sand", { [P.status]: "Todo" }) },
      change("doc.rename", { id: R.buy, title: "Buy paint" }),
      does({ type: "search", text: " paint " }),
      does({ type: "search", text: "nothing like it" }),
      does({ type: "search", text: "" }),
    ],
  }),
  script("list-groups", "sections that close and open, and a page that changes section", {
    seed: [
      ...tasks,
      view(V.grouped, "By status", "list", {
        groupBy: { propertyId: P.status, collapsed: ["Doing"] },
        sorts: [{ propertyId: P.points, direction: "desc" }],
      }),
    ],
    steps: [
      does({ type: "openView", view: V.grouped }),
      does({ type: "toggleSection", section: column("Doing") }),
      does({ type: "toggleSection", section: column("Todo") }),
      change("database.setValues", {
        databaseId: TASKS,
        rowIds: [R.paint],
        set: { [P.status]: "Done" },
      }),
      does({ type: "search", text: "buy" }),
      does({ type: "search", text: "" }),
      does({ type: "newPage", section: column("Done") }),
    ],
  }),
  script("list-long", "300 pages, of which the State has only those near the screen", {
    seed: [create("list"), numberedRows(300)],
    steps: [
      does({ type: "showItems", start: 0, end: 12 }),
      does({ type: "showItems", start: 8, end: 20 }),
      does({ type: "showItems", start: 20, end: 32 }),
      does({ type: "showItems", start: 280, end: 292 }),
      change("doc.delete", { id: "00000000-0000-7000-8001-000000000285" }),
      does({ type: "showItems", start: 0, end: 12 }),
    ],
  }),
  script(
    "list-shrinks",
    "far down a list while someone else deletes the pages it shows, and restores them",
    {
      seed: [create("list"), numberedRows(300)],
      steps: [
        does({ type: "showItems", start: 0, end: 12 }),
        does({ type: "showItems", start: 280, end: 292 }),
        change("database.deleteRows", { databaseId: TASKS, rowIds: numbered(201, 300) }),
        change("database.deleteRows", { databaseId: TASKS, rowIds: numbered(4, 200) }),
        does({ type: "showItems", start: 0, end: 3 }),
        change("database.restoreRows", { databaseId: TASKS, rowIds: numbered(4, 300) }),
        does({ type: "showItems", start: 280, end: 292 }),
      ],
    },
  ),
  script("table-fills", "a table that is open while an import adds its pages in batches", {
    seed: [create("table")],
    steps: [
      does({ type: "showItems", start: 0, end: 12 }),
      ...[1, 101, 201].map((first) =>
        change("database.writeRows", {
          databaseId: TASKS,
          rows: Array.from({ length: 100 }, (_, i) => ({ title: `Row ${first + i}` })),
        }),
      ),
      does({ type: "showItems", start: 280, end: 292 }),
    ],
  }),
  script("table", "cells that are edited, ticked, run and opened, and columns that are hidden", {
    seed: [
      ...tasks,
      property(P.twice, "Twice", "formula", { expression: "Points * 2" }),
      property(P.owner, "Owner", "person"),
      property(P.finish, "Finish", "button", {
        button: {
          label: "Finish",
          actions: [{ type: "setValues", values: { [P.status]: "Done" } }],
        },
      }),
      run("database.setValues", {
        databaseId: TASKS,
        rowIds: [R.paint],
        set: { [P.owner]: ["u1"] },
      }),
    ],
    steps: [
      does({ type: "pressCell", page: R.paint, property: P.status }),
      does({ type: "pressCell", page: R.paint, property: P.twice }),
      does({ type: "pressCell", page: R.plan, property: P.paid }),
      { do: "hold", what: "writes" },
      does({ type: "pressCell", page: R.plan, property: P.finish }),
      { do: "release" },
      does({ type: "showOptions", property: P.points }),
      arrange(V.table, { sorts: [{ propertyId: P.points, direction: "desc" }] }),
      arrange(V.table, {
        columns: [
          { propertyId: P.points, visible: true, width: 90 },
          { propertyId: P.due, visible: false },
        ],
      }),
    ],
  }),
  script("board", "a card dragged within its column and to others, and moved from its menu", {
    seed: [
      ...tasks,
      row(R.sand, "Sand", { [P.status]: "Todo" }),
      view(V.board, "Board", "board", {
        groupBy: { propertyId: P.status },
        layout: { colorColumns: true },
      }),
    ],
    steps: [
      does({ type: "openView", view: V.board }),
      does({ type: "showColumns", last: 3 }),
      does({ type: "dropCard", card: R.sand, from: column("Todo"), to: column("Todo"), index: 0 }),
      { do: "wait", ms: 1000 },
      { do: "hold", what: "writes" },
      does({ type: "dropCard", card: R.buy, from: column("Todo"), to: column("Doing"), index: 0 }),
      { do: "release" },
      { do: "wait", ms: 1000 },
      does({ type: "dropCard", card: R.buy, from: column("Doing"), to: column("Doing"), index: 0 }),
      { do: "fail", what: "writes", message: "The disk is full" },
      does({ type: "dropCard", card: R.plan, from: column("Doing"), to: column("Done"), index: 0 }),
      { do: "release" },
      does({ type: "chooseColumn", card: R.plan, from: column("Doing") }),
    ],
  }),
  script(
    "board-sorted",
    "a sorted board, where a card's place is not its own, and one's own groups",
    {
      seed: [
        ...tasks,
        view(V.board, "Board", "board", {
          groupBy: { propertyId: P.status },
          sorts: [{ propertyId: P.points, direction: "asc" }],
        }),
      ],
      steps: [
        does({ type: "openView", view: V.board }),
        does({
          type: "dropCard",
          card: R.paint,
          from: column("Todo"),
          to: column("Todo"),
          index: 1,
        }),
        does({
          type: "dropCard",
          card: R.paint,
          from: column("Todo"),
          to: column("Doing"),
          index: 1,
        }),
        { do: "wait", ms: 1000 },
        arrange(V.board, { groupBy: { propertyId: P.paid, direction: "asc" } }),
        does({
          type: "dropCard",
          card: R.plan,
          from: column("false"),
          to: column("true"),
          index: 0,
        }),
        { do: "wait", ms: 1000 },
        arrange(V.board, { groupBy: null }),
      ],
    },
  ),
  script("board-long", "a column of 60 cards, 25 at a time", {
    seed: [
      ...schema,
      view(V.board, "Board", "board", { groupBy: { propertyId: P.status } }),
      run(
        "database.createRow",
        {
          databaseId: TASKS,
          id: "00000000-0000-7000-8001-00000000{nnnn}",
          title: "Card {nnnn}",
          values: { [P.status]: "Todo" },
        },
        60,
      ),
    ],
    steps: [
      does({ type: "openView", view: V.board }),
      does({ type: "showMore", column: column("Todo") }),
      does({ type: "showMore", column: column("Todo") }),
    ],
  }),
  script("calendar", "days with pages, a range on each of its days, months, and a page on a day", {
    seed: [
      ...tasks,
      view(V.calendar, "Calendar", "calendar", { layout: { calendarPropertyId: P.due } }),
    ],
    steps: [
      does({ type: "openView", view: V.calendar }),
      does({ type: "pickDay", day: "2027-01-07" }),
      does({ type: "pickDay", day: "2027-02-02" }),
      does({ type: "showPeriod", period: 1 }),
      does({ type: "newPageOnDay" }),
      does({ type: "showPeriod", period: 0 }),
      { do: "context", set: { today: "2027-01-06" } },
    ],
  }),
  script("chart", "bars that sum a property by group, and a heatmap of dates", {
    seed: [
      ...tasks,
      view(V.chart, "Points", "chart", {
        groupBy: { propertyId: P.status },
        layout: { chart: { kind: "bar", measure: "sum", measurePropertyId: P.points } },
      }),
      view(V.heatmap, "Days", "chart", {
        layout: { chart: { kind: "heatmap", datePropertyId: P.due } },
      }),
    ],
    steps: [
      does({ type: "openView", view: V.chart }),
      change("database.setValues", {
        databaseId: TASKS,
        rowIds: [R.plan],
        set: { [P.points]: 10 },
      }),
      does({ type: "openView", view: V.heatmap }),
    ],
  }),
  script("own-view", "a filter, sorts and groups that are one's own until they are saved", {
    seed: tasks,
    steps: [
      arrange(V.table, {
        filter: { type: "condition", propertyId: P.status, op: "eq", value: "Todo" },
      }),
      arrange(V.table, { sorts: [{ propertyId: P.points, direction: "desc" }] }),
      does({ type: "resetView" }),
      arrange(V.table, {
        filter: { type: "condition", propertyId: P.points, op: "gt", value: 1 },
      }),
      // Someone else sorts it meanwhile, which saving the filter leaves alone.
      change("database.updateView", {
        id: V.table,
        config: { sorts: [{ propertyId: P.points, direction: "desc" }] },
      }),
      does({ type: "saveView" }),
      arrange(V.table, { groupBy: { propertyId: P.status, direction: "desc" } }),
      { do: "context", set: { canEdit: false } },
      does({ type: "saveView" }),
    ],
  }),
  script("ticks", "boxes that answer at once, a tick the store refuses, one that leaves the view", {
    seed: [
      ...tasks,
      view(V.list, "Unpaid", "list", {
        filter: { type: "condition", propertyId: P.paid, op: "neq", value: true },
      }),
    ],
    steps: [
      { do: "hold", what: "writes" },
      does({ type: "pressCell", page: R.plan, property: P.paid }),
      { do: "release" },
      { do: "fail", what: "writes", message: "The disk is full" },
      does({ type: "pressCell", page: R.buy, property: P.paid }),
      { do: "release" },
      does({ type: "openView", view: V.list }),
      does({ type: "pressCell", page: R.buy, property: P.paid }),
    ],
  }),
  script(
    "templates",
    "new pages from the default template, from an empty page, and in a hosted one",
    {
      seed: [
        ...tasks,
        row(R.sand, "Weekly", { [P.points]: 8 }),
        run("database.update", { id: TASKS, templateIds: [R.sand], defaultTemplateId: R.sand }),
      ],
      steps: [
        does({ type: "newPage" }),
        does({ type: "newPage", template: BLANK }),
        { do: "context", set: { hosted: true } },
        does({ type: "newPage", template: R.sand }),
        { do: "fail", what: "writes", message: "The disk is full" },
        does({ type: "newPage" }),
      ],
    },
  ),
  script("read-only", "someone who may only read: nothing is written, and a cell opens its page", {
    context: { ...context, canEdit: false },
    seed: [
      ...tasks,
      view(V.board, "Board", "board", { groupBy: { propertyId: P.status } }),
      view(V.list, "Checklist", "list", {}),
    ],
    steps: [
      does({ type: "pressCell", page: R.plan, property: P.paid }),
      does({ type: "newPage" }),
      arrange(V.table, { sorts: [{ propertyId: P.points, direction: "desc" }] }),
      does({ type: "saveView" }),
      does({ type: "openView", view: V.board }),
      does({
        type: "dropCard",
        card: R.paint,
        from: column("Todo"),
        to: column("Doing"),
        index: 0,
      }),
      does({ type: "chooseColumn", card: R.paint, from: column("Todo") }),
      does({ type: "openView", view: V.list }),
    ],
  }),
  script(
    "empty",
    "a collection without pages, a filter without matches, a calendar without dates",
    {
      seed: [
        create("table"),
        view(V.board, "Board", "board", {}),
        view(V.calendar, "Calendar", "calendar", {}),
        view(V.chart, "Chart", "chart", {}),
      ],
      steps: [
        arrange(V.table, {
          filter: { type: "condition", propertyId: P.title, op: "contains", value: "x" },
        }),
        does({ type: "openView", view: V.board }),
        does({ type: "openView", view: V.calendar }),
        does({ type: "openView", view: V.chart }),
        change("database.delete", { id: TASKS }),
      ],
    },
  ),
  script(
    "loading",
    "the collection, then its pages, on their way; a view read while another shows",
    {
      seed: [
        ...tasks,
        row(R.sand, "Sand", { [P.status]: "Done" }),
        view(V.board, "Board", "board", { groupBy: { propertyId: P.status } }),
      ],
      before: [
        { do: "hold", what: "definition" },
        { do: "hold", what: "pages" },
      ],
      steps: [
        { do: "release" },
        { do: "hold", what: "pages" },
        does({ type: "search", text: "plan" }),
        does({ type: "openView", view: V.board }),
        { do: "release" },
        does({ type: "search", text: "" }),
        { do: "hold", what: "pages" },
        does({ type: "showColumns", last: 2 }),
        { do: "release" },
      ],
    },
  ),
  script("error", "a view that cannot be read, and that can again", {
    seed: [...tasks, view(V.board, "Board", "board", { groupBy: { propertyId: P.status } })],
    before: [{ do: "fail", what: "pages", message: "The file is damaged" }],
    steps: [
      does({ type: "openView", view: V.board }),
      { do: "release" },
      { do: "fail", what: "definition", message: "The file is damaged" },
    ],
  }),
];
