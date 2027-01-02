import { z } from "zod";

import { ClipRules } from "../capture.ts";
import { ActorRef, PropertyValue, SortKey, Timestamp, Uuid, WorkspaceId } from "../entities.ts";
import { NO_KEY } from "../own-value.ts";

// Notion-style databases. A database is a document whose children are its rows; every row is an
// ordinary document whose `properties` hold the row's values (its frontmatter in a folder). The
// schema (properties) and the views live in three synced tables: `databases` (one row per database
// document, id = document id), `database_properties` and `database_views`. In a folder they are
// the database's `.base` file (see `base.ts`).

export const PROPERTY_TYPES = [
  "title",
  "text",
  "number",
  "select",
  "multiSelect",
  "status",
  "date",
  "checkbox",
  "url",
  "email",
  "phone",
  "person",
  "files",
  "relation",
  "rollup",
  "formula",
  "uniqueId",
  "createdTime",
  "updatedTime",
  "createdBy",
  "updatedBy",
  // Not a value: a button that runs actions on its page (config.button).
  "button",
] as const;

export const PropertyType = z.enum(PROPERTY_TYPES).meta({ id: "PropertyType" });
export type PropertyType = z.infer<typeof PropertyType>;

// Types whose value is stored in the row's properties under the property's `key`. The others are
// computed: the title and the created/updated columns come from the document, rollups and formulas
// are evaluated.
export const STORED_TYPES: readonly PropertyType[] = [
  "text",
  "number",
  "select",
  "multiSelect",
  "status",
  "date",
  "checkbox",
  "url",
  "email",
  "phone",
  "person",
  "files",
  "relation",
  "uniqueId",
];

export function isStoredType(type: PropertyType): boolean {
  return STORED_TYPES.includes(type);
}

// Types whose stored value is a list of strings.
export const LIST_TYPES: readonly PropertyType[] = ["multiSelect", "person", "files", "relation"];

export const COLORS = [
  "default",
  "gray",
  "brown",
  "orange",
  "yellow",
  "green",
  "blue",
  "purple",
  "pink",
  "red",
] as const;
export const Color = z.enum(COLORS).meta({ id: "Color" });
export type Color = z.infer<typeof Color>;

export const StatusGroup = z.enum(["todo", "inProgress", "complete"]).meta({ id: "StatusGroup" });
export type StatusGroup = z.infer<typeof StatusGroup>;

// Rows store the option's name (readable in frontmatter); the id keeps an option's identity in the
// schema across renames, which rewrite the rows that use it.
// A name an option had, and when it got another: what was written before then under it is this option.
export const FormerName = z
  .object({ name: z.string().min(1).max(200), until: Timestamp })
  .meta({ id: "FormerName" });
export type FormerName = z.infer<typeof FormerName>;
export const MAX_FORMER_NAMES = 20;

export const SelectOption = z
  .object({
    id: Uuid,
    name: z.string().trim().min(1).max(200),
    color: Color.default("default"),
    // Status options only.
    group: StatusGroup.optional(),
    formerNames: z
      .array(FormerName)
      .optional()
      .describe("Names it had before, kept by Lydie: a list without them does not remove them."),
  })
  .meta({ id: "SelectOption" });
export type SelectOption = z.infer<typeof SelectOption>;

export const AddedOptions = z
  .array(z.object({ propertyId: Uuid, property: z.string(), option: z.string() }))
  .optional()
  .describe("Options added for names no option had; absent without any.");

export const NUMBER_FORMATS = ["number", "integer", "commas", "percent", "currency"] as const;
export const NumberFormat = z.enum(NUMBER_FORMATS);

export const ROLLUP_FUNCTIONS = [
  "showOriginal",
  "showUnique",
  "count",
  "countValues",
  "countUnique",
  "countEmpty",
  "countNotEmpty",
  "percentEmpty",
  "percentNotEmpty",
  "sum",
  "average",
  "median",
  "min",
  "max",
  "range",
  "earliest",
  "latest",
  "checked",
  "unchecked",
  "percentChecked",
  "percentUnchecked",
] as const;
export const RollupFunction = z.enum(ROLLUP_FUNCTIONS).meta({ id: "RollupFunction" });
export type RollupFunction = z.infer<typeof RollupFunction>;

