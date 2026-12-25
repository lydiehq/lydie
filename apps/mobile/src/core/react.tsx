import type { LiveState, StoreQuery } from "@lydie/store";
import type { Observable, SessionState, SyncStatus } from "@lydie/sync";
import { createContext, use, useSyncExternalStore } from "react";

import type { Core } from "./core-host";
import type { TreeState } from "./page-tree";
import { cloud } from "./session-native";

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

const noSubscription = () => () => {};

function useObservable<T>(source: Observable<T> | null | undefined): T | null {
  return useSyncExternalStore(
    source?.subscribe ?? noSubscription,
    source ? source.get : () => null,
  );
}

const SIGNED_OUT: SessionState = { status: "signed-out" };

export function useAccount(): SessionState {
  return useObservable(cloud?.session.state) ?? SIGNED_OUT;
}

// Null on the notes on this phone.
export function useSyncStatus(): SyncStatus | null {
  return useObservable(useCore().hosted?.status);
}
