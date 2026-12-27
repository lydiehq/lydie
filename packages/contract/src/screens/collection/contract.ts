// The collection screen: what it shows (State), what a person can do (Action) and what the shell does
// for it (Effect). Rules for schemas are in ../README.md; `bun run screens` writes the Swift, Kotlin
// and JSON Schema forms of these.
import { z } from "zod";

import {
  Color,
  FilterNode,
  GroupBy,
  PropertyType,
  Sort,
  ViewColumn,
  ViewType,
} from "../../database/index.ts";
import type { ScreenContract } from "../screen.ts";

// Null and left out are the same thing: Swift and Kotlin leave a null out when they write one.
const maybe = <T extends z.ZodType>(schema: T) => schema.nullable().default(null);

const named = <T extends z.ZodType>(id: string, schema: T): T => schema.meta({ id }) as T;

// Loading and Empty say that there is nothing to draw; a view that has pages is Ready, also while it
// is read again.
const Phase = named("CollectionPhase", z.enum(["loading", "ready", "empty", "failed"]));

const status = {
  phase: Phase,
  message: maybe(z.string()).describe("What to say in place of the pages: empty and failed."),
};

export const CollectionValue = named(
  "CollectionValue",
  z.object({
    key: z.string(),
    text: z.string(),
    color: maybe(Color).describe("An option, drawn as a chip of this colour."),
    page: z.boolean().describe("A linked page, drawn as a chip without a colour."),
  }),
);

const page = {
  id: z.string(),
  title: z.string(),
  icon: maybe(z.string()).describe("As the page has it: an emoji, or `set:name:color`."),
};

export const CollectionRow = named(
  "CollectionRow",
  z.object({
    ...page,
    position: z.int().describe("Its place among all pages of the view, from 0."),
    checked: z.boolean().describe("Its box, when the view has one in front (`check`)."),
    values: z.array(CollectionValue),
  }),
);

export const CollectionCell = named(
  "CollectionCell",
  z.object({
    id: z.string().describe("The column's."),
    values: z.array(CollectionValue),
    checked: z.boolean(),
    busy: z.boolean().describe("A button that is running."),
  }),
);

export const CollectionTableRow = named(
  "CollectionTableRow",
  z.object({
    ...page,
    position: z.int(),
    cells: z.array(CollectionCell).describe("One per column, in their order."),
  }),
);

export const CollectionColumn = named(
  "CollectionColumn",
  z.object({
    id: z.string().describe("The property's."),
    name: z.string(),
    type: PropertyType,
    width: maybe(z.number()).describe("As someone set it on a desktop."),
    sorted: maybe(z.enum(["asc", "desc"]).meta({ id: "CollectionDirection" })),
    press: named("CollectionPress", z.enum(["toggle", "edit", "run", "open"])).describe(
      "What a tap on one of its cells does.",
    ),
    button: maybe(z.string()).describe("What the button in its cells says."),
    enabled: z.boolean().describe("Whether that button can be pressed."),
  }),
);

// The heading of a group. The pages under it are at `start` up to `start + count`.
export const CollectionSection = named(
  "CollectionSection",
  z.object({
    id: z.string(),
    label: z.string(),
    color: maybe(Color),
    count: z.int(),
    start: z.int(),
    collapsed: z.boolean(),
  }),
);

export const CollectionCheck = named(
  "CollectionCheck",
  z.object({ id: z.string().describe("The property's."), name: z.string() }),
);

// The pages of a list or a table: headings and rows in one column. `rows` has those near the screen;
// where one is missing, draw a placeholder.
const listed = {
  ...status,
  grouped: z.boolean(),
  total: z.int().describe("Pages in the view, in all groups."),
  sections: z.array(CollectionSection).describe("Groups that have pages, in order."),
  canAddToSection: z.boolean(),
  canAdd: z.boolean().describe("Whether a new page is offered under the last row."),
};

export const CollectionCard = named(
  "CollectionCard",
  z.object({
    ...page,
    lines: z.array(
      named("CollectionLine", z.object({ id: z.string(), values: z.array(CollectionValue) })),
    ),
    image: maybe(z.string()).describe("An attachment's id or an address, from a property."),
  }),
);

export const CollectionBoardColumn = named(
  "CollectionBoardColumn",
  z.object({
    id: z.string(),
    label: z.string(),
    color: maybe(Color),
    tinted: z.boolean().describe("Whether the column itself has that colour."),
    count: z.int(),
    phase: named("CollectionColumnPhase", z.enum(["unread", "loading", "ready"])).describe(
      "Unread until it comes near the screen (`showColumns`).",
    ),
    cards: z.array(CollectionCard),
    more: z.int().describe("Cards that `showMore` would bring, 0 when there are none."),
  }),
);