export const FILTER_OPS = [
  "eq",
  "neq",
  "contains",
  "notContains",
  "startsWith",
  "endsWith",
  "lt",
  "lte",
  "gt",
  "gte",
  "between",
  "in",
  "notIn",
  "isEmpty",
  "isNotEmpty",
] as const;
export const FilterOp = z.enum(FILTER_OPS).meta({ id: "FilterOp" });
export type FilterOp = z.infer<typeof FilterOp>;

// `today` and `now` plus an offset, e.g. { relative: "today", amount: -7, unit: "day" }. Written to
// .base files as `today() - "7d"`.
export const RelativeDate = z
  .strictObject({
    relative: z.enum(["today", "now"]),
    amount: z.number().int().optional(),
    unit: z.enum(["minute", "hour", "day", "week", "month", "year"]).optional(),
  })
  .meta({ id: "RelativeDate" });
export type RelativeDate = z.infer<typeof RelativeDate>;

// The signed-in user (person and createdBy/updatedBy filters).
export const MeValue = z.strictObject({ me: z.literal(true) }).meta({ id: "MeValue" });

export const FilterScalar = z.union([z.string(), z.number(), z.boolean(), RelativeDate, MeValue]);
export type FilterScalar = z.infer<typeof FilterScalar>;
export const FilterValue = z.union([FilterScalar, z.array(FilterScalar), z.null()]);
export type FilterValue = z.infer<typeof FilterValue>;

// Where a filter, sort, group or column names a property. Stored configs hold ids; inputs also take
// the property's frontmatter key or name, which the runtime resolves to the id before storing.
export const PropertyReference = z.string().min(1).max(200).meta({
  id: "PropertyRef",
  description: "A property's id, frontmatter key or name (case-insensitive).",
});

export type FilterCondition = {
  type: "condition";
  propertyId: string;
  op: FilterOp;
  value?: FilterValue | undefined;
};
// A Bases expression Lydie does not model as a condition (kept verbatim, evaluated as an
// expression).
export type FilterExpression = { type: "expression"; expression: string };
export type FilterGroup = {
  type: "group";
  // "not": none of the children (Obsidian's `not`).
  combinator: "and" | "or" | "not";
  children: FilterNode[];
};
export type FilterNode = FilterCondition | FilterExpression | FilterGroup;

// Filters appear in inputs and outputs, so their schemas are strict and have no defaults: the
// input and output JSON Schemas are then identical and can be shared (named) in OpenAPI/MCP.
export const FilterConditionSchema = z
  .strictObject({
    type: z.literal("condition"),
    propertyId: PropertyReference,
    op: FilterOp,
    value: FilterValue.optional(),
  })
  .meta({ id: "FilterCondition" });
export const FilterExpressionSchema = z
  .strictObject({
    type: z.literal("expression"),
    expression: z.string().min(1),
  })
  .meta({ id: "FilterExpression" });

// Groups nest at most two levels below the root group, as in Notion; a fixed depth keeps the JSON
// Schema free of cycles for MCP and OpenAPI.
function filterLevel(depth: number): z.ZodType<FilterNode> {
  const leaf = z.discriminatedUnion("type", [FilterConditionSchema, FilterExpressionSchema]);
  if (depth === 0) return leaf as z.ZodType<FilterNode>;
  return z.discriminatedUnion("type", [
    FilterConditionSchema,
    FilterExpressionSchema,
    z.strictObject({
      type: z.literal("group"),
      combinator: z.enum(["and", "or", "not"]),
      children: z.array(filterLevel(depth - 1)),
    }),
  ]) as z.ZodType<FilterNode>;
}
export const FilterNode: z.ZodType<FilterNode> = filterLevel(3).meta({ id: "FilterNode" });

export const RelationConfig = z
  .object({
    databaseId: Uuid.describe("The database whose rows this relation points at."),
    twoWay: z.boolean().default(false),
    reversePropertyId: Uuid.nullable()
      .default(null)
      .describe("The synced property on the other database (two-way relations)."),
    limit: z.enum(["one", "many"]).default("many"),
    // Which pages of the other database the picker offers ("only active projects"), over that
    // database's properties. Choices only: values already set stay, and writes are not checked.
    filter: FilterNode.nullable()
      .optional()
      .describe(
        "Limits the pages offered when picking a value: a filter over the related database's properties.",
      ),
  })
  .meta({ id: "RelationConfig" });
export type RelationConfig = z.infer<typeof RelationConfig>;

export const RollupConfig = z
  .object({
    relationPropertyId: Uuid,
    targetPropertyId: Uuid.describe("A property of the related database."),
    function: RollupFunction,
  })
  .meta({ id: "RollupConfig" });
