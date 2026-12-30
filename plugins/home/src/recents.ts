// What the home page knows besides the database: the documents opened on this device, per
// workspace, newest first. Recorded whenever a document becomes the focused tab.
import { findScore } from "@lydie/plugin-api";
import type { FindCandidate } from "@lydie/plugin-api";

export type Opened = { id: string; at: number };

export const RECENT_LIMIT = 50;

export const recentKey = (workspaceId: string) => `recent:${workspaceId}`;

export function recordOpen(
  list: readonly Opened[],
  id: string,
  now: number,
  max = RECENT_LIMIT,
): Opened[] {
  return [{ id, at: now }, ...list.filter((o) => o.id !== id)].slice(0, max);
}

export function forget(list: readonly Opened[], id: string): Opened[] {
  return list.filter((o) => o.id !== id);
}

// "Jump back in": what you opened here, newest first, then what changed lately that you have not
// opened (another device, a teammate, a fresh install).
export function jumpList(
  opened: readonly Opened[],
  changed: readonly { id: string }[],
  limit: number,
): string[] {
  const ids = opened.slice(0, limit).map((o) => o.id);
  for (const doc of changed) {
    if (ids.length >= limit) break;
    if (!ids.includes(doc.id)) ids.push(doc.id);
  }
  return ids;
}

// Title matches for the find box: fuzzy on the title (or on the path and title, counting less),
// lifted by how recently the document was opened here.
export function rankTitles(
  candidates: readonly FindCandidate[],
  query: string,
  opened: readonly Opened[],
  limit: number,
): FindCandidate[] {
  const q = query.trim().toLowerCase();
  if (!q) return [];
  const recency = new Map(opened.map((o, i) => [o.id, i]));
  const scored: { c: FindCandidate; score: number }[] = [];
  for (const c of candidates) {
    const match = findScore(q, c);
    if (match === null) continue;
    const rank = recency.get(c.id);
    scored.push({ c, score: match + (rank === undefined ? 0 : 100 - rank) });
  }
  scored.sort((a, b) => b.score - a.score || a.c.title.localeCompare(b.c.title));
  return scored.slice(0, limit).map((x) => x.c);
}
