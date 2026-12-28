// What a phone needs, in milliseconds on the phone. Not what the code does today: what misses is in KNOWN.
import type { Result } from "./measure.ts";
import type { Size } from "./workspace.ts";

// How much longer the oldest phone the app is for takes than the machine the measures are told in (an Apple
// M3 at full speed). An estimate, from published single-core scores: an A14 takes 1.5 times as long, and a
// core that was idle starts slowly. To be replaced by a measurement on the device.
export const PHONE = 2;

// Over its budget by less than this is noise.
const MARGIN = 1.25;

type Budget = { measures: RegExp; ms: number; of: "ms" | "settledMs"; why: string };

// The first that matches counts.
export const BUDGETS: readonly Budget[] = [
  { measures: /^open:/, ms: 100, of: "ms", why: "Home is there as the app is" },
  {
    measures: /^screen, warm/,
    ms: 16,
    of: "ms",
    why: "a page seen a moment ago shows in one frame",
  },
  { measures: /^view: table, scrolled/, ms: 50, of: "ms", why: "rows come before the finger does" },
  { measures: /^(screen|view)/, ms: 100, of: "ms", why: "its first State comes at once" },
  { measures: /^search:/, ms: 50, of: "ms", why: "an answer before the next letter" },
  {
    measures: /^operation:/,
    ms: 30,
    of: "settledMs",
    why: "with everything that shows it, a change is seen as it is made",
  },
  { measures: /^query/, ms: 25, of: "ms", why: "a screen asks several" },
  { measures: /^sync:/, ms: 250, of: "settledMs", why: "nobody waits, but a tap in it does" },
];

// Over their budget today, by size and measure. The check fails when one no longer is, so that it goes from
// here and stays gone.
const EVERY_MATCH = "every page with the word is ranked before the first fifty are taken";
const MANY_LINKS = "seven thousand pages link to this one, and all of them are read";
export const KNOWN: Readonly<Partial<Record<Size, Readonly<Record<string, string>>>>> = {
  daily: {
    "query, cold: backlinks": "every page that links to this one is read",
  },
  large: {
    "query, cold: backlinks": MANY_LINKS,
    "query, warm: backlinks": MANY_LINKS,
    "search: first letter": EVERY_MATCH,
    "search: a common word": EVERY_MATCH,
    "search: two words": EVERY_MATCH,
    "search: a word typed at speed, after its last letter": EVERY_MATCH,
    "search: a word nobody wrote": "every title is compared, for one that resembles it",
    "operation: make a page of a collection":
      "the next unique id is looked for in every row, and the open view reads them all again",
  },
};

export type Verdict = {
  budget: number;
  // On the phone.
  ms: number;
  verdict: "ok" | "over" | "known" | "known, and now within";
};

export function judge(size: Size, name: string, result: Result): Verdict {
  const budget = BUDGETS.find(({ measures }) => measures.test(name));
  if (!budget) throw new Error(`"${name}" has no budget`);
  const ms = result[budget.of] * PHONE;
  const isKnown = KNOWN[size]?.[name] !== undefined;
  const isOver = ms > budget.ms * MARGIN;
  const verdict = isKnown
    ? ms < budget.ms / MARGIN
      ? "known, and now within"
      : "known"
    : isOver
      ? "over"
      : "ok";
  return { budget: budget.ms, ms, verdict };
}
