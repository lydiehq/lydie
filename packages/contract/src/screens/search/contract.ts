// Search: before a word the pages to go back to, then titles at once and, in a hosted workspace, texts
// as the server finds them. What is there stays where it is: a later answer adds below it.
import { z } from "zod";

import { rowMenus } from "../page-menu/contract.ts";
import { act, haptic, maybe, named, PageHit, toast } from "../schema.ts";
import type { ScreenContract } from "../screen.ts";

export const SearchState = named(
  "SearchState",
  z.object({
    text: z.string().describe("What is searched for."),
    phase: named("SearchPhase", z.enum(["loading", "ready", "empty", "failed"])).describe(
      "Loading until all of the answer is there; what is found meanwhile is in `hits`. Failed: some of it could not be searched.",
    ),
    heading: maybe(z.string()),
    hits: z
      .array(PageHit)
      .describe("Of the text before, until something is known of this one, so nothing blinks."),
    menus: rowMenus,
    message: maybe(z.string()).describe("Under the hits, or in place of them."),
    retry: maybe(z.string()).describe("What the button says that searches again."),
    create: maybe(z.string()).describe("What the button says that makes a page of the text."),
  }),
);
export type SearchState = z.output<typeof SearchState>;

export const SearchAction = named(
  "SearchAction",
  z.discriminatedUnion("type", [
    act("search", { text: z.string() }),
    act("pressPage", { page: z.string() }),
    act("openPage", { page: z.string() }),
    act("retry", {}),
    act("createPage", {}),
  ]),
);
export type SearchAction = z.input<typeof SearchAction>;

export const SearchEffect = named(
  "SearchEffect",
  z.discriminatedUnion("type", [
    act("openPage", { page: z.string(), isNew: z.boolean() }),
    act("preparePage", { page: z.string() }),
    toast,
    haptic,
  ]),
);
export type SearchEffect = z.output<typeof SearchEffect>;

export const searchContract = {
  name: "search",
  version: 1,
  state: SearchState,
  action: SearchAction,
  effect: SearchEffect,
} satisfies ScreenContract<z.ZodType, z.ZodType, z.ZodType>;
