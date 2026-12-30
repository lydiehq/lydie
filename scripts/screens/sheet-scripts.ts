// The sheets over a collection: its views, a view's options, and the column a card goes to.
import type {
  CollectionViewsState,
  MoveCardState,
  Step,
  ViewOptionsAction,
  ViewOptionsState,
} from "@lydie/contract/screens";

import { context, P, R, TASKS, tasks, V, view } from "./collection-scripts.ts";
import { change, writtenScript } from "./written.ts";
import type { WrittenScript } from "./written.ts";

const names = {};
const full: Step = { do: "fail", what: "writes", message: "The disk is full" };
const does = (action: object): Step => ({ do: "dispatch", action });
const key = (name: string | null) => JSON.stringify(name);
const over = {
  names,
  seed: [
    ...tasks,
    view(V.list, "Checklist", "list", {}),
    view(V.board, "Board", "board", { groupBy: { propertyId: P.status } }),
  ],
};

// ---

const closed = (phase: string, message: string | null) =>
  `(${phase}${message ? `: ${message}` : ""})`;

export const readCollectionViews = ({ phase, message, views }: CollectionViewsState): string[] =>
  phase === "ready"
    ? views.map(({ name, type, selected }) => `${name} (${type})${selected ? " ✓" : ""}`)
    : [closed(phase, message)];

export const collectionViewsScripts: WrittenScript[] = [
  writtenScript("collectionViews", "views", "the views of a collection, and another one opened", {
    ...over,
    context,
    open: TASKS,
    start: ["Table (table) ✓", "Checklist (list)", "Board (board)"],
    steps: [
      [
        does({ type: "pickView", view: V.board }),
        ["Table (table)", "Checklist (list)", "Board (board) ✓"],
        ["close"],
      ],
      [
        change("database.renameView", { id: V.list, name: "To do" }),
        ["Table (table)", "To do (list)", "Board (board) ✓"],
      ],
      // The one that was open is gone, so the first is.
      [change("database.deleteView", { id: V.board }), ["Table (table) ✓", "To do (list)"]],
    ],
  }),
  writtenScript("collectionViews", "gone", "a page that is no collection has none", {
    names,
    seed: [],
    context,
    open: TASKS,
    start: ["(gone: This collection is no longer here)"],
    steps: [],
  }),
];

// ---

export const readMoveCard = ({ phase, message, groups }: MoveCardState): string[] =>
  phase === "ready"
    ? groups.map(
        ({ label, color, selected }) =>
          `${label}${color ? ` (${color})` : ""}${selected ? " ✓" : ""}`,
      )
    : [closed(phase, message)];

const card = JSON.stringify({
  collection: TASKS,
  view: V.board,
  card: R.paint,
  from: key("Todo"),
});
const COLUMNS = ["Todo (red) ✓", "Doing (blue)", "Done (green)"];

export const moveCardScripts: WrittenScript[] = [
  writtenScript("moveCard", "move", "to another column, the same one, and where it is refused", {
    ...over,
    context,
    open: card,
    start: COLUMNS,
    steps: [
      [does({ type: "pickGroup", group: key("Todo") }), undefined, ["close"]],
      [full],
      // It stays, to pick another place.
      [
        does({ type: "pickGroup", group: key("Done") }),
        undefined,
        ["toast error Could not move the page: The disk is full"],
      ],
      [{ do: "release" }],
      [{ do: "hold", what: "writes" }],
      [does({ type: "pickGroup", group: key("Done") })],
      // A second tap while the first is on its way.
      [does({ type: "pickGroup", group: key("Doing") })],
      [{ do: "release" }, undefined, ["toast success Moved to Done [Undo 1]", "close"]],
    ],
  }),
  writtenScript("moveCard", "undo", "back in its column, also a while later", {
    ...over,
    context,
    open: card,
    start: COLUMNS,
    steps: [
      [
        does({ type: "pickGroup", group: key("Done") }),
        undefined,
        ["toast success Moved to Done [Undo 1]", "close"],
      ],
      // The toast goes and nothing happens. A screen reader's stays longer, so its button still does it.
      [{ do: "wait", ms: 6000 }],
      [does({ type: "undoStep", step: "1" })],
      [does({ type: "undoStep", step: "1" })],
    ],
  }),
  writtenScript("moveCard", "undo-refused", "a card someone else has moved on stays there", {
    ...over,
    context,
    open: card,
    start: COLUMNS,
    steps: [
      [
        does({ type: "pickGroup", group: key("Done") }),
        undefined,
        ["toast success Moved to Done [Undo 1]", "close"],
      ],
      [
        change("database.setValues", {
          databaseId: TASKS,
          rowIds: [R.paint],
          set: { [P.status]: "Doing" },
        }),
      ],
      [
        does({ type: "undoStep", step: "1" }),
        undefined,
        ["toast error Could not undo: A value was changed again since."],
      ],
    ],
  }),
];

