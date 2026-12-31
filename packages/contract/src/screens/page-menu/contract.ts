// What can be done with the page that is open, and where it is. Opened with the page's id. A row of a list
// says what it offers itself (`RowMenu`), and what is chosen there goes to the screen `rowActions`.
import { z } from "zod";

import {
  act,
  answer,
  confirm,
  Crumb,
  haptic,
  maybe,
  named,
  toast,
  toastTiming,
  undoStep,
} from "../schema.ts";
import type { ScreenContract } from "../screen.ts";

export const PageActionId = named(
  "PageMenuActionId",
  z.enum(["open", "new-inside", "rename", "duplicate", "favorite", "move", "copy-link", "trash"]),
);
export type PageActionId = z.output<typeof PageActionId>;

export const PageAction = named("PageMenuItem", z.object({ id: PageActionId, title: z.string() }));
export type PageAction = z.output<typeof PageAction>;

export const RowMenu = named(
  "RowMenu",
  z.object({
    id: z.string().describe("The `menu` of the rows that offer this."),
    actions: z.array(PageAction),
  }),
);
export type RowMenu = z.output<typeof RowMenu>;

export const rowMenus = z.array(RowMenu).describe("What the rows offer, each menu once.");

export const PageMenuState = named(
  "PageMenuState",
  z.object({
    phase: named("PageMenuPhase", z.enum(["loading", "ready", "gone", "failed"])).describe(
      "Loading until it is known what this person may do; an action chosen meanwhile is done all the same. Gone: in the trash, or not here.",
    ),
    message: maybe(z.string()).describe("Why nothing is offered: failed."),
    title: z.string(),
    section: maybe(z.string()).describe(
      "The section the page stands in; null where there are none.",
    ),
    above: z.array(Crumb).describe("The pages it is in, from the top down."),
    favorite: z.boolean(),
    actions: z.array(PageAction),
  }),
);
export type PageMenuState = z.output<typeof PageMenuState>;

export const PageMenuAction = named(
  "PageMenuAction",
  z.discriminatedUnion("type", [
    act("choose", { action: PageActionId }),
    act("rename", { title: z.string().describe("The answer to `askName`.") }),
    answer,
    // From the toast that offered it, which can outlast what showed the menu.
    act("undo", {}),
    // No toast of this screen has an `undo` yet: one that makes a page cannot be taken back by its step.
    undoStep,
    act("goUp", { page: z.string().describe("One of `above`.") }),
  ]),
);
export type PageMenuAction = z.input<typeof PageMenuAction>;

export const PageMenuEffect = named(
  "PageMenuEffect",
  z.discriminatedUnion("type", [
    act("openPage", { page: z.string(), isNew: z.boolean() }),
    act("goUp", {
      page: z.string().describe("Back to it where it is open below, else to it from here."),
    }),
    act("movePage", { page: z.string() }),
    act("askName", { title: z.string().describe("To start from; empty for one without a name.") }),
    act("copy", { text: z.string(), copied: z.string(), failed: z.string() }).describe(
      "Says one or the other as a toast.",
    ),
    act("done", {}).describe("A sheet closes; a menu has closed by itself."),
    act("trashed", { message: z.string(), undo: z.string(), ...toastTiming }).describe(
      "The page that is open closes, and a toast has a button, which is the action `undo`.",
    ),
    confirm,
    toast,
    haptic,
  ]),
);
export type PageMenuEffect = z.output<typeof PageMenuEffect>;

export const pageMenuContract = {
  name: "pageMenu",
  version: 1,
  state: PageMenuState,
  action: PageMenuAction,
  effect: PageMenuEffect,
} satisfies ScreenContract<z.ZodType, z.ZodType, z.ZodType>;