export type RollupConfig = z.infer<typeof RollupConfig>;

// Automations and buttons
//
// Rules a collection keeps: when a page is added or a value changes (automations), or when a
// button is pressed, do these actions. An action is carried out as the operations it stands for
// (`database.setValues`, `database.createRow`), inside the operation that triggered it: one undo
// step, attributed to the same actor. Inputs name properties by id, key or name; stored configs
// hold ids. Strict and without defaults (but `enabled`), so the JSON Schemas stay small and flat.

// What an action writes into a property: a value as it is, or one worked out when it runs.
export const AutomationValue = z
  .union([
    PropertyValue,
    z.strictObject({ now: z.literal(true) }).describe("The date and time it runs."),
    z
      .strictObject({
        today: z.literal(true),
        amount: z.number().int().min(-10_000).max(10_000).optional(),
        unit: z.enum(["day", "week", "month", "year"]).optional(),
      })
      .describe("The day it runs, plus amount units (default day)."),
    z.strictObject({ me: z.literal(true) }).describe("Who made the change (an agent's person)."),
    z
      .strictObject({ copy: PropertyReference })
      .describe("The value of this property on the page that set it off."),
    z.strictObject({ add: z.number() }).describe("Numbers: the current value plus this."),
  ])
  .meta({ id: "AutomationValue" });
export type AutomationValue = z.infer<typeof AutomationValue>;

const AutomationValues = z.record(PropertyReference, AutomationValue);

export const AutomationAction = z
  .discriminatedUnion("type", [
    z.strictObject({
      type: z.literal("setValues"),
      on: z
        .union([z.literal("page"), z.strictObject({ relationPropertyId: PropertyReference })])
        .optional()
        .describe("The page itself (default), or every page it links to through a relation."),
      values: AutomationValues.describe("Properties of the pages written to; null clears."),
    }),
    z.strictObject({
      type: z.literal("addPage"),
      databaseId: Uuid.describe("The collection the page is added to (this one or another)."),
      title: z
        .string()
        .max(500)
        .optional()
        .describe('The new page\'s title; "{Property}" puts in a value of the page.'),
      values: AutomationValues.optional(),
      linkBack: PropertyReference.optional().describe(
        "A relation of the new page's collection set to the page that set it off.",
      ),
    }),
  ])
  .meta({ id: "AutomationAction" });
export type AutomationAction = z.infer<typeof AutomationAction>;

export const AutomationTrigger = z
  .discriminatedUnion("type", [
    z.strictObject({ type: z.literal("pageAdded") }),
    z.strictObject({
      type: z.literal("valueChanged"),
      propertyId: PropertyReference,
      to: z
        .strictObject({ op: FilterOp, value: FilterValue.optional() })
        .optional()
        .describe("Only when the new value matches, as a filter condition would."),
    }),
  ])
  .meta({ id: "AutomationTrigger" });
export type AutomationTrigger = z.infer<typeof AutomationTrigger>;

export const MAX_AUTOMATIONS = 50;
export const MAX_AUTOMATION_ACTIONS = 10;

export const Automation = z
  .object({
    id: Uuid,
    name: z.string().trim().min(1).max(200),
    enabled: z.boolean().default(true),
    trigger: AutomationTrigger,
    actions: z.array(AutomationAction).min(1).max(MAX_AUTOMATION_ACTIONS),
  })
  .meta({ id: "Automation" });
export type Automation = z.infer<typeof Automation>;
export type AutomationInput = z.input<typeof Automation>;

// A button property: pressing it on a page runs the actions on that page (database.pressButton).
export const ButtonConfig = z
  .object({
    label: z.string().trim().max(100).optional().describe("Default: the property's name."),
    actions: z.array(AutomationAction).max(MAX_AUTOMATION_ACTIONS),
  })
  .meta({ id: "ButtonConfig" });
export type ButtonConfig = z.infer<typeof ButtonConfig>;

// "" means no prefix (the runtime drops it).
export const UniqueIdPrefix = z
  .string()
  .trim()
  .max(16)
  .regex(/^(?:[A-Za-z][A-Za-z0-9]*)?$/, "Letters and digits, starting with a letter");

