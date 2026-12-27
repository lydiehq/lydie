// What stands over a page's text, and the sheets that edit its properties.
import type {
  EditPropertyAction,
  EditPropertyState,
  PageHeadAction,
  PageHeadState,
  PagePropertiesState,
  PropertyLine,
  Step,
} from "@lydie/contract/screens";

import { P, R, row, TASKS } from "./collection-scripts.ts";
import {
  asChange,
  change,
  lives,
  member,
  page,
  pageIds,
  run,
  sync,
  teamspace,
  WORKSPACE,
  writtenScript,
} from "./written.ts";
import type { WrittenScript } from "./written.ts";

const G = pageIds("Trip", "Packing", "House", "Boat", "Projects", "Active", "Project", "Home");
const more = {
  note: pageIds("x1", "x2", "x3", "x4", "x5", "x6", "x7", "x8", "note").note,
  site: pageIds("y1", "y2", "y3", "y4", "y5", "y6", "y7", "y8", "y9", "site").site,
  start: pageIds("z1", "z2", "z3", "z4", "z5", "z6", "z7", "z8", "z9", "z10", "start").start,
  tags: pageIds("t1", "t2", "t3", "t4", "t5", "t6", "t7", "t8", "t9", "t10", "t11", "tags").tags,
};
const names = {
  [G.Trip]: "Trip",
  [G.Packing]: "Packing",
  [R.paint]: "Paint",
  [P.status]: "Status",
  [P.due]: "Due",
  [P.points]: "Points",
};
const local = { me: null, hosted: false, today: "2027-01-05", names: { local: "Me" } };
const hosted = {
  me: "u1",
  hosted: true,
  today: "2027-01-05",
  names: { u1: "Ada", u2: "Bo" },
};
const full: Step = { do: "fail", what: "writes", message: "The disk is full" };
const release: Step = { do: "release" };

const property = (id: string, name: string, type: string, config: object = {}) =>
  run("database.addProperty", { databaseId: TASKS, id, name, type, config });
const tasks = [
  run("database.create", {
    workspaceId: WORKSPACE,
    id: TASKS,
    title: "Tasks",
    titlePropertyId: P.title,
  }),
  property(P.status, "Status", "status", {
    options: [
      { name: "Done", color: "green", group: "complete" },
      { name: "Todo", color: "red", group: "todo" },
    ],
  }),
  property(P.due, "Due", "date", { range: true }),
  property(P.points, "Points", "number"),
  property(P.paid, "Paid", "checkbox"),
];
const paint = row(R.paint, "Paint", { [P.status]: "Todo", [P.due]: "2027-01-05", [P.points]: 1 });

function readLine({ name, values, edit, checked, button, enabled, busy, link }: PropertyLine) {
  const says = button
    ? `[${button}]${busy ? " …" : ""}`
    : edit === "toggle" || checked
      ? checked
        ? "✓"
        : "☐"
      : values.map(({ text, color }) => (color ? `${text} (${color})` : text)).join(", ") ||
        "Empty";
  const how =
    edit === "none" || (!enabled && (edit === "run" || edit === "toggle")) ? "" : ` <${edit}>`;
  return `${name}: ${says}${how}${link ? " ↗" : ""}`;
}

export function readPageHead(state: PageHeadState): string[] {
  const { phase, message, content, canEdit, canAddInside, inside, titleText, placeholder } = state;
  const { icon, cover, properties, more: button } = state;
  if (phase !== "ready") return [`(${phase}${message ? `: ${message}` : ""})`];
  return [
    `${inside ?? "?"} >${content === "text" ? "" : ` ${content}`}${canEdit ? "" : " (read)"}${canAddInside ? " +" : ""}`,
    ...(cover
      ? [
          cover.kind === "fill"
            ? `cover ${cover.fill}`
            : `cover ${cover.image} at ${cover.position}`,
        ]
      : []),
    `${icon ? `${icon} ` : ""}${titleText || `(${placeholder})`}`,
    ...properties.map(readLine),
    ...(button ? [`> ${button}`] : []),
  ];
}

const head = (action: PageHeadAction): Step => ({ do: "dispatch", action });
const wait = (ms: number): Step => ({ do: "wait", ms });

const PAINT = [
  "Tasks > +",
  "Paint",
  "Status: Todo (red) <open>",
  "Due: Jan 5, 2027 <open>",
  "Points: 1 <type>",
  "Paid: ☐ <toggle>",
];
const paintWith = (at: number, line: string) => PAINT.map((each, i) => (i === at ? line : each));

