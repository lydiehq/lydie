// Opens the workspace on this device: the native database, the runtime over it and what the
// screens read. Started when the bundle is evaluated (index.ts), not when React first renders.
import { openNativeStore } from "@lydie/store/react-native";

import { createLiveCache } from "./live-cache";
import type { LiveCache } from "./live-cache";
import { openLocalWorkspace } from "./local-workspace";
import type { LocalWorkspace } from "./local-workspace";
import { createPageTree } from "./page-tree";
import type { PageTree } from "./page-tree";

const EXPANDED_LAYOUT = "mobile-tree";

export type Core = LocalWorkspace & { live: LiveCache; tree: PageTree };

async function openCore(): Promise<Core> {
  const store = await openNativeStore({ dbFilename: "lydie-local.db" });
  const [workspace, expanded] = await Promise.all([
    openLocalWorkspace(store),
    store.layouts.load(EXPANDED_LAYOUT),
  ]);
  const tree = createPageTree(store, workspace.workspaceId, {
    expanded: Array.isArray(expanded) ? expanded.filter((id) => typeof id === "string") : [],
    onExpandedChange: (ids) => void store.layouts.save(EXPANDED_LAYOUT, ids).catch(() => {}),
  });
  return { ...workspace, live: createLiveCache(store), tree };
}

export const opening: Promise<Core> = openCore();
// Shown by the root layout; without a handler now it would also count as unhandled.
opening.catch(() => {});