// One object for every type; the runtime checks which fields a type uses.
export const PropertyConfig = z
  .object({
    options: z.array(SelectOption).optional().describe("select, multiSelect, status"),
    numberFormat: NumberFormat.optional(),
    decimals: z.number().int().min(0).max(10).optional(),
    currency: z.string().length(3).optional().describe("ISO 4217 code, with numberFormat currency"),
    includeTime: z.boolean().optional().describe("date: values carry a time"),
    range: z.boolean().optional().describe("date: values may carry an end (start/end)"),
    relation: RelationConfig.optional(),
    rollup: RollupConfig.optional(),
    expression: z.string().optional().describe("formula: an Obsidian Bases expression"),
    prefix: UniqueIdPrefix.optional().describe(
      'uniqueId: shown before the number ("LYD" → LYD-12)',
    ),
    button: ButtonConfig.optional().describe("button: its label and actions"),
    // Keys of the property's entry in a .base file that Lydie does not use, kept for round trips.
    extra: z.record(z.string(), z.unknown()).optional(),
  })
  .meta({ id: "PropertyConfig" });
export type PropertyConfig = z.infer<typeof PropertyConfig>;

const OPTIONS =
  "select, multiSelect, status: all of them, in order. Another name for an option's id renames it, " +
  "in rows and filters too; without an id, the name says which option it is.";
const OptionSpec = SelectOption.extend({ id: Uuid.optional() });

// What operations accept: option ids may be left out (the handler mints and records them).
export const PropertyConfigInput = PropertyConfig.extend({
  options: z.array(OptionSpec).optional().describe(OPTIONS),
}).meta({ id: "PropertyConfigSpec" });
export type PropertyConfigInput = z.input<typeof PropertyConfigInput>;

// What the agent-sized schema change takes: a button's actions are set in the app (or with
// database.updateProperty), which keeps the MCP tool list small.
export const PropertyConfigAgentInput = PropertyConfigInput.omit({ button: true })
  .extend({
    options: z
      .array(OptionSpec.omit({ formerNames: true }))
      .optional()
      .describe(OPTIONS),
  })
  .meta({
    id: "PropertyConfigAgentSpec",
  });

// Frontmatter keys may not be empty or start with "file." / "formula." (Bases namespaces).
export const PropertyKeyName = z
  .string()
  .trim()
  .min(1)
  .max(128)
  .refine((k) => !/^(file|formula|note|this)\./.test(k), "Reserved prefix");
// Of a property to be: one there already is read whatever it is called.
export const NewPropertyKey = PropertyKeyName.refine(
  (key) => key !== NO_KEY,
  `A property cannot have the key "${NO_KEY}"`,
);

export const DatabaseProperty = z
  .object({
    id: Uuid,
    workspaceId: WorkspaceId,
    databaseId: Uuid,
    name: z.string().trim().min(1).max(200).describe("Display name (Bases displayName)."),
    type: PropertyType,
    key: PropertyKeyName.describe(
      "Stored types: the frontmatter key holding the value. Formulas, rollups, createdBy and " +
        "updatedBy: the formula name in the .base file. Unused for title and created/updated time.",
    ),
    config: PropertyConfig,
    sortKey: SortKey,
    createdAt: Timestamp,
    updatedAt: Timestamp,
    deletedAt: Timestamp.nullable(),
    createdBy: ActorRef.nullable().optional(),
    updatedBy: ActorRef.nullable().optional(),
  })
  .meta({ id: "DatabaseProperty" });
export type DatabaseProperty = z.infer<typeof DatabaseProperty>;

export const VIEW_TYPES = ["table", "board", "list", "calendar", "chart"] as const;
export const ViewType = z.enum(VIEW_TYPES).meta({ id: "ViewType" });
export type ViewType = z.infer<typeof ViewType>;

/**
 * A stored view's type. One Lydie no longer has (gallery, removed in Nov 2026) opens as a table;
 * the view keeps its name, filters and sorts.
 */
export function viewTypeOf(value: unknown): ViewType {
  const parsed = ViewType.safeParse(value);
  return parsed.success ? parsed.data : "table";
}

export const Sort = z.object({
  propertyId: PropertyReference,
  direction: z.enum(["asc", "desc"]).default("asc"),
});
export type Sort = z.infer<typeof Sort>;

export const DateBucket = z.enum(["day", "week", "month", "year"]);
export type DateBucket = z.infer<typeof DateBucket>;

// A group key is the value as a string (option name, date bucket, "true"/"false", the number as
// written), or null for "no value".
export const GroupKey = z.string().nullable();
export type GroupKey = z.infer<typeof GroupKey>;