export const pageHeadScripts: WrittenScript[] = [
  writtenScript("pageHead", "title", "a title typed, saved as the typing stops and as it is left", {
    context: local,
    names,
    open: G.Trip,
    seed: [page(G.Trip, "Trip")],
    start: ["Notes > +", "Trip"],
    steps: [
      [head({ type: "typeTitle", text: "Tri" }), ["Notes > +", "Tri"]],
      // Of two lines one is made.
      [head({ type: "typeTitle", text: "Road\n trip" }), ["Notes > +", "Road trip"]],
      // What someone else calls it does not take the text from under the finger.
      [change("doc.rename", { id: G.Trip, title: "Tour" })],
      [wait(300)],
      [head({ type: "leaveTitle" })],
      [change("doc.rename", { id: G.Trip, title: "Tour" }), ["Notes > +", "Tour"]],
      // Without a name it is Untitled, which nobody has to clear.
      [head({ type: "typeTitle", text: " " }), ["Notes > +", " "]],
      [head({ type: "leaveTitle" }), ["Notes > +", "(Untitled)"]],
      [full],
      [head({ type: "typeTitle", text: "Lost" }), ["Notes > +", "Lost"]],
      [
        head({ type: "leaveTitle" }),
        ["Notes > +", "(Untitled)"],
        ["toast error Could not rename the page: The disk is full"],
      ],
      [release],
      [head({ type: "openMenu" }), undefined, ["openMenu Trip"]],
      [
        head({ type: "newPageInside" }),
        undefined,
        ["haptic selection", "openPage new page 1 isNew"],
      ],
    ],
  }),
  writtenScript("pageHead", "cover", "an icon, and a cover of a colour or an image", {
    context: local,
    names,
    open: G.Packing,
    seed: [
      page(G.Trip, "Trip"),
      page(G.Packing, "Packing", G.Trip, { properties: { icon: "🎒", cover: "Sand" } }),
    ],
    start: ["Trip > +", "cover sand", "🎒 Packing"],
    steps: [
      [
        change("doc.setProperties", { id: G.Packing, set: { cover: "gradient:dawn" } }),
        ["Trip > +", "cover gradient:dawn", "🎒 Packing"],
      ],
      [
        change("doc.setProperties", {
          id: G.Packing,
          set: { cover: "https://a.example/b.jpg", "cover-position": 120 },
        }),
        ["Trip > +", "cover https://a.example/b.jpg at 100", "🎒 Packing"],
      ],
      [change("doc.delete", { id: G.Packing }), ["(gone: This page is not on this device)"]],
    ],
  }),
  writtenScript(
    "pageHead",
    "properties",
    "the values of a page of a collection, edited where they stand",
    {
      context: local,
      names,
      open: R.paint,
      seed: [...tasks, paint],
      start: PAINT,
      steps: [
        [head({ type: "pressProperty", property: P.paid }), paintWith(5, "Paid: ✓ <toggle>")],
        [head({ type: "pressProperty", property: P.paid }), PAINT],
        [
          head({ type: "writeProperty", property: P.points, text: "1,250.5" }),
          paintWith(4, "Points: 1250.5 <type>"),
        ],
        [
          head({ type: "writeProperty", property: P.points, text: "soon" }),
          undefined,
          ["toast error Not a number: “soon” cannot be the Points."],
        ],
        [
          head({ type: "writeProperty", property: P.points, text: " " }),
          paintWith(4, "Points: Empty <type>"),
        ],
        [
          head({ type: "pressProperty", property: P.status }),
          undefined,
          ["editProperty Paint Status"],
        ],
        [full],
        [
          head({ type: "writeProperty", property: P.points, text: "3" }),
          undefined,
          ["toast error Could not change Points: The disk is full"],
        ],
        [
          head({ type: "pressProperty", property: P.paid }),
          undefined,
          ["toast error Could not change Paid: The disk is full"],
        ],
        [release],
        [{ do: "hold", what: "writes" }],
        // Ahead of the store.
        [
          head({ type: "writeProperty", property: P.points, text: "3" }),
          paintWith(4, "Points: 3 <type>"),
        ],
        [release],
        [
          change("database.setValues", {
            databaseId: TASKS,
            rowIds: [R.paint],
            set: { [P.points]: 4 },
          }),
          paintWith(4, "Points: 4 <type>"),
        ],
      ],
    },
  ),
  writtenScript(
    "pageHead",
    "many",
    "six properties, an address, a button, and the rest behind a line",
    {
      context: local,
      names,
      open: R.paint,
      seed: [
        ...tasks,
        property(more.site, "Site", "url"),
        property(more.start, "Start", "button", {
          button: { actions: [{ type: "setValues", values: { [P.points]: 9 } }] },
        }),
        property(more.note, "Note", "text"),
        property(more.tags, "Tags", "multiSelect"),
        paint,
        run("database.setValues", {
          databaseId: TASKS,
          rowIds: [R.paint],
          set: { [more.site]: "paint.example" },
        }),
      ],
      start: [
        ...PAINT,
        "Site: paint.example <type> ↗",
        "Start: [Start] <run>",
        "> 2 more properties",
      ],
      steps: [
        [
          head({ type: "openAddress", property: more.site }),
          undefined,
          ["openAddress https://paint.example Could not open Site"],
        ],
        [head({ type: "showProperties" }), undefined, ["showProperties Paint"]],
        [
          head({ type: "pressProperty", property: more.start }),
          [
            ...paintWith(4, "Points: 9 <type>"),
            "Site: paint.example <type> ↗",
            "Start: [Start] <run>",
            "> 2 more properties",
          ],
        ],
        [full],
        [
          head({ type: "pressProperty", property: more.start }),
          undefined,
          ["toast error “Start” did not run: The disk is full"],
        ],
      ],
    },
  ),
  writtenScript("pageHead", "kinds", "a collection, and a record, which is its values alone", {
    context: local,
    names,
    open: G.Home,
    seed: [
      run("database.create", {
        workspaceId: WORKSPACE,
        id: G.Projects,
        title: "Costs",
        rows: "records",
      }),
      ...["A", "B", "C", "D", "E", "F", "G", "H"].map((name) =>
        run("database.addProperty", { databaseId: G.Projects, name, type: "text" }),
      ),
      run("database.createRow", { databaseId: G.Projects, id: G.Home, title: "Rent" }),
    ],
    start: [
      "Costs > record",
      "Rent",
      ...["A", "B", "C", "D", "E", "F", "G", "H"].map((name) => `${name}: Empty <type>`),
    ],
    steps: [],
  }),
  writtenScript("pageHead", "read-only", "what someone may only read, and may edit later", {
    context: hosted,
    names,
    open: R.paint,
    seed: [
      sync("workspaces", WORKSPACE, { name: "Acme", slug: "acme" }),
      teamspace("t1", "General", true),
      member("t1", "u1"),
      ...tasks,
      ...lives(TASKS, { teamspace: "t1" }, "view"),
      paint,
      ...lives(R.paint, { teamspace: "t1" }, "view"),
    ],
    start: [
      "Tasks > (read)",
      "Paint",
      "Status: Todo (red)",
      "Due: Jan 5, 2027",
      "Points: 1",
      "Paid: ☐",
    ],
    steps: [
      [head({ type: "pressProperty", property: P.paid })],
      [head({ type: "typeTitle", text: "Mine" })],
      [head({ type: "newPageInside" })],
      [asChange(lives(R.paint, { teamspace: "t1" }, "edit")[1]!), PAINT],
    ],
  }),
  writtenScript("pageHead", "loading", "nothing until the head's height is known", {
    context: local,
    names,
    open: R.paint,
    seed: [...tasks, paint],
    before: [{ do: "hold", what: "pages" }],
    start: ["(loading)"],
    steps: [[release, PAINT]],
  }),
];

