import { compareNames, findScore } from "@lydie/plugin-api";
import type { FindCandidate } from "@lydie/plugin-api";

export type Usage = Record<string, { count: number; last: number }>;

// How many documents an empty query suggests.
export const SUGGESTIONS = 8;

const DAY = 24 * 60 * 60 * 1000;

// Frecency: opens count, recent opens count more (half-life of a week).
export function frecency(entry: { count: number; last: number } | undefined, now: number): number {
  if (!entry) return 0;
  const age = Math.max(0, now - entry.last);
  return Math.log2(1 + entry.count) * Math.pow(0.5, age / (7 * DAY));
}

// What an empty query shows: the documents opened most (frecency), then, on a device that has
// opened few, the most recently edited.
export function suggest(
  candidates: readonly FindCandidate[],
  usage: Usage,
  now: number,
  limit = SUGGESTIONS,
): FindCandidate[] {
  const opened = candidates
    .filter((c) => usage[c.id])
    .sort(
      (a, b) =>
        frecency(usage[b.id], now) - frecency(usage[a.id], now) ||
        usage[b.id]!.last - usage[a.id]!.last,
    )
    .slice(0, limit);
  if (opened.length === limit) return opened;
  const rest = candidates
    .filter((c) => !usage[c.id])
    .sort((a, b) => (b.updatedAt ?? "").localeCompare(a.updatedAt ?? ""))
    .slice(0, limit - opened.length);
  return [...opened, ...rest];
}

// Ranks candidates by fuzzy match, boosted by frecency. An empty query suggests a few.
export function rank(
  candidates: readonly FindCandidate[],
  query: string,
  usage: Usage,
  now: number,
  limit = 50,
): FindCandidate[] {
  const q = query.trim().toLowerCase();
  if (!q) return suggest(candidates, usage, now, Math.min(limit, SUGGESTIONS));
  const scored: { c: FindCandidate; score: number }[] = [];
  for (const c of candidates) {
    const s = findScore(q, c);
    if (s === null) continue;
    // Heavy recent use can lift a substring match above a prefix match of an unused document.
    scored.push({ c, score: s + 250 * frecency(usage[c.id], now) });
  }
  scored.sort((a, b) => b.score - a.score || compareNames(a.c.title, b.c.title));
  return scored.slice(0, limit).map((x) => x.c);
}

// Records an open, keeping the stats bounded.
export function recordOpen(usage: Usage, id: string, now: number, max = 2000): Usage {
  const next = { ...usage, [id]: { count: (usage[id]?.count ?? 0) + 1, last: now } };
  const ids = Object.keys(next);
  if (ids.length > max) {
    ids.sort((a, b) => next[a]!.last - next[b]!.last);
    for (const old of ids.slice(0, ids.length - max)) delete next[old];
  }
  return next;
}

// What the query asks for: documents, `#heading` (in the active note, or `Note#heading`), or
// `>command`.
export type SwitcherQuery =
  | { kind: "docs"; text: string }
  | { kind: "headings"; doc: string; text: string }
  | { kind: "commands"; text: string };

export function parseQuery(query: string): SwitcherQuery {
  const q = query.trimStart();
  if (q.startsWith(">")) return { kind: "commands", text: q.slice(1).trim() };
  const hash = q.indexOf("#");
  if (hash !== -1)
    return { kind: "headings", doc: q.slice(0, hash).trim(), text: q.slice(hash + 1).trim() };
  return { kind: "docs", text: q };
}