// ---

export function readViewOptions({
  phase,
  title,
  canGoBack,
  page,
  edited,
}: ViewOptionsState): string[] {
  const mark = (on: boolean) => (on ? " ✓" : "");
  const arranged = (entries: ArrangedEntries) =>
    entries.map(
      ({ label, shown, canToggle, canMoveUp, canMoveDown }) =>
        `[${shown ? "x" : " "}${canToggle ? "" : "!"}] ${label}${canMoveUp ? " ↑" : ""}${canMoveDown ? " ↓" : ""}`,
    );
  const lines = (): string[] => {
    switch (page?.kind) {
      case "all":
        return [
          ...page.filters.map(({ label, editable }) => `? ${label}${editable ? "" : " (fixed)"}`),
          ...(page.canAddFilter ? ["+ filter"] : []),
          ...(page.filterNote ? [`(${page.filterNote})`] : []),
          ...page.sorts.map(({ label }) => `^ ${label}`),
          "+ sort",
          ...(page.properties ? [`> ${page.properties}`] : []),
          ...(page.grouping ? [`> ${page.grouping}`] : []),
        ];
      case "properties":
        return page.properties.map(({ name }) => name);
      case "columns":
        return arranged(page.columns);
      case "grouping":
        return [
          `# ${page.heading}`,
          ...(page.nothing ? [`${page.nothing.label}${mark(page.nothing.selected)}`] : []),
          ...page.properties.map(({ name, selected }) => `${name}${mark(selected)}`),
          ...(page.buckets.length > 0
            ? [`each ${page.buckets.map((b) => `${b.label}${mark(b.selected)}`).join(", ")}`]
            : []),
          ...(page.directions.length > 0
            ? [page.directions.map((d) => `${d.label}${mark(d.selected)}`).join(", ")]
            : []),
          ...(page.hidesEmpty === null ? [] : [`Hide empty groups${mark(page.hidesEmpty)}`]),
          ...(page.groups.length > 0 ? [`# ${page.groupsHeading}`] : []),
          ...arranged(page.groups),
        ];
      case "property":
        return [
          ...(page.canSort
            ? [
                `Sort ascending${mark(page.sorted === "asc")}, descending${mark(page.sorted === "desc")}`,
              ]
            : []),
          ...(page.filter ? [`? ${page.filter}`] : []),
        ];
      case "condition": {
        const { operators, value, canRemove } = page;
        return [
          operators.map(({ label, selected }) => `${label}${mark(selected)}`).join(", "),
          ...(value.kind === "text" ? [`"${value.text}"${value.number ? " (number)" : ""}`] : []),
          ...(value.kind === "choices"
            ? [
                ...value.choices.map(({ label, selected }) => `${label}${mark(selected)}`),
                ...(value.day ? [`day ${value.day.selected ?? "-"}`] : []),
              ]
            : []),
          ...(canRemove ? ["- remove"] : []),
        ];
      }
      default:
        return [];
    }
  };
  return [
    `${canGoBack ? "< " : ""}${title}${phase === "ready" ? "" : ` (${phase})`}`,
    ...lines(),
    ...(edited
      ? [
          `Only you see these changes:${edited.canSave ? (edited.saving ? " saving," : " save,") : ""} reset`,
        ]
      : []),
  ];
}
type ArrangedEntries = Extract<
  NonNullable<ViewOptionsState["page"]>,
  { kind: "columns" }
>["columns"];

const act = (action: ViewOptionsAction): Step => does(action);
const of = (viewId: string, property?: string) =>
  JSON.stringify({ collection: TASKS, view: viewId, ...(property ? { property } : {}) });
