import type { WorkspaceRow } from "@lydie/contract";

import type { Backend } from "./backend.ts";

// The workspace's own row as it is now, outside React (in React: `useWorkspaceDetails`).
export async function workspaceDetails(backend: Backend): Promise<WorkspaceRow | null> {
  const [row] = await backend.query("workspace.get", { workspaceId: backend.info.workspaceId });
  return row ?? null;
}

// Starts the live query of the workspace's row and resolves once it has loaded, or after
// `timeoutMs`. The query lingers, so a window that renders next paints the name in its first frame.
export function preloadWorkspace(backend: Backend, timeoutMs = 500): Promise<void> {
  const live = backend.live("workspace.get", { workspaceId: backend.info.workspaceId });
  return new Promise((resolve) => {
    let off: (() => void) | null = null;
    let settled = false;
    const done = () => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      off?.();
      resolve();
    };
    const timer = setTimeout(done, timeoutMs);
    off = live.subscribe(() => {
      if (!live.getSnapshot().isLoading) done();
    });
    if (settled) off();
    else if (!live.getSnapshot().isLoading) done();
  });
}
