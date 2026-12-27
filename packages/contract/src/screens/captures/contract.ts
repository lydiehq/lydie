// What other apps sent to Lydie and is not saved yet, and what its widgets show.
import { z } from "zod";

import { act, answer, confirm, maybe, named, toast } from "../schema.ts";
import type { ScreenContract } from "../screen.ts";

export const CapturesState = named(
  "CapturesState",
  z.object({
    message: maybe(z.string()).describe("Where nothing waits: how something would come here."),
    items: z.array(
      named(
        "CapturesItem",
        z.object({
          id: z.string(),
          title: z.string(),
          reason: z.string().describe("Why it is not saved, and where it was to go."),
          redirect: maybe(z.string()).describe("What the button says that saves it here instead."),
        }),
      ),
    ),
    retry: maybe(z.string()).describe("What the button says that tries them all again."),
    busy: z.boolean(),
    widgets: maybe(
      named(
        "CapturesWidgets",
        z.object({
          label: z.string(),
          note: z.string(),
          on: z.boolean(),
          enabled: z.boolean().describe("Off until it is read."),
        }),
      ),
    ).describe("A switch: `setWidgetTitles`. Null where there are no widgets."),
  }),
);
export type CapturesState = z.output<typeof CapturesState>;

export const CapturesAction = named(
  "CapturesAction",
  z.discriminatedUnion("type", [
    act("retry", {}),
    act("redirectItem", { item: z.string() }),
    act("deleteItem", { item: z.string() }),
    act("setWidgetTitles", { on: z.boolean() }),
    answer,
  ]),
);
export type CapturesAction = z.input<typeof CapturesAction>;

export const CapturesEffect = named(
  "CapturesEffect",
  z.discriminatedUnion("type", [confirm, toast]),
);
export type CapturesEffect = z.output<typeof CapturesEffect>;

export const capturesContract = {
  name: "captures",
  version: 1,
  state: CapturesState,
  action: CapturesAction,
  effect: CapturesEffect,
} satisfies ScreenContract<z.ZodType, z.ZodType, z.ZodType>;
