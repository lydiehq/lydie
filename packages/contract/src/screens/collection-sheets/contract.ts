// The sheets over a collection: its views, what one view shows and in which order, and the column a card
// goes to. Each is a screen of its own. What is changed here is the person's own until it is saved.
import { z } from "zod";

import { Color, PropertyType, ViewType } from "../../database/index.ts";
import { act, maybe, named, SheetPhase, StepBy, toast, undoStep } from "../schema.ts";
import type { ScreenContract } from "../screen.ts";

export const CollectionViewsState = named(
  "CollectionViewsState",
  z.object({
    phase: SheetPhase,
    message: maybe(z.string()).describe("Why there is nothing: gone and failed."),
    views: z.array(
      named(
        "CollectionViewsEntry",
        z.object({ id: z.string(), name: z.string(), type: ViewType, selected: z.boolean() }),
      ),
    ),
  }),
);
export type CollectionViewsState = z.output<typeof CollectionViewsState>;

export const CollectionViewsAction = named(
  "CollectionViewsAction",
  z.discriminatedUnion("type", [act("pickView", { view: z.string() })]),
);
export type CollectionViewsAction = z.input<typeof CollectionViewsAction>;

export const CollectionViewsEffect = named(
  "CollectionViewsEffect",
  z.discriminatedUnion("type", [act("close", {})]),
);
export type CollectionViewsEffect = z.output<typeof CollectionViewsEffect>;

export const collectionViewsContract = {
  name: "collectionViews",
  version: 1,
  state: CollectionViewsState,
  action: CollectionViewsAction,
  effect: CollectionViewsEffect,
} satisfies ScreenContract<z.ZodType, z.ZodType, z.ZodType>;

export const MoveCardState = named(
  "MoveCardState",
  z.object({
    phase: SheetPhase,
    message: maybe(z.string()).describe("Why there is nothing: gone and failed."),
    groups: z.array(
      named(
        "MoveCardGroup",
        z.object({
          id: z.string(),
          label: z.string(),
          color: maybe(Color).describe("An option, drawn as a chip of this colour."),
          selected: z.boolean().describe("The card is in it."),
        }),
      ),
    ),
  }),
);
export type MoveCardState = z.output<typeof MoveCardState>;

export const MoveCardAction = named(
  "MoveCardAction",
  z.discriminatedUnion("type", [act("pickGroup", { group: z.string() }), undoStep]),
);
export type MoveCardAction = z.input<typeof MoveCardAction>;

export const MoveCardEffect = named(
  "MoveCardEffect",
  z.discriminatedUnion("type", [
    act("close", {}).describe("It is moved, or is there already. A refused move stays."),
    toast,
  ]),
);
export type MoveCardEffect = z.output<typeof MoveCardEffect>;

export const moveCardContract = {
  name: "moveCard",
  version: 1,
  state: MoveCardState,
  action: MoveCardAction,
  effect: MoveCardEffect,
} satisfies ScreenContract<z.ZodType, z.ZodType, z.ZodType>;

const property = { id: z.string(), name: z.string(), type: PropertyType };
const Direction = named("ViewOptionsDirection", z.enum(["asc", "desc"]));
const Bucket = named("ViewOptionsBucket", z.enum(["day", "week", "month", "year"]));

export const ViewOptionsArranged = named(
  "ViewOptionsArranged",
  z.object({
    id: z.string(),
    label: z.string(),
    type: maybe(PropertyType).describe("Of a property; a group has none."),
    shown: z.boolean(),
    canToggle: z.boolean(),
    canMoveUp: z.boolean(),
    canMoveDown: z.boolean(),
  }),
);
export type ViewOptionsArranged = z.output<typeof ViewOptionsArranged>;

export const ViewOptionsValue = named(
  "ViewOptionsValue",
  z.discriminatedUnion("kind", [
    // "Is empty" compares with nothing.
    z.object({ kind: z.literal("none") }),
    z.object({
      kind: z.literal("choices"),
      choices: z.array(
        named(
          "ViewOptionsChoice",
          z.object({
            id: z.string(),
            label: z.string(),
            color: maybe(Color),
            selected: z.boolean(),
          }),
        ),
      ),
      day: maybe(
        named("ViewOptionsDay", z.object({ selected: maybe(z.string()), today: z.string() })),
      ).describe("A calendar under the choices, to pick another day from (`pickDay`)."),
    }),
    z.object({
      kind: z.literal("text"),
      text: z.string().describe("What the field says as it opens; the shell keeps what is typed."),
      number: z.boolean(),
      label: z.string(),
      placeholder: z.string(),
    }),
  ]),
);

