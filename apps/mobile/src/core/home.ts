import type { SyncStatus } from "@lydie/sync";

import { syncLine } from "./hosted-workspace";
import type { TreeItem } from "./page-tree";

// What Home says about sync: only what the person may want to know or do something about.
export function homeNotice(status: SyncStatus): string | null {
  const well =
    status.state === "synced" || status.state === "syncing" || status.state === "connecting";
  return well && status.rejected === 0 ? null : syncLine(status);
}

// Home, Search, Inbox and New in a bar at the bottom, in place of the search field and the button there.
// Search is then `/?tab=search`, a face of Home and not a screen of its own: pages open over both, the
// bar goes with them, and Back returns to the one the page was opened from.
export const TABS: boolean = false;

export type HomeTab = "home" | "search";

export const homeTab = (param: unknown, tabs = TABS): HomeTab =>
  tabs && param === "search" ? "search" : "home";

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