// ---

export const readPageProperties = ({ phase, properties }: PagePropertiesState): string[] =>
  phase === "ready" ? properties.map(readLine) : [`(${phase})`];

export const pagePropertiesScripts: WrittenScript[] = [
  writtenScript("pageProperties", "all", "every property, the hidden ones last", {
    context: local,
    names,
    open: R.paint,
    seed: [
      ...tasks,
      property(more.note, "Note", "text"),
      run("database.update", {
        id: TASKS,
        pageLayouts: {
          by: P.status,
          layouts: [
            { id: G.House, name: "Todo", match: ["Todo"], pinned: [P.points], hidden: [P.due] },
            { id: G.Boat, name: "Other", match: [], pinned: [], hidden: [] },
          ],
        },
      }),
      paint,
    ],
    start: [
      "Points: 1 <type>",
      "Status: Todo (red) <open>",
      "Paid: ☐ <toggle>",
      "Note: Empty <type>",
      "Due: Jan 5, 2027 <open>",
    ],
    steps: [
      [
        {
          do: "dispatch",
          action: { type: "writeProperty", property: more.note, text: "Call first" },
        },
        [
          "Points: 1 <type>",
          "Status: Todo (red) <open>",
          "Paid: ☐ <toggle>",
          "Note: Call first <type>",
          "Due: Jan 5, 2027 <open>",
        ],
      ],
      [
        { do: "dispatch", action: { type: "pressProperty", property: P.due } },
        undefined,
        ["editProperty Paint Due"],
      ],
      [change("doc.delete", { id: R.paint }), ["(gone)"]],
    ],
  }),
];

