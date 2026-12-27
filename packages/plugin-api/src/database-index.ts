// The workspace's databases from the live `database.list`, for `useIsDatabase` and `useDatabaseIds`.
import type { DatabaseSummaryRow } from "./backend.ts";
import { useQuerySelect, useWorkspace } from "./react.tsx";

// Built once per `database.list` result and shared by every icon and page that asks.
const indexes = new WeakMap<readonly DatabaseSummaryRow[], ReadonlySet<string>>();

function indexOf(list: readonly DatabaseSummaryRow[]): ReadonlySet<string> {
  let index = indexes.get(list);
  if (!index) {
    index = new Set(list.map((d) => d.id));
    indexes.set(list, index);
  }
  return index;
}

// The ids of the workspace's databases (the live `database.list`); empty when not `enabled`.
export function useDatabaseIndex(enabled = true): ReadonlySet<string> {
  const workspace = useWorkspace();
  return useQuerySelect(
    "database.list",
    enabled ? { workspaceId: workspace.workspaceId } : null,
    (state) => indexOf(state.data),
  );
}

// Whether `id` is a database; re-renders only when that answer changes.
export function useIsInDatabaseIndex(id: string | null | undefined): boolean {
  const workspace = useWorkspace();
  return useQuerySelect(
    "database.list",
    id ? { workspaceId: workspace.workspaceId } : null,
    (state) => (id ? indexOf(state.data).has(id) : false),
  );
}
