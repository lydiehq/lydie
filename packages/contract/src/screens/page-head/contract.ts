// What stands over a page's text: its cover, icon, title and properties, and the bar that says where it
// is. The text itself is the editor's. The sheets behind it are screens of their own: every property
// (`pageProperties`), and the editor of one (`editProperty`).
import { z } from "zod";

import { Color, PropertyType } from "../../database/index.ts";
import { CollectionValue } from "../collection/contract.ts";
import { act, haptic, maybe, named, SheetPhase, toast } from "../schema.ts";
import type { ScreenContract } from "../screen.ts";

export const PropertyLine = named(
  "PropertyLine",
  z.object({
    id: z.string(),
    name: z.string(),
    type: PropertyType,
    values: z.array(CollectionValue).describe("What it says; none: it is empty."),
    edit: named("PropertyEdit", z.enum(["none", "toggle", "run", "type", "open"])).describe(
      "Type: a field where it stands, `writeProperty` as it is left. The others are `pressProperty`.",
    ),
    text: z.string().describe("What a field starts with."),
    checked: z.boolean(),
    button: maybe(z.string()).describe("What the button says."),
    enabled: z.boolean().describe("Whether a box or a button can be pressed."),
    busy: z.boolean().describe("A button that is running."),
    link: z.boolean().describe("It leads somewhere: `openAddress`."),
  }),
);
export type PropertyLine = z.output<typeof PropertyLine>;

const lineActions = [
  act("pressProperty", { property: z.string() }),
  act("writeProperty", { property: z.string(), text: z.string() }),
  act("openAddress", { property: z.string() }),
] as const;
const lineEffects = [
  act("editProperty", { page: z.string(), property: z.string() }),
  act("openAddress", { address: z.string(), failed: z.string() }).describe(
    "Outside the app; says `failed` when nothing opens it.",
  ),
  toast,
] as const;

export const PageCover = named(
  "PageHeadCover",
  z.discriminatedUnion("kind", [
    z.object({
      kind: z.literal("fill"),
      fill: z.string().describe("The name of a colour, `gradient:` and one's name, or #rrggbb."),
    }),
    z.object({
      kind: z.literal("image"),
      image: z.string().describe("An attachment's id or an address."),
      position: z.number().describe("Which part of a tall image shows, from 0 (its top) to 100."),
    }),
  ]),
);

export const PageHeadState = named(
  "PageHeadState",
  z.object({
    phase: named("PageHeadPhase", z.enum(["loading", "ready", "gone", "failed"])).describe(
      "Loading until the head's height is known.",
    ),
    message: maybe(z.string()).describe("In place of the page: gone and failed."),
    content: named("PageHeadContent", z.enum(["text", "collection", "record"])).describe(
      "What stands under the head. A record, a row of a sheet, has nothing.",
    ),
    canEdit: z.boolean(),
    canAddInside: z.boolean(),
    inside: maybe(z.string()).describe("What the page is in, for the bar."),
    title: z.string(),
    titleText: z.string().describe("Of the field: empty for a page without a name."),
    placeholder: z.string(),
    icon: maybe(z.string()),
    cover: maybe(PageCover),
    properties: z.array(PropertyLine),
    more: maybe(z.string()).describe("What the button says that shows every property."),
  }),
);
export type PageHeadState = z.output<typeof PageHeadState>;

export const PageHeadAction = named(
  "PageHeadAction",
  z.discriminatedUnion("type", [
    act("typeTitle", { text: z.string() }),
    act("leaveTitle", {}).describe("The field is left, or the app: what is typed is saved now."),
    ...lineActions,
    act("showProperties", {}),
    act("openMenu", {}),
    act("newPageInside", {}),
  ]),
);
export type PageHeadAction = z.input<typeof PageHeadAction>;

export const PageHeadEffect = named(
  "PageHeadEffect",
  z.discriminatedUnion("type", [
    ...lineEffects,
    act("showProperties", { page: z.string() }),
    act("openMenu", { page: z.string() }),
    act("openPage", { page: z.string(), isNew: z.boolean() }),
    haptic,
  ]),
);
export type PageHeadEffect = z.output<typeof PageHeadEffect>;

export const pageHeadContract = {
  name: "pageHead",
  version: 1,
  state: PageHeadState,
  action: PageHeadAction,
  effect: PageHeadEffect,
} satisfies ScreenContract<z.ZodType, z.ZodType, z.ZodType>;

