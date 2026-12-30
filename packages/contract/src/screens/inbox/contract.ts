// The inbox: what others said to the person in comments, and the rows they were put on.
import { z } from "zod";

import { act, maybe, named } from "../schema.ts";
import type { ScreenContract } from "../screen.ts";

export const InboxState = named(
  "InboxState",
  z.object({
    phase: named("InboxPhase", z.enum(["loading", "ready", "empty", "failed"])),
    message: maybe(z.string()).describe("In place of the items: empty and failed."),
    canReadAll: z.boolean(),
    offer: maybe(named("InboxOffer", z.object({ text: z.string(), button: z.string() }))).describe(
      "Notifications, over the items: `pressOffer`.",
    ),
    items: z.array(
      named(
        "InboxEntry",
        z.object({
          id: z.string(),
          title: z.string().describe("What happened, in words."),
          text: maybe(z.string()).describe("What was said, on one line."),
          when: z.string(),
          read: z.boolean(),
        }),
      ),
    ),
  }),
);
export type InboxState = z.output<typeof InboxState>;

export const InboxAction = named(
  "InboxAction",
  z.discriminatedUnion("type", [
    act("pressItem", { item: z.string().describe("A finger is on it, which may open it.") }),
    act("openItem", { item: z.string() }),
    act("readAll", {}),
    act("pressOffer", {}),
  ]),
);
export type InboxAction = z.input<typeof InboxAction>;

export const InboxEffect = named(
  "InboxEffect",
  z.discriminatedUnion("type", [
    act("openPage", {
      page: z.string(),
      thread: maybe(z.string()).describe("Of its comments, to show over it."),
    }),
    act("preparePage", { page: z.string() }),
    act("turnOnNotifications", { failed: z.string() }).describe(
      "The system asks; `failed` is said when that did not work.",
    ),
    act("openSettings", { failed: z.string() }).describe("Of the app, in the system."),
  ]),
);
export type InboxEffect = z.output<typeof InboxEffect>;

export const inboxContract = {
  name: "inbox",
  version: 1,
  state: InboxState,
  action: InboxAction,
  effect: InboxEffect,
} satisfies ScreenContract<z.ZodType, z.ZodType, z.ZodType>;
