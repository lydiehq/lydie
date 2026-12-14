// The workspace's databases from the live `database.list`, for `useIsDatabase` and `useIsSheet`.
import { isSheet } from "@lydie/contract";

import type { DatabaseSummaryRow } from "./backend.ts";
import { useQuerySelect, useWorkspace } from "./react.tsx";

type DatabaseIndex = { all: ReadonlySet<string>; sheets: ReadonlySet<string> };

// Built once per `database.list` result and shared by every icon and page that asks.
const indexes = new WeakMap<readonly DatabaseSummaryRow[], DatabaseIndex>();

function indexOf(list: readonly DatabaseSummaryRow[]): DatabaseIndex {
  let index = indexes.get(list);
  if (!index) {
    index = {
      all: new Set(list.map((d) => d.id)),
      sheets: new Set(list.filter((d) => isSheet(d.config)).map((d) => d.id)),
    };
    indexes.set(list, index);
  }
  return index;
}

// The workspace's databases (the live `database.list`), as sets of ids; empty when not `enabled`.
export function useDatabaseIndex(enabled = true): DatabaseIndex {
  const workspace = useWorkspace();
  return useQuerySelect(
    "database.list",
    enabled ? { workspaceId: workspace.workspaceId } : null,
    (state) => indexOf(state.data),
  );
}

// Whether `id` is a database (`kind` "any") or a sheet; re-renders only when that answer changes.
export function useIsDatabaseKind(id: string | null | undefined, kind: "any" | "sheet"): boolean {
  const workspace = useWorkspace();
  return useQuerySelect(
    "database.list",
    id ? { workspaceId: workspace.workspaceId } : null,
    (state) => {
      if (!id) return false;
      const index = indexOf(state.data);
      return (kind === "sheet" ? index.sheets : index.all).has(id);
    },
  );
}
