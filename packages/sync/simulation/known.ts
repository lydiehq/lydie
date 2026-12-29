import type { Kind } from "./facts.ts";
import type { Act } from "./plan.ts";

// Plans of found/ that still go wrong, by file name, each with its reason. The test fails on a plan that
// goes wrong and is not here, and on one that is here and no longer does: take it out then, and it
// stays fixed.
// `acts`: a random plan with all of these that goes wrong in the same way is taken for the same fault.
type Known = { kind: Kind; acts: readonly Act["do"][]; reason: string };
export const KNOWN: Record<string, Known> = {};
