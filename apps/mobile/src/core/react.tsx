import type { LiveState, StoreQuery } from "@lydie/store";
import { createContext, use, useSyncExternalStore } from "react";

import type { Core } from "./core";
import type { TreeState } from "./page-tree";

export const CoreContext = createContext<Core | null>(null);

export function useCore(): Core {
  const core = use(CoreContext);
  if (!core) throw new Error("useCore must be used inside <CoreContext>");
  return core;
}

export function useLive<T>(query: StoreQuery<T>): LiveState<T> {
  const entry = useCore().live.get(query);
  return useSyncExternalStore(entry.subscribe, entry.getSnapshot);
}

export function usePageTree(): TreeState {
  const { tree } = useCore();
  return useSyncExternalStore(tree.subscribe, tree.getSnapshot);
}
