// A page an agent has just made arrives with a flourish: it fades in on a green tint, and pages it
// adds together land one after another, so a collection an agent fills is seen being filled.
import type { ViewRow } from "@lydie/plugin-api/databases";
import { useState } from "react";

// A page an agent made this recently is fresh. Longer than the animation: the page is stamped
// where it was written, and reaches this window a moment later.
export const FRESH_MS = 15_000;

export function isFreshAgentRow(row: ViewRow, now: number): boolean {
  if (!row.createdBy?.startsWith("agent:")) return false;
  const age = now - Date.parse(row.createdAt);
  // A clock a little behind the writer's reads the page as made in the future.
  return age < FRESH_MS && age > -60_000;
}

// Whether this page was made by an agent a moment ago, decided once when it first shows:
// scrolling a page back into view later does not replay its arrival.
export function useFreshRow(row: ViewRow | undefined): boolean {
  const [fresh] = useState(() => (row ? isFreshAgentRow(row, Date.now()) : false));
  return fresh;
}

// Tailwind for a page that just arrived (`--animate-row-in`, @lydie/ui).
export const FRESH_ROW = "animate-row-in motion-reduce:animate-none";

// Pages an agent adds together land one after another, top to bottom, not all at once: each
// fresh page that shows within a moment of the one before waits a step longer.
const STEP_MS = 70;
const MAX_WAIT_MS = 2400;
let wave = { at: 0, count: 0 };

export function freshDelay(now: number): number {
  if (now - wave.at > 400) wave = { at: now, count: 0 };
  wave.at = now;
  return Math.min(wave.count++ * STEP_MS, MAX_WAIT_MS);
}

// The style of a fresh page's arrival (its turn in the wave), decided once when it first shows.
export function useFreshStyle(fresh: boolean): { animationDelay: string } | undefined {
  const [delay] = useState(() => (fresh ? freshDelay(Date.now()) : 0));
  return fresh && delay > 0 ? { animationDelay: `${delay}ms` } : undefined;
}
