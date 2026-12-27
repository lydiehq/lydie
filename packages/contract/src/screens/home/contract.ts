// Home: the page tree in its sections. A page's menu and swipes are the screen `pageMenu`, wherever
// the page is listed, and what is found the screen `search`.
import { z } from "zod";

import {
  act,
  answer,
  confirm,
  haptic,
  maybe,
  named,
  pageFace,
  PageKind,
  toast,
} from "../schema.ts";
import type { ScreenContract } from "../screen.ts";

export const HomeEntry = named(
  "HomeEntry",
  z.discriminatedUnion("kind", [
    z.object({
      kind: z.literal("page"),
      ...pageFace,
      page: PageKind,
      depth: z.int().describe("How many pages above it are in the same section."),
      expanded: maybe(z.boolean()).describe("Null: there is nothing in it to show."),
      sheet: z.boolean().describe("No page can be put in it."),
    }),
    z.object({
      kind: z.literal("more"),
      id: z.string(),
      depth: z.int().describe("Of the pages `showMore` adds."),
    }),
  ]),
);

export const HomeSection = named(
  "HomeSection",
  z.object({
    id: z.string(),
    kind: named("HomeSectionKind", z.enum(["jump", "favorites", "pages"])).describe(
      "Jump: beside each other, not below. Only in `pages` has a page its place.",
    ),
    title: maybe(z.string()).describe("Null: one list alone needs no heading."),
    collapsed: z.boolean(),
    canAdd: z.boolean(),
    canArrange: z.boolean().describe("Whether pages can be put at its top level."),
    message: maybe(z.string()).describe("In place of the pages where there are none."),
    entries: z.array(HomeEntry).describe("As they are drawn; empty while it is collapsed."),
  }),
);

export const HomeState = named(
  "HomeState",
  z.object({
    phase: named("HomePhase", z.enum(["loading", "ready", "empty", "syncing", "failed"])).describe(
      "Syncing: a workspace whose pages are still to come for the first time.",
    ),
    message: maybe(z.string()).describe("In place of the pages: empty, syncing and failed."),
    title: z.string(),
    notice: maybe(
      named(
        "HomeNotice",
        z.object({
          text: z.string(),
          pressable: z.boolean().describe("`openNotice` leads to what can be done about it."),
        }),
      ),
    ).describe("Over the pages, only when something is wrong."),
    inbox: maybe(
      named(
        "HomeInbox",
        z.object({
          unread: z.int(),
          badge: maybe(z.string()),
        }),
      ),
    ).describe("Null where nobody else is."),
    canSwitch: z.boolean().describe("Whether there are workspaces to go to."),
    sections: z.array(HomeSection),
  }),
);
export type HomeState = z.output<typeof HomeState>;
export type HomeSection = z.output<typeof HomeSection>;
export type HomeEntry = z.output<typeof HomeEntry>;
export type HomePage = Extract<HomeEntry, { kind: "page" }>;

export const HomeAction = named(
  "HomeAction",
  z.discriminatedUnion("type", [
    act("toggleSection", { section: z.string() }),
    act("togglePage", { page: z.string() }),
    act("showMore", { entry: z.string() }),

    act("pressPage", { page: z.string().describe("A finger is on it, which may open it.") }),
    act("openPage", { page: z.string() }),
    act("newPage", { section: maybe(z.string()).describe("Null: where new pages go.") }),

    // Where a page of a section `pages` was let go. Without a neighbour it goes last.
    act("dropPage", {
      page: z.string(),
      section: z.string(),
      parent: maybe(z.string()).describe("Null: the section's top level."),
      before: maybe(z.string()),
      after: maybe(z.string()),
    }),
    act("stepPage", {
      page: z.string(),
      by: named("Step", z.enum(["up", "down"])).describe("Past the page beside it."),
    }),
    answer,

    act("openNotice", {}),
    act("openInbox", {}),
    act("openTrash", {}),
    act("openWorkspaces", {}),
  ]),
);
export type HomeAction = z.input<typeof HomeAction>;

export const HomeEffect = named(
  "HomeEffect",
  z.discriminatedUnion("type", [
    act("openPage", { page: z.string(), isNew: z.boolean() }),
    act("preparePage", { page: z.string().describe("It may be opened next: read it ahead.") }),
    act("openInbox", {}),
    act("openTrash", {}),
    act("openWorkspaces", {}),
    confirm,
    toast,
    haptic,
  ]),
);
export type HomeEffect = z.output<typeof HomeEffect>;

export const homeContract = {
  name: "home",
  version: 1,
  state: HomeState,
  action: HomeAction,
  effect: HomeEffect,
} satisfies ScreenContract<z.ZodType, z.ZodType, z.ZodType>;