const MINE = "Only you see these changes: save, reset";
const plain = (...lines: string[]) => [
  "View options",
  "+ filter",
  "+ sort",
  ...lines,
  "> Properties, 4 shown",
  "> Group",
];
const choices = (operator: string, ...lines: string[]) => [
  "< Status",
  ["is", "is not", "is empty", "is not empty"]
    .map((op) => (op === operator ? `${op} ✓` : op))
    .join(", "),
  ...lines,
];

const EVERY = ["[x] Todo ↓", "[x] Doing ↑ ↓", "[x] Done ↑", "[ ] No Status"];

export const viewOptionsScripts: WrittenScript[] = [
  writtenScript(
    "viewOptions",
    "filter",
    "a filter made, changed, emptied, made again and removed",
    {
      ...over,
      context,
      open: of(V.table),
      start: plain(),
      steps: [
        [act({ type: "addFilter" }), ["< Filter by", "Name", "Status", "Due", "Points", "Paid"]],
        // No condition yet: it would hide every page.
        [act({ type: "pickProperty", property: P.status }), choices("is", "Todo", "Doing", "Done")],
        [
          act({ type: "pickValue", value: key("Todo") }),
          [...choices("is", "Todo ✓", "Doing", "Done"), "- remove", MINE],
        ],
        [
          act({ type: "goBack" }),
          [
            "View options",
            "? Status is Todo",
            "+ filter",
            "+ sort",
            "> Properties, 4 shown",
            "> Group",
            MINE,
          ],
        ],
        [
          act({ type: "addFilter" }),
          ["< Filter by", "Name", "Status", "Due", "Points", "Paid", MINE],
        ],
        [
          act({ type: "pickProperty", property: P.points }),
          ["< Points", numbers("is"), '"" (number)', MINE],
        ],
        [
          act({ type: "pickOperator", operator: "gt" }),
          ["< Points", numbers(">"), '"" (number)', MINE],
        ],
        // The field is the shell's: it keeps what is typed.
        [
          act({ type: "typeValue", text: "1" }),
          ["< Points", numbers(">"), '"" (number)', "- remove", MINE],
        ],
        [act({ type: "goBack" }), both("Status is Todo", "Points > 1")],
        [
          act({ type: "openFilter", index: 0 }),
          [...choices("is", "Todo ✓", "Doing", "Done"), "- remove", MINE],
        ],
        // Emptied, it is no filter, and the other one stands. Filled again, it is beside that, not in its place.
        [
          act({ type: "pickValue", value: key("Todo") }),
          [...choices("is", "Todo", "Doing", "Done"), MINE],
        ],
        [
          act({ type: "pickValue", value: key("Doing") }),
          [...choices("is", "Todo", "Doing ✓", "Done"), "- remove", MINE],
        ],
        [act({ type: "goBack" }), both("Status is Doing", "Points > 1")],
        [
          act({ type: "openFilter", index: 1 }),
          ["< Points", numbers(">"), '"1" (number)', "- remove", MINE],
        ],
        [
          act({ type: "pickOperator", operator: "isEmpty" }),
          ["< Points", numbers("is empty"), "- remove", MINE],
        ],
        [
          act({ type: "removeCondition" }),
          [
            "View options",
            "? Status is Doing",
            "+ filter",
            "+ sort",
            "> Properties, 4 shown",
            "> Group",
            MINE,
          ],
        ],
        [act({ type: "removeFilter", index: 0 }), plain()],
      ],
    },
  ),
  writtenScript("viewOptions", "values", "days, people and boxes to compare with", {
    ...over,
    context: { ...context, names: { u1: "Ada", u2: "Bo" } },
    open: of(V.table),
    seed: [
      ...over.seed,
      {
        operation: "database.addProperty",
        input: { databaseId: TASKS, id: P.owner, name: "Owner", type: "person" },
      },
    ],
    start: ["View options", "+ filter", "+ sort", "> Properties, 5 shown", "> Group"],
    steps: [
      [
        act({ type: "addFilter" }),
        ["< Filter by", "Name", "Status", "Due", "Points", "Paid", "Owner"],
      ],
      [act({ type: "pickProperty", property: P.due }), days(null, "-")],
      [
        act({ type: "pickDay", day: "2027-01-08" }),
        [...days(null, "2027-01-08"), "- remove", MINE],
      ],
      [
        act({ type: "pickValue", value: JSON.stringify({ relative: "today" }) }),
        [...days("Today", "-"), "- remove", MINE],
      ],
      [
        act({ type: "goBack" }),
        [
          "View options",
          "? Due is on today",
          "+ filter",
          "+ sort",
          "> Properties, 5 shown",
          "> Group",
          MINE,
        ],
      ],
      [
        act({ type: "addFilter" }),
        ["< Filter by", "Name", "Status", "Due", "Points", "Paid", "Owner", MINE],
      ],
      [act({ type: "pickProperty", property: P.owner }), ["< Owner", people(), "Me", "Bo", MINE]],
      [
        act({ type: "pickValue", value: JSON.stringify({ me: true }) }),
        ["< Owner", people(), "Me ✓", "Bo", "- remove", MINE],
      ],
    ],
  }),
  writtenScript("viewOptions", "sort", "sorts added, turned round and taken out, and reset", {
    ...over,
    context,
    open: of(V.table),
    start: plain(),
    steps: [
      [act({ type: "addSort" }), ["< Sort by", "Name", "Status", "Due", "Points", "Paid"]],
      [act({ type: "pickProperty", property: P.points }), sorted("Points, ascending")],
      [act({ type: "turnSort", property: P.points }), sorted("Points, descending")],
      [act({ type: "addSort" }), ["< Sort by", "Name", "Status", "Due", "Paid", MINE]],
      [
        act({ type: "pickProperty", property: P.due }),
        sorted("Points, descending", "Due, ascending"),
      ],
      [act({ type: "removeSort", property: P.points }), sorted("Due, ascending")],
      [act({ type: "resetView" }), plain()],
    ],
  }),
  writtenScript("viewOptions", "property", "from the head of a column: its sort and its filter", {
    ...over,
    context,
    open: of(V.table, P.points),
    start: ["Points", "Sort ascending, descending", "? Filter"],
    steps: [
      [
        act({ type: "sortProperty", direction: "desc" }),
        ["Points", "Sort ascending, descending ✓", "? Filter", MINE],
      ],
      [
        act({ type: "sortProperty", direction: "desc" }),
        ["Points", "Sort ascending, descending", "? Filter"],
      ],
      [act({ type: "filterProperty" }), ["< Points", numbers("is"), '"" (number)']],
      [
        act({ type: "typeValue", text: "2" }),
        ["< Points", numbers("is"), '"" (number)', "- remove", MINE],
      ],
      [act({ type: "goBack" }), ["Points", "Sort ascending, descending", "? Points is 2", MINE]],
      [
        act({ type: "filterProperty" }),
        ["< Points", numbers("is"), '"2" (number)', "- remove", MINE],
      ],
    ],
  }),
  writtenScript("viewOptions", "columns", "which properties show, and in which order", {
    ...over,
    context,
    open: of(V.table),
    start: plain(),
    steps: [
      [
        act({ type: "openColumns" }),
        [
          "< Properties",
          "[x!] Name",
          "[x] Status ↓",
          "[x] Due ↑ ↓",
          "[x] Points ↑ ↓",
          "[x] Paid ↑",
        ],
      ],
      [
        act({ type: "showColumn", property: P.due, shown: false }),
        [
          "< Properties",
          "[x!] Name",
          "[x] Status ↓",
          "[ ] Due ↑ ↓",
          "[x] Points ↑ ↓",
          "[x] Paid ↑",
          MINE,
        ],
      ],
      [
        act({ type: "stepColumn", property: P.paid, by: "up" }),
        [
          "< Properties",
          "[x!] Name",
          "[x] Status ↓",
          "[ ] Due ↑ ↓",
          "[x] Paid ↑ ↓",
          "[x] Points ↑",
          MINE,
        ],
      ],
      // Nothing stands over the title.
      [act({ type: "stepColumn", property: P.status, by: "up" })],
      // Dragged: before another one, or to the end.
      [
        act({ type: "placeColumn", property: P.points, before: P.status }),
        [
          "< Properties",
          "[x!] Name",
          "[x] Points ↓",
          "[x] Status ↑ ↓",
          "[ ] Due ↑ ↓",
          "[x] Paid ↑",
          MINE,
        ],
      ],
      [
        act({ type: "placeColumn", property: P.points }),
        [
          "< Properties",
          "[x!] Name",
          "[x] Status ↓",
          "[ ] Due ↑ ↓",
          "[x] Paid ↑ ↓",
          "[x] Points ↑",
          MINE,
        ],
      ],
      // Over the title is as high as it goes: right under it.
      [
        act({ type: "placeColumn", property: P.paid, before: P.title }),
        [
          "< Properties",
          "[x!] Name",
          "[x] Paid ↓",
          "[x] Status ↑ ↓",
          "[ ] Due ↑ ↓",
          "[x] Points ↑",
          MINE,
        ],
      ],
      [act({ type: "placeColumn", property: P.title })],
      [
        act({ type: "goBack" }),
        ["View options", "+ filter", "+ sort", "> Properties, 3 shown", "> Group", MINE],
      ],
    ],
  }),
  writtenScript("viewOptions", "grouping", "groups by a property, their order, and by month", {
    ...over,
    context,
    open: of(V.table),
    start: plain(),
    steps: [
      [
        act({ type: "openGrouping" }),
        ["< Group", "# Group by", "Nothing ✓", "Status", "Due", "Points", "Paid"],
      ],
      [act({ type: "groupBy", property: P.status }), byStatus("Ascending ✓, Descending", EVERY)],
      [
        act({ type: "pickDirection", direction: "desc" }),
        byStatus("Ascending, Descending ✓", [
          "[x] Done ↓",
          "[x] Doing ↑ ↓",
          "[x] Todo ↑",
          "[ ] No Status",
        ]),
      ],
      [
        act({ type: "stepGroup", group: key("Todo"), by: "up" }),
        byStatus("Ascending, Descending", [
          "[x] Done ↓",
          "[x] Todo ↑ ↓",
          "[x] Doing ↑",
          "[ ] No Status",
        ]),
      ],
      [
        act({ type: "placeGroup", group: key("Doing"), before: key("Done") }),
        byStatus("Ascending, Descending", [
          "[x] Doing ↓",
          "[x] Done ↑ ↓",
          "[x] Todo ↑",
          "[ ] No Status",
        ]),
      ],
      // Among the hidden ones is after those that show.
      [
        act({ type: "placeGroup", group: key("Doing"), before: key(null) }),
        byStatus("Ascending, Descending", [
          "[x] Done ↓",
          "[x] Todo ↑ ↓",
          "[x] Doing ↑",
          "[ ] No Status",
        ]),
      ],
      [act({ type: "placeGroup", group: key(null), before: key("Done") })],
      [
        act({ type: "showGroup", group: key("Done"), shown: false }),
        byStatus("Ascending, Descending", [
          "[x] Todo ↓",
          "[x] Doing ↑",
          "[ ] Done",
          "[ ] No Status",
        ]),
      ],
      [
        act({ type: "groupBy", property: P.due }),
        [
          "< Group",
          "# Group by",
          "Nothing",
          "Status",
          "Due ✓",
          "Points",
          "Paid",
          "each Day, Week, Month ✓, Year",
          "Ascending ✓, Descending",
          "Hide empty groups",
          "# Groups",
          "[x!] 2027-01",
          "[ ] No Due",
          MINE,
        ],
      ],
      [
        act({ type: "pickBucket", bucket: "day" }),
        [
          "< Group",
          "# Group by",
          "Nothing",
          "Status",
          "Due ✓",
          "Points",
          "Paid",
          "each Day ✓, Week, Month, Year",
          "Ascending ✓, Descending",
          "Hide empty groups",
          "# Groups",
          "[x] 2027-01-04 ↓",
          "[x] 2027-01-05 ↑ ↓",
          "[x] 2027-01-06 ↑",
          "[ ] No Due",
          MINE,
        ],
      ],
      [
        act({ type: "groupBy" }),
        ["< Group", "# Group by", "Nothing ✓", "Status", "Due", "Points", "Paid"],
      ],
    ],
  }),
  writtenScript("viewOptions", "board", "a board always has columns", {
    ...over,
    context,
    open: of(V.board),
    start: ["View options", "+ filter", "+ sort", "> Properties, 4 shown", "> Grouped by Status"],
    steps: [
      [
        act({ type: "openGrouping" }),
        [
          "< Group",
          "# Columns by",
          "Status ✓",
          "Due",
          "Points",
          "Paid",
          "Ascending ✓, Descending",
          "Hide empty groups",
          "# Columns",
          ...EVERY,
        ],
      ],
      [
        act({ type: "toggleEmpty" }),
        [
          "< Group",
          "# Columns by",
          "Status ✓",
          "Due",
          "Points",
          "Paid",
          "Ascending ✓, Descending",
          "Hide empty groups ✓",
          "# Columns",
          ...EVERY,
          MINE,
        ],
      ],
    ],
  }),
  writtenScript(
    "viewOptions",
    "save",
    "saved for everyone, refused, and by someone who may only read",
    {
      ...over,
      context,
      open: of(V.table),
      start: plain(),
      steps: [
        [act({ type: "addSort" }), ["< Sort by", "Name", "Status", "Due", "Points", "Paid"]],
        [act({ type: "pickProperty", property: P.points }), sorted("Points, ascending")],
        [full],
        [
          act({ type: "saveView" }),
          undefined,
          ["toast error Could not save the view: The disk is full"],
        ],
        [{ do: "release" }],
        [
          { do: "context", set: { canEdit: false } },
          [...sorted("Points, ascending").slice(0, -1), "Only you see these changes: reset"],
        ],
        [act({ type: "saveView" })],
        [{ do: "context", set: { canEdit: true } }, sorted("Points, ascending")],
        [{ do: "hold", what: "writes" }],
        [
          act({ type: "saveView" }),
          [
            ...sorted("Points, ascending").slice(0, -1),
            "Only you see these changes: saving, reset",
          ],
        ],
        [{ do: "release" }, sorted("Points, ascending").slice(0, -1)],
      ],
    },
  ),
  writtenScript("viewOptions", "advanced", "what a desktop nested stays, as one entry", {
    ...over,
    context,
    open: of(V.list),
    seed: [
      ...tasks,
      view(V.list, "Checklist", "list", {
        filter: {
          type: "group",
          combinator: "and",
          children: [
            {
              type: "group",
              combinator: "or",
              children: [
                { type: "condition", propertyId: P.status, op: "eq", value: "Todo" },
                { type: "condition", propertyId: P.paid, op: "eq", value: true },
              ],
            },
          ],
        },
      }),
    ],
    start: [
      "View options",
      "? Advanced filter, 2 rules (fixed)",
      "+ filter",
      "+ sort",
      "> Properties, 4 shown",
      "> Group",
    ],
    steps: [
      [act({ type: "openFilter", index: 0 })],
      [
        act({ type: "removeFilter", index: 0 }),
        ["View options", "+ filter", "+ sort", "> Properties, 4 shown", "> Group", MINE],
      ],
    ],
  }),
];

