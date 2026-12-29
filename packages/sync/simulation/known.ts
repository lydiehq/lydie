import type { Kind } from "./facts.ts";
import type { Act } from "./plan.ts";

// Plans of found/ that still go wrong, by file name, each with its reason. The test fails on a plan that
// goes wrong and is not here, and on one that is here and no longer does: take it out then, and it
// stays fixed.
// `acts`: a random plan with all of these that goes wrong in the same way is taken for the same fault.
// `released`: only the released web editor does it. With another editor in its place nothing may go wrong.
type Known = { kind: Kind; acts: readonly Act["do"][]; released?: true; reason: string };
export const KNOWN: Record<string, Known> = {
  "the-released-editor-joins-two-texts": {
    kind: "typed text is lost",
    acts: ["type"],
    released: true,
    reason:
      "Two people who begin to type in one empty line leave two texts in it. y-tiptap joins them by writing the second again in the first and deleting it, with what someone else types in it at that moment. The editors here keep them apart; versions already out go on doing it.",
  },
};