export const GroupBy = z
  .object({
    propertyId: PropertyReference,
    direction: z.enum(["asc", "desc"]).default("asc"),
    // Bases `groupOrder`: when set, only these groups are shown, in this order (null = no value).
    order: z.array(GroupKey).optional(),
    hideEmpty: z.boolean().optional().describe("Hide groups with no rows (board columns)."),
    dateBucket: DateBucket.optional().describe("Date grouping; default month."),
    collapsed: z.array(GroupKey).optional(),
  })
  .meta({ id: "GroupBy" });
export type GroupBy = z.infer<typeof GroupBy>;

export const ViewColumn = z
  .object({
    propertyId: PropertyReference,
    visible: z.boolean().default(true),
    width: z.number().int().min(20).max(2000).optional(),
  })
  .meta({ id: "ViewColumn" });
export type ViewColumn = z.infer<typeof ViewColumn>;

export const SUMMARY_FUNCTIONS = [
  "Average",
  "Min",
  "Max",
  "Sum",
  "Range",
  "Median",
  "Stddev",
  "Earliest",
  "Latest",
  "Checked",
  "Unchecked",
  "Empty",
  "Filled",
  "Unique",
] as const;

export const CHART_KINDS = ["bar", "line", "donut", "number", "heatmap"] as const;
export const ChartKind = z.enum(CHART_KINDS).meta({ id: "ChartKind" });
export type ChartKind = z.infer<typeof ChartKind>;

// What a chart measures per group (or, for a number, over every page): how many pages, a number
// property's sum/average/min/max, or how many pages have a checkbox checked.
export const CHART_MEASURES = ["count", "sum", "average", "min", "max", "checked"] as const;
export const ChartMeasure = z.enum(CHART_MEASURES).meta({ id: "ChartMeasure" });
export type ChartMeasure = z.infer<typeof ChartMeasure>;

// A chart view draws the view's pages instead of listing them. Bar, line and donut have one mark
// per group of the view's grouping; a heatmap has one cell per day of a date property; a number is
// one figure over every page.
export const ChartSettings = z
  .object({
    kind: ChartKind.optional().describe("Default: bar"),
    measure: ChartMeasure.optional().describe("Default: count"),
    measurePropertyId: PropertyReference.optional().describe(
      "The number (sum, average, min, max) or checkbox (checked) property measured",
    ),
    datePropertyId: PropertyReference.optional().describe(
      "heatmap: the date property placing pages; default the first date property",
    ),
    weeks: z.number().int().min(4).max(106).optional().describe("heatmap: weeks shown, default 26"),
    goal: z.number().optional().describe("number: drawn as a progress bar toward it"),
    cumulative: z.boolean().optional().describe("line: a running total"),
    color: Color.optional().describe("One colour for every mark; default the options' colours"),
  })
  .meta({ id: "ChartSettings" });
export type ChartSettings = z.infer<typeof ChartSettings>;

// Views no longer draw images. The `cover` settings stay: without them a save would drop them from the
// `.base` files people have, which other apps and earlier versions read.
export const ViewLayout = z
  .object({
    rowHeight: z.enum(["short", "medium", "tall", "extra"]).optional().describe("table"),
    wrapCells: z.boolean().optional().describe("table"),
    cardSize: z.number().int().min(50).max(1000).optional().describe("board: px"),
    cover: z
      .union([
        z.object({ type: z.literal("property"), propertyId: PropertyReference }),
        z.object({ type: z.literal("pageContent") }),
      ])
      .nullable()
      .optional()
      .describe("An image for cards: kept, not shown"),
    coverFit: z.enum(["cover", "contain"]).optional().describe("Kept, not shown"),
    coverStyle: z.enum(["flat", "book", "cassette"]).optional().describe("Kept, not shown"),
    coverAspectRatio: z.number().min(0.1).max(10).optional().describe("Kept, not shown"),
    markers: z.enum(["bullet", "number", "none"]).optional().describe("list"),
    calendarPropertyId: PropertyReference.optional().describe(
      "calendar: the date property placing rows",
    ),
    calendarMode: z.enum(["month", "week"]).optional(),
    showWeekends: z.boolean().optional(),
    colorColumns: z.boolean().optional().describe("board"),
    chart: ChartSettings.optional().describe("chart"),
  })
  .meta({ id: "ViewLayout" });
export type ViewLayout = z.infer<typeof ViewLayout>;

