import type { Kind } from "./facts.ts";
import type { Act } from "./plan.ts";

// Plans of found/ that still go wrong, by file name, each with its reason. The test fails on a plan that
// goes wrong and is not here, and on one that is here and no longer does: take it out then, and it
// stays fixed.
// `acts`: a random plan with all of these that goes wrong in the same way is taken for the same fault.
type Known = { kind: Kind; acts: readonly Act["do"][]; reason: string };
export const KNOWN: Record<string, Known> = {
  "a-page-purged-offline-comes-back-syncing": {
    kind: "a page does not open",
    acts: ["purge", "grant"],
    reason:
      "Purging a page forgets its stored text and that it was unsent, also while the page is open. When the server refuses the purge, because the person may only read the page by then, it comes back with a rest of that text and says that it is syncing for good. To fix in the store's purge.",
  },
};
