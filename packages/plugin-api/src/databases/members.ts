import type { WorkspaceMemberRow } from "@lydie/contract";
import { useMemo } from "react";

import { useQuery, useWorkspace } from "../react.tsx";

// Workspace members by user id (empty in local mode, where the only person is "local").
export function useMembers(): Map<string, WorkspaceMemberRow> {
  const workspace = useWorkspace();
  const { data } = useQuery("workspace.members", { workspaceId: workspace.workspaceId });
  return useMemo(() => new Map(data.map((m) => [m.userId, m])), [data]);
}

// What people go by, by user id. In a folder the only person there is goes by "local".
export function usePeopleNames(): ReadonlyMap<string, string> {
  const members = useMembers();
  return useMemo(
    () =>
      new Map([
        ["local", "Me"],
        ...[...members.values()].map(
          (m) => [m.userId, m.userName ?? m.userEmail ?? m.userId] as const,
        ),
      ]),
    [members],
  );
}