// ---

export function readEditProperty({ phase, title, editor }: EditPropertyState): string[] {
  if (!editor) return [`(${phase})`];
  const lines = (): string[] => {
    switch (editor.kind) {
      case "choices":
        return [
          ...editor.choices.flatMap(({ label, color, selected, heading }) => [
            ...(heading ? [`# ${heading}`] : []),
            `${label}${color ? ` (${color})` : ""}${selected ? " ✓" : ""}`,
          ]),
          ...(editor.create ? [`+ ${editor.create}`] : []),
          ...(editor.note ? [`(${editor.note})`] : []),
          ...(editor.other ? [`> ${editor.other}`] : []),
        ];
      case "date":
        return [
          `${editor.from ?? "-"}${editor.ranged ? ` to ${editor.to}, sets the ${editor.end}` : ""}`,
          ...editor.times.map(
            ({ label, text, enabled }) => `${label}: ${text || "-"}${enabled ? "" : " (off)"}`,
          ),
          ...(editor.note ? [`(${editor.note})`] : []),
          ...(editor.ranged === null ? [] : [`End date ${editor.ranged ? "✓" : "☐"}`]),
          ...(editor.canClear ? ["Clear"] : []),
        ];
      case "text":
        return [`"${editor.text}" (${editor.type})`];
      case "none":
        return [`(${editor.note})`];
    }
  };
  return [title, ...lines()];
}

const edit = (action: EditPropertyAction): Step => ({ do: "dispatch", action });
const of = (id: string) => JSON.stringify({ page: R.paint, property: id });
const projects = [
  run("database.create", { workspaceId: WORKSPACE, id: G.Projects, title: "Projects" }),
  run("database.addProperty", {
    databaseId: G.Projects,
    id: G.Active,
    name: "Active",
    type: "checkbox",
  }),
  run("database.createRow", {
    databaseId: G.Projects,
    id: G.House,
    title: "House",
    values: { [G.Active]: true },
  }),
  run("database.createRow", { databaseId: G.Projects, id: G.Boat, title: "Boat" }),
];