function numbers(operator: string): string {
  return ["is", "is not", ">", "<", "≥", "≤", "is empty", "is not empty"]
    .map((op) => (op === operator ? `${op} ✓` : op))
    .join(", ");
}
function people(): string {
  return "contains ✓, does not contain, is empty, is not empty";
}
function days(relative: string | null, day: string): string[] {
  return [
    "< Due",
    "is on ✓, is before, is after, is on or before, is on or after, is empty, is not empty",
    ...[
      "Today",
      "Tomorrow",
      "Yesterday",
      "One week ago",
      "One week from now",
      "One month ago",
      "One month from now",
    ].map((label) => (label === relative ? `${label} ✓` : label)),
    `day ${day}`,
  ];
}
function both(...filters: string[]): string[] {
  return [
    "View options",
    ...filters.map((each) => `? ${each}`),
    "+ filter",
    "+ sort",
    "> Properties, 4 shown",
    "> Group",
    MINE,
  ];
}
function sorted(...sorts: string[]): string[] {
  return [
    "View options",
    "+ filter",
    ...sorts.map((each) => `^ ${each}`),
    "+ sort",
    "> Properties, 4 shown",
    "> Group",
    MINE,
  ];
}
function byStatus(directions: string, groups: string[]): string[] {
  return [
    "< Group",
    "# Group by",
    "Nothing",
    "Status ✓",
    "Due",
    "Points",
    "Paid",
    directions,
    "Hide empty groups",
    "# Groups",
    ...groups,
    MINE,
  ];
}