export const ViewOptionsPage = named(
  "ViewOptionsPage",
  z.discriminatedUnion("kind", [
    z.object({
      kind: z.literal("all"),
      filters: z.array(
        named(
          "ViewOptionsFilter",
          z.object({
            index: z.int().describe("Its place: nothing else tells two alike apart."),
            label: z.string(),
            editable: z.boolean(),
          }),
        ),
      ),
      canAddFilter: z.boolean(),
      filterNote: maybe(z.string()).describe("In place of the button that adds one."),
      sorts: z.array(
        named(
          "ViewOptionsSort",
          z.object({
            property: z.string(),
            name: z.string(),
            direction: Direction,
            label: z.string(),
          }),
        ),
      ),
      properties: maybe(z.string()).describe("What the button says that opens them."),
      grouping: maybe(z.string()).describe("What the button says that opens it."),
    }),
    z.object({
      kind: z.literal("properties"),
      properties: z
        .array(named("ViewOptionsProperty", z.object(property)))
        .describe("To sort or to filter by."),
    }),
    z.object({ kind: z.literal("columns"), columns: z.array(ViewOptionsArranged) }),
    z.object({
      kind: z.literal("grouping"),
      heading: z.string(),
      nothing: maybe(
        named("ViewOptionsNothing", z.object({ label: z.string(), selected: z.boolean() })),
      ).describe("A board always has columns."),
      properties: z.array(
        named("ViewOptionsGrouper", z.object({ ...property, selected: z.boolean() })),
      ),
      buckets: z.array(
        named(
          "ViewOptionsBucketChoice",
          z.object({ id: Bucket, label: z.string(), selected: z.boolean() }),
        ),
      ),
      directions: z.array(
        named(
          "ViewOptionsDirectionChoice",
          z.object({ id: Direction, label: z.string(), selected: z.boolean() }),
        ),
      ),
      hidesEmpty: maybe(z.boolean()),
      groupsHeading: z.string(),
      groups: z.array(ViewOptionsArranged),
    }),
    z.object({
      kind: z.literal("property"),
      canSort: z.boolean(),
      sorted: maybe(Direction),
      filter: maybe(z.string()).describe("What the button says that filters by it."),
    }),
    z.object({
      kind: z.literal("condition"),
      key: z.string().describe("Another one is another condition: a field starts over."),
      operators: z.array(
        named(
          "ViewOptionsOperator",
          z.object({ id: z.string(), label: z.string(), selected: z.boolean() }),
        ),
      ),
      value: ViewOptionsValue,
      canRemove: z.boolean(),
    }),
  ]),
);
export type ViewOptionsPage = z.output<typeof ViewOptionsPage>;

export const ViewOptionsState = named(
  "ViewOptionsState",
  z.object({
    phase: SheetPhase,
    message: maybe(z.string()).describe("Why there is nothing: gone and failed."),
    title: z.string(),
    canGoBack: z.boolean(),
    page: maybe(ViewOptionsPage),
    edited: maybe(
      named(
        "ViewOptionsEdited",
        z.object({ canSave: z.boolean(), saving: z.boolean().describe("The save is on its way.") }),
      ),
    ).describe("The view is shown as this person changed it, which only they see."),
  }),
);
export type ViewOptionsState = z.output<typeof ViewOptionsState>;

export const ViewOptionsAction = named(
  "ViewOptionsAction",
  z.discriminatedUnion("type", [
    act("goBack", {}),
    act("addFilter", {}),
    act("addSort", {}),
    act("openColumns", {}),
    act("openGrouping", {}),
    act("pickProperty", { property: z.string() }),

    act("openFilter", { index: z.int() }),
    act("removeFilter", { index: z.int() }),
    act("filterProperty", {}).describe("By the property the sheet was opened for."),
    act("turnSort", { property: z.string() }),
    act("removeSort", { property: z.string() }),
    act("sortProperty", { direction: Direction }).describe("Again the same: not at all."),

    act("pickOperator", { operator: z.string() }),
    act("pickValue", { value: z.string() }),
    act("pickDay", { day: z.string() }),
    act("typeValue", { text: z.string() }),
    act("removeCondition", {}),

    act("showColumn", { property: z.string(), shown: z.boolean() }),
    act("stepColumn", { property: z.string(), by: StepBy }),
    act("placeColumn", { property: z.string(), before: maybe(z.string()) }).describe(
      "Dragged to stand before another one; null: last. Nothing stands over the title.",
    ),
    act("groupBy", { property: maybe(z.string()) }),
    act("pickBucket", { bucket: Bucket }),
    act("pickDirection", { direction: Direction }),
    act("toggleEmpty", {}),
    act("showGroup", { group: z.string(), shown: z.boolean() }),
    act("stepGroup", { group: z.string(), by: StepBy }),
    act("placeGroup", { group: z.string(), before: maybe(z.string()) }).describe(
      "Dragged to stand before another one that shows; anything else: the last that shows.",
    ),

    act("saveView", {}),
    act("resetView", {}),
  ]),
);
export type ViewOptionsAction = z.input<typeof ViewOptionsAction>;

export const ViewOptionsEffect = named("ViewOptionsEffect", z.discriminatedUnion("type", [toast]));
export type ViewOptionsEffect = z.output<typeof ViewOptionsEffect>;

export const viewOptionsContract = {
  name: "viewOptions",
  version: 1,
  state: ViewOptionsState,
  action: ViewOptionsAction,
  effect: ViewOptionsEffect,
} satisfies ScreenContract<z.ZodType, z.ZodType, z.ZodType>;