export const editPropertyScripts: WrittenScript[] = [
  writtenScript("editProperty", "option", "one option, found, made, taken off and refused", {
    context: local,
    names,
    open: of(P.status),
    seed: [...tasks, paint],
    start: ["Status", "# To do", "Todo (red) ✓", "# Complete", "Done (green)"],
    steps: [
      [
        edit({ type: "search", text: "do " }),
        ["Status", "# To do", "Todo (red) ✓", "# Complete", "Done (green)", "+ Create “do”"],
      ],
      [edit({ type: "search", text: "done" }), ["Status", "# Complete", "Done (green)"]],
      [
        edit({ type: "pickChoice", choice: "Done" }),
        ["Status", "# Complete", "Done (green) ✓"],
        ["close"],
      ],
      [full],
      // It stays, to try again.
      [
        edit({ type: "pickChoice", choice: "Done" }),
        undefined,
        ["toast error Could not change Status: The disk is full"],
      ],
      [release],
      [edit({ type: "search", text: "Waiting" }), ["Status", "+ Create “Waiting”"]],
      [edit({ type: "createChoice" }), ["Status", "# To do", "Waiting (orange) ✓"], ["close"]],
      [
        edit({ type: "pickChoice", choice: "Waiting" }),
        ["Status", "# To do", "Waiting (orange)"],
        ["close"],
      ],
    ],
  }),
  writtenScript("editProperty", "tags", "several options, each tap adding to the one before", {
    context: local,
    names,
    open: of(more.tags),
    seed: [
      ...tasks,
      property(more.tags, "Tags", "multiSelect", {
        options: [
          { name: "wall", color: "blue" },
          { name: "wood", color: "brown" },
        ],
      }),
      paint,
    ],
    start: ["Tags", "wall (blue)", "wood (brown)"],
    steps: [
      [{ do: "hold", what: "writes" }],
      [edit({ type: "pickChoice", choice: "wall" }), ["Tags", "wall (blue) ✓", "wood (brown)"]],
      [edit({ type: "pickChoice", choice: "wood" }), ["Tags", "wall (blue) ✓", "wood (brown) ✓"]],
      [release],
      [edit({ type: "pickChoice", choice: "wall" }), ["Tags", "wall (blue)", "wood (brown) ✓"]],
      [edit({ type: "search", text: "zz" }), ["Tags", "+ Create “zz”"]],
    ],
  }),
  writtenScript("editProperty", "people", "who it is for", {
    context: hosted,
    names,
    open: of(P.owner),
    seed: [...tasks, property(P.owner, "Owner", "person"), paint],
    start: ["Owner", "Ada", "Bo"],
    steps: [
      [edit({ type: "pickChoice", choice: "u2" }), ["Owner", "Ada", "Bo ✓"]],
      [edit({ type: "search", text: "nobody" }), ["Owner", "(Nobody by that name)"]],
    ],
  }),
  writtenScript(
    "editProperty",
    "relation",
    "pages of another collection, those its filter offers first",
    {
      context: local,
      names,
      open: of(G.Project),
      seed: [
        ...projects,
        ...tasks,
        property(G.Project, "Project", "relation", {
          relation: {
            databaseId: G.Projects,
            limit: "one",
            filter: { type: "condition", propertyId: G.Active, op: "eq", value: true },
          },
        }),
        paint,
      ],
      start: ["Project", "House", "> Show all pages"],
      steps: [
        [
          edit({ type: "toggleOther" }),
          ["Project", "House", "Boat", "> Show only the pages offered"],
        ],
        [
          edit({ type: "pickChoice", choice: G.Boat }),
          ["Project", "Boat ✓", "House", "> Show only the pages offered"],
          ["close"],
        ],
        [
          edit({ type: "search", text: "zebra" }),
          ["Project", "(No pages found)", "> Show only the pages offered"],
        ],
      ],
    },
  ),
  writtenScript("editProperty", "date", "a day, a range, whose end follows, and none", {
    context: local,
    names,
    open: of(P.due),
    seed: [...tasks, paint],
    start: ["Due", "2027-01-05", "End date ☐", "Clear"],
    steps: [
      [
        edit({ type: "setRanged", on: true }),
        ["Due", "2027-01-05 to 2027-01-05, sets the end", "End date ✓", "Clear"],
      ],
      [
        edit({ type: "pickDay", day: "2027-01-08" }),
        ["Due", "2027-01-05 to 2027-01-08, sets the start", "End date ✓", "Clear"],
      ],
      [
        edit({ type: "pickDay", day: "2027-01-10" }),
        ["Due", "2027-01-10 to 2027-01-10, sets the end", "End date ✓", "Clear"],
      ],
      [
        edit({ type: "pickEnd", end: "start" }),
        ["Due", "2027-01-10 to 2027-01-10, sets the start", "End date ✓", "Clear"],
      ],
      [edit({ type: "setRanged", on: false }), ["Due", "2027-01-10", "End date ☐", "Clear"]],
      [edit({ type: "pickToday" }), ["Due", "2027-01-05", "End date ☐", "Clear"], ["close"]],
      [edit({ type: "clear" }), ["Due", "-", "End date ☐"], ["close"]],
      [
        edit({ type: "pickDay", day: "2027-02-01" }),
        ["Due", "2027-02-01", "End date ☐", "Clear"],
        ["close"],
      ],
    ],
  }),
  writtenScript("editProperty", "time", "a time as it is typed, and one that is none", {
    context: local,
    names,
    open: of(more.start),
    seed: [...tasks, property(more.start, "Start", "date", { includeTime: true }), paint],
    start: ["Start", "-", "Time: - (off)"],
    steps: [
      [
        edit({ type: "pickDay", day: "2027-01-06" }),
        ["Start", "2027-01-06", "Time: 09:00", "Clear"],
      ],
      [
        edit({ type: "typeTime", end: "start", text: "2 pm" }),
        ["Start", "2027-01-06", "Time: 14:00", "Clear"],
      ],
      [
        edit({ type: "typeTime", end: "start", text: "25:00" }),
        [
          "Start",
          "2027-01-06",
          "Time: 14:00",
          "(Type a time such as 14:30, with the end after the start.)",
          "Clear",
        ],
      ],
      [
        edit({ type: "typeTime", end: "start", text: "8:15" }),
        ["Start", "2027-01-06", "Time: 08:15", "Clear"],
      ],
    ],
  }),
  writtenScript(
    "editProperty",
    "text",
    "a text, written as the sheet closes, and what is not edited",
    {
      context: local,
      names,
      open: of(P.points),
      seed: [...tasks, paint],
      start: ["Points", '"1" (number)'],
      steps: [
        [
          edit({ type: "writeText", text: "many" }),
          undefined,
          ["toast error Not a number: “many” cannot be the Points."],
        ],
        [edit({ type: "writeText", text: "7" }), ["Points", '"7" (number)']],
        [change("database.deleteProperty", { id: P.points }), ["(gone)"]],
      ],
    },
  ),
];