export const ViewConfig = z
  .object({
    filter: FilterNode.nullable().default(null),
    sorts: z.array(Sort).default([]),
    groupBy: GroupBy.nullable().default(null),
    subGroupBy: GroupBy.nullable().default(null).describe("Board swimlanes."),
    // Column order and visibility. Properties missing here are shown after the listed ones.
    columns: z.array(ViewColumn).default([]),
    limit: z.number().int().min(1).nullable().default(null),
    summaries: z
      .record(PropertyReference, z.string())
      .default({})
      .describe("propertyId → summary name"),
    layout: ViewLayout.default({}),
    // Keys of the view in a .base file that Lydie does not use, kept for round trips.
    extra: z.record(z.string(), z.unknown()).default({}),
  })
  .meta({ id: "ViewConfig" });
export type ViewConfig = z.infer<typeof ViewConfig>;
export type ViewConfigInput = z.input<typeof ViewConfig>;

// Some of a view's settings, merged into its config (updates, ad-hoc queries). Not
// `ViewConfig.partial()`: in Zod 4 that keeps the defaults, so every field left out would be reset
// (LYD-249). Keep the keys in step with ViewConfig (a test checks).
export const ViewConfigPatch = z
  .object({
    filter: FilterNode.nullable().optional(),
    sorts: z.array(Sort).optional(),
    groupBy: GroupBy.nullable().optional(),
    subGroupBy: GroupBy.nullable().optional().describe("Board swimlanes."),
    columns: z.array(ViewColumn).optional(),
    limit: z.number().int().min(1).nullable().optional(),
    summaries: z
      .record(PropertyReference, z.string())
      .optional()
      .describe("propertyId → summary name"),
    layout: ViewLayout.optional(),
    extra: z.record(z.string(), z.unknown()).optional(),
  })
  .meta({ id: "ViewConfigPatch" });
export type ViewConfigPatch = z.infer<typeof ViewConfigPatch>;

export const DatabaseView = z
  .object({
    id: Uuid,
    workspaceId: WorkspaceId,
    databaseId: Uuid,
    name: z.string().trim().min(1).max(200),
    type: ViewType,
    config: ViewConfig,
    sortKey: SortKey,
    createdAt: Timestamp,
    updatedAt: Timestamp,
    deletedAt: Timestamp.nullable(),
    createdBy: ActorRef.nullable().optional(),
    updatedBy: ActorRef.nullable().optional(),
  })
  .meta({ id: "DatabaseView" });
export type DatabaseView = z.infer<typeof DatabaseView>;

// Where a database's rows come from besides being written here: a connector (a feed such as a
// Letterboxd diary, or a lookup such as Open Library) and its settings. The connector is a client
// feature; the contract only stores which one and its settings (`.base`: `lydie.source`). Settings
// are kept with the database (in the folder, synced), so they never hold secrets.
export const DatabaseSource = z
  .object({
    connector: z
      .string()
      .regex(/^[a-z0-9][a-z0-9-]{0,63}$/)
      .describe('The connector\'s id, e.g. "letterboxd" or "open-library".'),
    settings: z
      .record(z.string().min(1).max(64), z.string().max(2000))
      .refine((s) => Object.keys(s).length <= 20, "At most 20 settings")
      .default({})
      .describe("The connector's settings, e.g. { username }. Never secrets."),
  })
  .meta({ id: "DatabaseSource" });
export type DatabaseSource = z.infer<typeof DatabaseSource>;

// A plugin that shows this database through a page of its own (Tasks, Clips) and finds it again by
// this, never by its title (`.base`: `lydie.owner`). `roles` name the properties the plugin reads,
// by id, so they can be renamed; those are the ones that cannot be deleted or change type while
// the database is owned (LYD-712).
export const DatabaseOwner = z
  .object({
    plugin: z
      .string()
      .regex(/^[a-z0-9][a-z0-9-]{0,63}$/)
      .describe('The plugin\'s id, e.g. "tasks".'),
    key: z
      .string()
      .regex(/^[a-z0-9][a-z0-9-]{0,63}$/)
      .describe("Which of the plugin's databases this is; a plugin may own several."),
    roles: z
      .record(z.string().regex(/^[a-z][A-Za-z0-9]{0,63}$/), Uuid)
      .refine((r) => Object.keys(r).length <= 40, "At most 40 roles")
      .default({})
      .describe("What the plugin reads, by role: { due: <property id>, … }."),
    hidden: z
      .boolean()
      .default(true)
      .describe("Left out of the page tree where the plugin is on. Its pages stay findable."),
  })
  .meta({ id: "DatabaseOwner" });
export type DatabaseOwner = z.infer<typeof DatabaseOwner>;