export const CollectionDay = named(
  "CollectionDay",
  z.object({
    id: z.string().describe("YYYY-MM-DD."),
    label: z.string(),
    count: z.int(),
    today: z.boolean(),
    outside: z.boolean().describe("Of the month before or after."),
  }),
);

const Mark = named(
  "CollectionMark",
  z.object({
    key: maybe(z.string()),
    label: z.string(),
    value: z.number(),
    text: z.string(),
    color: Color,
  }),
);

export const CollectionChart = named(
  "CollectionChart",
  z.discriminatedUnion("kind", [
    z.object({ kind: z.literal("hint"), text: z.string() }),
    z.object({
      kind: z.literal("number"),
      text: z.string(),
      caption: z.string(),
      goal: maybe(
        named(
          "CollectionGoal",
          z.object({ text: z.string(), share: z.number().describe("From 0 to 1.") }),
        ),
      ),
    }),
    z.object({ kind: z.literal("bars"), marks: z.array(Mark) }),
    z.object({ kind: z.literal("columns"), marks: z.array(Mark) }),
    z.object({
      kind: z.literal("line"),
      marks: z.array(Mark),
      color: Color,
      fromZero: z.boolean(),
    }),
    z.object({ kind: z.literal("donut"), marks: z.array(Mark), total: z.string() }),
    z.object({
      kind: z.literal("heatmap"),
      days: z.array(named("CollectionHeat", z.object({ id: z.string(), value: z.number() }))),
      today: z.string(),
      weeks: z.int(),
      color: Color,
      unit: z.string(),
    }),
  ]),
);

export const CollectionBody = named(
  "CollectionBody",
  z.discriminatedUnion("kind", [
    z.object({ kind: z.literal("none") }),
    z.object({
      kind: z.literal("list"),
      ...listed,
      check: maybe(CollectionCheck),
      hasValues: z.boolean().describe("Whether rows have a second line."),
      rows: z.array(CollectionRow),
    }),
    z.object({
      kind: z.literal("table"),
      ...listed,
      titleName: z.string(),
      titleWidth: z.number(),
      columns: z.array(CollectionColumn).describe("Beside the title, which stands first."),
      rows: z.array(CollectionTableRow),
    }),
    z.object({
      kind: z.literal("board"),
      ...status,
      canMove: z.boolean().describe("Whether cards can be dragged and columns take new pages."),
      ordered: z.boolean().describe("Whether cards stand where they are put; else the sorts say."),
      groupName: z.string(),
      lineCount: z.int().describe("Properties a card can show, for a placeholder's height."),
      cover: maybe(
        named(
          "CollectionCover",
          z.object({
            fromText: z
              .boolean()
              .describe("The first image in the page's text, which the shell finds; else `image`."),
            whole: z.boolean().describe("Shown whole; else it fills its place."),
            height: z.number(),
          }),
        ),
      ),
      columns: z.array(CollectionBoardColumn),
    }),
    z.object({
      kind: z.literal("calendar"),
      ...status,
      mode: named("CollectionCalendarMode", z.enum(["month", "week"])),
      weekends: z.boolean(),
      base: z.string().describe("The day `period` counts from: today, when the view opened."),
      period: z.int().describe("The month or week on screen."),
      title: z.string(),
      days: z.array(CollectionDay).describe("Of that period, in weeks."),
      today: z.string(),
      selected: z.string(),
      selectedLabel: z.string(),
      canAdd: z.boolean(),
      check: maybe(CollectionCheck),
      hasValues: z.boolean(),
      rows: z.array(CollectionRow).describe("The pages of the selected day."),
    }),
    z.object({
      kind: z.literal("chart"),
      ...status,
      chart: maybe(CollectionChart),
      isNumber: z.boolean().describe("For a placeholder's height."),
    }),
  ]),
);

