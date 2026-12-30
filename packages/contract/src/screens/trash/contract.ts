import { z } from "zod";

import { act, answer, confirm, maybe, named, toast } from "../schema.ts";
import type { ScreenContract } from "../screen.ts";

export const TrashEntry = named(
  "TrashEntry",
  z.object({
    id: z.string(),
    title: z.string(),
    detail: z.string(),
    canRestore: z.boolean(),
    canDelete: z.boolean(),
  }),
);

export const TrashState = named(
  "TrashState",
  z.object({
    phase: named("TrashPhase", z.enum(["loading", "ready", "empty", "failed"])),
    message: maybe(z.string()),
    retry: maybe(z.string()).describe("What the button says that reads it again: `refresh`."),
    detail: maybe(z.string()).describe("Under the message, or over the entries."),
    busy: z.boolean().describe("Something is being done: nothing else can be pressed."),
    canEmpty: z.boolean(),
    entries: z.array(TrashEntry),
  }),
);
export type TrashState = z.output<typeof TrashState>;

export const TrashAction = named(
  "TrashAction",
  z.discriminatedUnion("type", [
    act("refresh", {}).describe("It is looked at again: it does not follow the store by itself."),
    act("restore", { entry: z.string() }),
    act("delete", { entry: z.string() }),
    act("empty", {}),
    answer,
  ]),
);
export type TrashAction = z.input<typeof TrashAction>;

export const TrashEffect = named(
  "TrashEffect",
  z.discriminatedUnion("type", [
    act("openPage", { page: z.string() }).describe(
      "It was restored. A platform that stays in the trash passes over it.",
    ),
    confirm,
    toast,
  ]),
);
export type TrashEffect = z.output<typeof TrashEffect>;

export const trashContract = {
  name: "trash",
  version: 1,
  state: TrashState,
  action: TrashAction,
  effect: TrashEffect,
} satisfies ScreenContract<z.ZodType, z.ZodType, z.ZodType>;