// The role a property has for the database's owner, if any.
export function ownerRoleOf(
  owner: DatabaseOwner | null | undefined,
  propertyId: string,
): string | null {
  for (const [role, id] of Object.entries(owner?.roles ?? {})) if (id === propertyId) return role;
  return null;
}

// How a page of the database lays out its properties (LYD-488): some pinned in a compact row at
// the top that stays when the properties are collapsed, some hidden behind "more", the rest in
// order. Pages of different kinds (a bug, a feature) get different layouts by the value of one
// select or status property (`PageLayouts.by`), so the kind is an ordinary value in the file.
export const PageLayout = z
  .object({
    id: Uuid,
    name: z.string().trim().min(1).max(200),
    match: z
      .array(z.string())
      .default([])
      .describe(
        "Option names of the `by` property that pick this layout. Empty: the layout for pages no other layout matches.",
      ),
    pinned: z.array(PropertyReference).default([]).describe("Shown first, in a compact row."),
    hidden: z.array(PropertyReference).default([]).describe('Shown only after "more".'),
  })
  .meta({ id: "PageLayout" });
export type PageLayout = z.infer<typeof PageLayout>;

export const PageLayouts = z
  .object({
    by: PropertyReference.nullable()
      .default(null)
      .describe(
        "The select or status property whose value picks a page's layout; null: the first.",
      ),
    layouts: z.array(PageLayout).max(20).default([]),
  })
  .meta({ id: "PageLayouts" });
export type PageLayouts = z.infer<typeof PageLayouts>;

// The layout a page uses: the first whose `match` has the page's `by` value (any of them for a
// list), else the first with no `match`, else the first. null when the database has none.
export function pageLayoutOf(
  layouts: PageLayouts | null | undefined,
  value: unknown,
): PageLayout | null {
  const all = layouts?.layouts ?? [];
  if (all.length === 0) return null;
  if (layouts?.by) {
    const values = (Array.isArray(value) ? value : [value]).filter(
      (v): v is string => typeof v === "string" && v !== "",
    );
    const matched = all.find((l) => l.match.some((m) => values.includes(m)));
    if (matched) return matched;
  }
  return all.find((l) => l.match.length === 0) ?? all[0]!;
}

export const DatabaseConfig = z
  .object({
    // Absent: every property shown, in order.
    pageLayouts: PageLayouts.optional(),
    // Absent: none. Run in order, by the runtime, inside the operation that set them off.
    automations: z.array(Automation).max(MAX_AUTOMATIONS).optional(),
    // Filter applied to every view (Bases top-level `filters`, minus the folder membership).
    filter: FilterNode.nullable().default(null),
    // The connector rows are synced from, if any.
    source: DatabaseSource.nullable().default(null),
    // Absent: an ordinary database.
    owner: DatabaseOwner.optional(),
    // Documents new rows can be created from (their properties and body are copied).
    templateIds: z.array(Uuid).default([]),
    // The template the app's "New" uses (one of templateIds). Absent: a blank page. API and MCP
    // createRow calls do not apply it; they pass templateId themselves.
    defaultTemplateId: Uuid.optional(),
    // The types of web clip that land here instead of the inbox (inbox.capture). Absent: none.
    // When two collections take a type, the older one gets it.
    clips: ClipRules.optional(),
    // Top-level .base keys Lydie does not use (and `properties:` entries for unknown refs).
    extra: z.record(z.string(), z.unknown()).default({}),
  })
  .meta({ id: "DatabaseConfig" });
export type DatabaseConfig = z.infer<typeof DatabaseConfig>;

// id = the database document's id. Deleting it (database.delete) turns the database back into a
// page; the rows stay as its child pages and the definitions stay for database.restore.
export const Database = z
  .object({
    id: Uuid,
    workspaceId: WorkspaceId,
    config: DatabaseConfig,
    createdAt: Timestamp,
    updatedAt: Timestamp,
    deletedAt: Timestamp.nullable(),
    createdBy: ActorRef.nullable().optional(),
    updatedBy: ActorRef.nullable().optional(),
  })
  .meta({ id: "Database" });
export type Database = z.infer<typeof Database>;

export const DatabaseDefinition = z
  .object({
    database: Database,
    // Live properties and views, in order.
    properties: z.array(DatabaseProperty),
    views: z.array(DatabaseView),
  })
  .meta({ id: "DatabaseDefinition" });
export type DatabaseDefinition = z.infer<typeof DatabaseDefinition>;

