// What is chosen from the menu of a row, whichever list shows it: the row's `menu` says what it offers
// (`RowMenu`). A shell opens this once and keeps it for as long as the workspace is open, so what was begun
// and the way back from it outlive the row, its list and its sheet. Opened with nothing.
import { z } from "zod";

import { PageActionId } from "../page-menu/contract.ts";
import { act, answer, confirm, haptic, named, toast, undoStep } from "../schema.ts";
import type { ScreenContract } from "../screen.ts";

export const RowActionsState = named(
  "RowActionsState",
  z.object({}).describe("Nothing of it is drawn."),
);
export type RowActionsState = z.output<typeof RowActionsState>;

const page = z.string();

export const RowActionsAction = named(
  "RowActionsAction",
  z.discriminatedUnion("type", [
    act("choose", {
      page,
      action: PageActionId.describe("Of the row's menu. What it no longer offers does nothing."),
    }),
    act("rename", { page, title: z.string().describe("The answer to `askName`.") }),
    answer,
    undoStep,
  ]),
);
export type RowActionsAction = z.input<typeof RowActionsAction>;

export const RowActionsEffect = named(
  "RowActionsEffect",
  z.discriminatedUnion("type", [
    act("openPage", { page, isNew: z.boolean() }),
    act("movePage", { page }),
    act("askName", {
      page,
      title: z.string().describe("To start from; empty for one without a name."),
    }),
    act("copy", { text: z.string(), copied: z.string(), failed: z.string() }).describe(
      "Says one or the other as a toast.",
    ),
    confirm,
    toast,
    haptic,
  ]),
);
export type RowActionsEffect = z.output<typeof RowActionsEffect>;

export const rowActionsContract = {
  name: "rowActions",
  version: 1,
  state: RowActionsState,
  action: RowActionsAction,
  effect: RowActionsEffect,
} satisfies ScreenContract<z.ZodType, z.ZodType, z.ZodType>;
