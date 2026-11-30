// Sheets: databases whose rows are records (`config.rows: "records"`, see @lydie/contract). The
// page view asks these to leave out what a sheet and its rows do not have: the page head on a
// sheet, the body on a row.
import { isSheet } from "@lydie/contract";
import { useMemo } from "react";

import { useQuery, useWorkspace } from "./react.tsx";

// The workspace's sheet ids (the live `database.list` every database icon already shares).
export function useSheetIds(enabled = true): ReadonlySet<string> {
  const workspace = useWorkspace();
  const { data } = useQuery(
    "database.list",
    enabled ? { workspaceId: workspace.workspaceId } : null,
  );
  return useMemo(() => new Set(data.filter((d) => isSheet(d.config)).map((d) => d.id)), [data]);
}

export function useIsSheet(id: string | null | undefined): boolean {
  return useSheetIds(Boolean(id)).has(id ?? "");
}