// What `database.setDefinition` takes (what `fromBase` returns): the schema and views without
// timestamps. Items with an id that exists are updated, others are created, and live ones missing
// here are deleted.
export const PropertyInput = z.object({
  id: Uuid,
  name: z.string().trim().min(1).max(200),
  type: PropertyType,
  key: PropertyKeyName,
  config: PropertyConfig.default({}),
});
export type PropertyInput = z.infer<typeof PropertyInput>;

export const ViewInput = z.object({
  id: Uuid,
  name: z.string().trim().min(1).max(200),
  type: ViewType,
  config: ViewConfig,
});
export type ViewInput = z.infer<typeof ViewInput>;

export const DefinitionInput = z.object({
  config: DatabaseConfig,
  properties: z.array(PropertyInput),
  views: z.array(ViewInput),
});
export type DefinitionInput = z.infer<typeof DefinitionInput>;

// A cell of a computed column for one row: relation targets with titles, rollup and formula
// results. Stored values are read from `row.properties[property.key]`.
export const RelatedRow = z.object({ id: Uuid, title: z.string() }).meta({ id: "RelatedRow" });
export type RelatedRow = z.infer<typeof RelatedRow>;

export const ViewRow = z
  .object({
    id: Uuid,
    title: z.string(),
    sortKey: SortKey,
    properties: z.record(z.string(), z.unknown()),
    createdAt: Timestamp,
    updatedAt: Timestamp,
    createdBy: ActorRef.nullable(),
    updatedBy: ActorRef.nullable(),
    group: GroupKey.describe("The row's group (null: no value or not grouped)."),
    subGroup: GroupKey,
    // propertyId → value, for relation (RelatedRow[]), rollup and formula properties in the view.
    computed: z.record(z.string(), z.unknown()),
  })
  .meta({ id: "ViewRow" });
export type ViewRow = z.infer<typeof ViewRow>;

// propertyId → the value of the view's summary of that column (config.summaries). Only summaries a
// backend computes are present (see engineSummarizes); a reader computes any other from the rows.
export const ViewSummaries = z
  .record(z.string(), z.union([z.number(), z.string(), z.null()]))
  .meta({ id: "ViewSummaries" });
export type ViewSummaries = z.infer<typeof ViewSummaries>;

export const ViewGroup = z
  .object({
    key: GroupKey,
    subKey: GroupKey.describe("Set for sub-groups (board swimlanes); null otherwise."),
    label: z
      .string()
      .optional()
      .describe("What to show for `key` where it is an id: a page's title or a person's name."),
    subLabel: z.string().optional().describe("The same for `subKey`."),
    count: z.number().int().min(0),
    // Position of the group's first row in the full ordered result.
    start: z.number().int().min(0),
    summaries: ViewSummaries.optional().describe(
      "The view's summaries over this group's pages, when asked for and the view is not sub-grouped.",
    ),
  })
  .meta({ id: "ViewGroup" });
export type ViewGroup = z.infer<typeof ViewGroup>;

export const ViewResult = z
  .object({
    total: z.number().int().min(0),
    offset: z.number().int().min(0),
    rows: z.array(ViewRow),
    groups: z.array(ViewGroup),
    summaries: ViewSummaries.optional().describe(
      "The view's summaries (config.summaries) over all its pages, each page once. Absent when " +
        "the backend does not compute them; a summary missing from it was not computed.",
    ),
    hasMore: z
      .boolean()
      .optional()
      .describe("Rows remain after this window (database.query sets it)."),
  })
  .meta({ id: "ViewResult" });
export type ViewResult = z.infer<typeof ViewResult>;

// Which rows of the ordered result to return. With `group` (and `subGroup`), only that group's
// rows count for offset/limit (one board column). With `range`, only rows whose date (or date
// range) overlaps [start, end) (calendar). Counts always cover the whole filtered result.
export const ViewWindow = z.object({
  offset: z.number().int().min(0).default(0),
  limit: z.number().int().min(0).max(1000).default(100),
  group: GroupKey.optional(),
  subGroup: GroupKey.optional(),
  range: z
    .object({
      propertyId: PropertyReference.optional().describe("Default: the view's calendar property."),
      start: z.string().describe("Inclusive, YYYY-MM-DD"),
      end: z.string().describe("Exclusive, YYYY-MM-DD"),
    })
    .optional(),
});
export type ViewWindow = z.infer<typeof ViewWindow>;
export type ViewWindowInput = z.input<typeof ViewWindow>;