export const PagePropertiesState = named(
  "PagePropertiesState",
  z.object({
    phase: SheetPhase,
    message: maybe(z.string()).describe("Why there is nothing: failed."),
    properties: z.array(PropertyLine),
  }),
);
export type PagePropertiesState = z.output<typeof PagePropertiesState>;

export const PagePropertiesAction = named(
  "PagePropertiesAction",
  z.discriminatedUnion("type", [...lineActions]),
);
export type PagePropertiesAction = z.input<typeof PagePropertiesAction>;

export const PagePropertiesEffect = named(
  "PagePropertiesEffect",
  z.discriminatedUnion("type", [...lineEffects]),
);
export type PagePropertiesEffect = z.output<typeof PagePropertiesEffect>;

export const pagePropertiesContract = {
  name: "pageProperties",
  version: 1,
  state: PagePropertiesState,
  action: PagePropertiesAction,
  effect: PagePropertiesEffect,
} satisfies ScreenContract<z.ZodType, z.ZodType, z.ZodType>;

const End = named("EditPropertyEnd", z.enum(["start", "end"]));

export const EditPropertyEditor = named(
  "EditPropertyEditor",
  z.discriminatedUnion("kind", [
    z.object({
      kind: z.literal("choices"),
      placeholder: z.string(),
      choices: z.array(
        named(
          "EditPropertyChoice",
          z.object({
            id: z.string(),
            label: z.string(),
            color: maybe(Color).describe("An option, drawn as a chip of this colour."),
            selected: z.boolean(),
            heading: maybe(z.string()).describe("Over the first of a group."),
          }),
        ),
      ),
      create: maybe(z.string()).describe("What the button says that makes a choice of the text."),
      note: maybe(z.string()).describe("Where there is nothing to pick."),
      other: maybe(z.string()).describe("What the button says that offers more pages, or fewer."),
    }),
    z.object({
      kind: z.literal("date"),
      from: maybe(z.string()).describe("YYYY-MM-DD."),
      to: maybe(z.string()),
      today: z.string(),
      end: maybe(End).describe("Of a range, the end that a tapped day sets."),
      times: z.array(
        named(
          "EditPropertyTime",
          z.object({
            end: End,
            label: z.string(),
            text: z.string(),
            enabled: z.boolean().describe("Off until there is a day."),
          }),
        ),
      ),
      note: maybe(z.string()),
      ranged: maybe(z.boolean()).describe("Null: it cannot have an end."),
      canClear: z.boolean(),
    }),
    z.object({ kind: z.literal("text"), text: z.string(), type: PropertyType }),
    z.object({ kind: z.literal("none"), note: z.string() }),
  ]),
);
export type EditPropertyEditor = z.output<typeof EditPropertyEditor>;

export const EditPropertyState = named(
  "EditPropertyState",
  z.object({
    phase: SheetPhase,
    message: maybe(z.string()).describe("Why there is nothing: failed."),
    title: z.string(),
    editor: maybe(EditPropertyEditor),
  }),
);
export type EditPropertyState = z.output<typeof EditPropertyState>;

export const EditPropertyAction = named(
  "EditPropertyAction",
  z.discriminatedUnion("type", [
    act("search", { text: z.string() }),
    act("pickChoice", { choice: z.string() }),
    act("createChoice", {}),
    act("toggleOther", {}),
    act("pickDay", { day: z.string() }),
    act("pickToday", {}),
    act("pickEnd", { end: End }),
    act("typeTime", { end: End, text: z.string() }),
    act("setRanged", { on: z.boolean() }),
    act("clear", {}),
    act("writeText", { text: z.string() }).describe("As the field is left, or the sheet closes."),
  ]),
);
export type EditPropertyAction = z.input<typeof EditPropertyAction>;

export const EditPropertyEffect = named(
  "EditPropertyEffect",
  z.discriminatedUnion("type", [
    act("close", {}).describe("It is written. What was refused stays, to pick again."),
    toast,
  ]),
);
export type EditPropertyEffect = z.output<typeof EditPropertyEffect>;

export const editPropertyContract = {
  name: "editProperty",
  version: 1,
  state: EditPropertyState,
  action: EditPropertyAction,
  effect: EditPropertyEffect,
} satisfies ScreenContract<z.ZodType, z.ZodType, z.ZodType>;
