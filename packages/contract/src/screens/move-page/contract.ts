// Picking where a page goes: the tree again, of its own, or the pages found by name.
import { z } from "zod";

import {
  act,
  answer,
  confirm,
  maybe,
  named,
  pageFace,
  PageHit,
  toast,
  undoStep,
} from "../schema.ts";
import type { ScreenContract } from "../screen.ts";

export const MovePageEntry = named(
  "MovePageEntry",
  z.discriminatedUnion("kind", [
    z.object({
      kind: z.literal("page"),
      ...pageFace,
      collection: z.boolean(),
      depth: z.int(),
      expanded: maybe(z.boolean()).describe("Null: there is nothing in it to show."),
      disabled: z.boolean().describe("Shown, but the page cannot go there."),
    }),
    z.object({ kind: z.literal("more"), id: z.string(), depth: z.int() }),
  ]),
);

export const MovePageSection = named(
  "MovePageSection",
  z.object({
    id: z.string(),
    title: maybe(z.string()).describe("Null: one list alone needs no heading."),
    collapsed: z.boolean(),
    top: maybe(
      named(
        "MovePageTop",
        z.object({ label: z.string(), selected: z.boolean().describe("The page is there now.") }),
      ),
    ).describe("Its top level, to pick before its pages."),
    entries: z.array(MovePageEntry),
  }),
);

export const MovePageState = named(
  "MovePageState",
  z.object({
    phase: named("MovePagePhase", z.enum(["loading", "ready", "failed"])).describe(
      "Of the places. What is searched for has `message` and `retry`.",
    ),
    moving: z.boolean().describe("A move is on its way: nothing else is picked meanwhile."),
    search: z.string(),
    sections: z.array(MovePageSection).describe("While nothing is searched for."),
    found: z.array(PageHit),
    message: maybe(z.string()).describe("In place of the places or of what is found."),
    retry: maybe(z.string()).describe("What the button says that searches again."),
  }),
);
export type MovePageState = z.output<typeof MovePageState>;
export type MovePageSection = z.output<typeof MovePageSection>;
export type MovePageEntry = z.output<typeof MovePageEntry>;

export const MovePageAction = named(
  "MovePageAction",
  z.discriminatedUnion("type", [
    act("search", { text: z.string() }),
    act("retry", {}),
    act("toggleSection", { section: z.string() }),
    act("togglePage", { page: z.string() }),
    act("showMore", { entry: z.string() }),
    act("pickPage", { page: z.string() }),
    act("pickTop", { section: z.string() }),
    undoStep,
    answer,
  ]),
);
export type MovePageAction = z.input<typeof MovePageAction>;

export const MovePageEffect = named(
  "MovePageEffect",
  z.discriminatedUnion("type", [
    act("close", {}).describe(
      "It is moved, or is there already. A refused move stays, to pick again.",
    ),
    confirm,
    toast,
  ]),
);
export type MovePageEffect = z.output<typeof MovePageEffect>;

export const movePageContract = {
  name: "movePage",
  version: 1,
  state: MovePageState,
  action: MovePageAction,
  effect: MovePageEffect,
} satisfies ScreenContract<z.ZodType, z.ZodType, z.ZodType>;