export const CollectionState = named(
  "CollectionState",
  z.object({
    // `gone`: the page is no collection, or no longer here.
    phase: named("CollectionScreenPhase", z.enum(["loading", "ready", "gone", "failed"])),
    message: maybe(z.string()),
    record: z.boolean().describe("Its pages are rows of a sheet, without text."),
    views: z.array(
      named("CollectionViewName", z.object({ id: z.string(), name: z.string(), type: ViewType })),
    ),
    view: maybe(z.string()).describe("The one that is open."),
    edited: z.boolean().describe("Shown as this person changed it: offers a reset."),
    canSave: z.boolean().describe("Whether they may save that for everyone."),
    narrowing: z.array(z.string()).describe("Each sort and filter in words."),
    search: z.string(),
    canAdd: z.boolean(),
    templates: z
      .array(
        named(
          "CollectionTemplate",
          z.object({ id: z.string(), name: z.string(), isDefault: z.boolean() }),
        ),
      )
      .describe("What a new page can start from, the empty page (`blank`) with them."),
    body: CollectionBody,
  }),
);
export type CollectionState = z.output<typeof CollectionState>;
export type CollectionBody = z.output<typeof CollectionBody>;
export type BodyOf<K extends CollectionBody["kind"]> = Extract<CollectionBody, { kind: K }>;
export type CollectionRow = z.output<typeof CollectionRow>;
export type CollectionTableRow = z.output<typeof CollectionTableRow>;
export type CollectionCell = z.output<typeof CollectionCell>;
export type CollectionColumn = z.output<typeof CollectionColumn>;
export type CollectionSection = z.output<typeof CollectionSection>;
export type CollectionCard = z.output<typeof CollectionCard>;
export type CollectionBoardColumn = z.output<typeof CollectionBoardColumn>;
export type CollectionCheck = z.output<typeof CollectionCheck>;
export type CollectionCover = NonNullable<BodyOf<"board">["cover"]>;
export type CollectionValue = z.output<typeof CollectionValue>;
export type CollectionDay = z.output<typeof CollectionDay>;
export type CollectionChart = z.output<typeof CollectionChart>;

// What a new page starts from, when it is not a template: `newPage`.
export const BLANK = "blank";

const act = <T extends string, S extends z.ZodRawShape>(type: T, shape: S) =>
  z.object({ type: z.literal(type), ...shape });

export const CollectionAction = named(
  "CollectionAction",
  z.discriminatedUnion("type", [
    act("openView", { view: z.string() }),
    act("showViews", {}),
    act("showOptions", { property: maybe(z.string()).describe("From the head of its column.") }),
    act("search", { text: z.string() }),

    act("setFilter", { filter: maybe(FilterNode) }),
    act("setSorts", { sorts: z.array(Sort.meta({ id: "Sort" })) }),
    act("setGrouping", { groupBy: maybe(GroupBy) }),
    act("setColumns", { columns: z.array(ViewColumn) }),
    act("resetView", {}),
    act("saveView", {}),

    // The items [start, end) of a list or a table are on screen: headings and rows as they are drawn,
    // the rows of a closed section left out.
    act("showItems", { start: z.int(), end: z.int() }),
    act("showColumns", { last: z.int().describe("The last column on screen, from 0.") }),
    act("showCards", { ids: z.array(z.string()).describe("Cards on screen, the nearest first.") }),
    act("showMore", { column: z.string() }),
    act("toggleSection", { section: z.string() }),

    act("pressPage", { page: z.string().describe("A finger is on it, which may open it.") }),
    act("openPage", { page: z.string() }),
    act("pressCell", {
      page: z.string(),
      property: z.string().describe("A column's, or the box in front of a list's rows."),
    }),
    act("newPage", {
      section: maybe(z.string()).describe("A section or a column."),
      template: maybe(z.string()).describe("Of `templates`; null: the collection's default."),
    }),

    act("dropCard", {
      card: z.string(),
      from: z.string(),
      to: z.string(),
      index: z.int().describe("Its place among that column's other cards."),
    }),
    act("moveCard", { card: z.string(), from: z.string(), to: z.string() }),
    act("chooseColumn", { card: z.string(), from: z.string() }),

    act("showPeriod", { period: z.int() }),
    act("pickDay", { day: z.string() }),
    act("newPageOnDay", {}),
  ]),
);
type Written = z.input<typeof CollectionAction>;
export type CollectionAction =
  | Exclude<Written, { type: "setFilter" }>
  // A filter's schema does not say what it takes.
  | { type: "setFilter"; filter?: FilterNode | null };

export const CollectionEffect = named(
  "CollectionEffect",
  z.discriminatedUnion("type", [
    act("openPage", { page: z.string(), isNew: z.boolean() }),
    act("preparePage", { page: z.string().describe("It may be opened next: read it ahead.") }),
    act("editValue", { page: z.string(), property: z.string() }),
    act("showViews", {}),
    act("showOptions", { view: z.string(), property: maybe(z.string()) }),
    act("chooseColumn", { view: z.string(), card: z.string(), from: z.string() }),
    act("scrollToPeriod", {
      period: z.int().describe("The shell scrolls there and says `showPeriod` as it arrives."),
    }),
    act("haptic", { style: named("HapticStyle", z.enum(["selection"])) }),
    act("toast", {
      style: named("ToastStyle", z.enum(["info", "error"])),
      message: z.string(),
      detail: maybe(z.string()),
    }),
  ]),
);
export type CollectionEffect = z.output<typeof CollectionEffect>;

export const collectionContract = {
  name: "collection",
  version: 1,
  state: CollectionState,
  action: CollectionAction,
  effect: CollectionEffect,
} satisfies ScreenContract<z.ZodType, z.ZodType, z.ZodType>;
