import { teamspacesShown } from "@lydie/contract";

import { useApp, useQuerySelect } from "./react.tsx";

export { spaceName, TEAMSPACES_UI, teamspacesShown, WORKSPACE_SECTION } from "@lydie/contract";

// `teamspacesShown` for this window's workspace, live.
export function useTeamspacesShown(): boolean {
  const app = useApp();
  return useQuerySelect(
    "workspace.teamspaces",
    { workspaceId: app.workspace.workspaceId },
    (state) => teamspacesShown(state.data),
  );
}
