import { gettingStarted, starterId } from "@lydie/contract";
import type { StarterNode } from "@lydie/contract";

type Page = { id: string; updatedAt: string };

function keysOf(node: StarterNode): string[] {
  if (node.kind === "database") return [node.key, ...node.rows.map((row) => row.key)];
  return [node.key, ...(node.children ?? []).flatMap(keysOf)];
}

// How many of `pages` the person wrote or changed after `since`, or with null since the workspace was
// made. The Getting started page and its pages are written then too, over a few seconds after
// `welcomeAt`: only a later change to one of those counts.
export function changedPages(
  pages: readonly Page[],
  workspaceId: string,
  since: string | null,
  welcomeAt: string | null,
): number {
  if (since !== null) return pages.filter((page) => page.updatedAt > since).length;
  const keys = keysOf(gettingStarted({ mode: "browser", today: "2026-01-01" }));
  const starters = new Set(keys.map((key) => starterId(workspaceId, key)));
  const settled = welcomeAt ? new Date(Date.parse(welcomeAt) + 5000).toISOString() : "";
  return pages.filter((page) => !starters.has(page.id) || page.updatedAt > settled).length;
}
