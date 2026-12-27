import type { SyncStatus } from "@lydie/sync";

import { syncLine } from "./hosted-workspace";
import type { TreeItem } from "./page-tree";

// What Home says about sync: only what the person may want to know or do something about.
export function homeNotice(status: SyncStatus): string | null {
  const well =
    status.state === "synced" || status.state === "syncing" || status.state === "connecting";
  return well && status.rejected === 0 ? null : syncLine(status);
}

// Where the New button puts a page: "private", or as the web app, "workspace" (the teamspace every
// member is in).
export const NEW_PAGES_GO: "private" | "workspace" = "private";

// A teamspace's id, or null for the private section.
export function newPageSpace(
  items: readonly TreeItem[],
  goes: "private" | "workspace" = NEW_PAGES_GO,
): string | null {
  if (goes === "private") return null;
  for (const item of items)
    if (item.kind === "section" && item.section.isDefault) return item.section.teamspaceId ?? null;
  return null;
}
