// What the home page knows besides the database: the documents opened on this device, per
// workspace, newest first. Recorded whenever a document becomes the focused tab.
import { findScore } from "@lydie/plugin-api";
import type { FindCandidate, Opened } from "@lydie/plugin-api";

export { jumpList, recordOpen } from "@lydie/plugin-api";
export type { Opened } from "@lydie/plugin-api";

export const recentKey = (workspaceId: string) => `recent:${workspaceId}`;

export function forget(list: readonly Opened[], id: string): Opened[] {
  return list.filter((o) => o.id !== id);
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
