import type { LiveState, StoreQuery } from "@lydie/store";
import type { Observable, SessionState, SyncStatus } from "@lydie/sync";
import { createContext, use, useLayoutEffect, useSyncExternalStore } from "react";

import type { Core } from "./core-host";
import type { LiveEntry } from "./live-cache";
import type { TreeState } from "./page-tree";
import { cloud } from "./session-native";

export const CoreContext = createContext<Core | null>(null);

export function useCore(): Core {
  const core = use(CoreContext);
  if (!core) throw new Error("useCore must be used inside <CoreContext>");
  return core;
}

const NOTHING: LiveState<never> = { data: [], isLoading: true, error: undefined };
const nothing: LiveEntry<never> = { getSnapshot: () => NOTHING, subscribe: () => () => {} };

// Null: nothing to ask yet.
export function useLive<T>(query: StoreQuery<T> | null): LiveState<T> {
  const { live } = useCore();
  const entry: LiveEntry<T> = query ? live.get(query) : nothing;
  return useSyncExternalStore(entry.subscribe, entry.getSnapshot);
}

export function usePageTree(): TreeState {
  const { tree, hosted } = useCore();
  const account = useAccount();
  const me = hosted && account.status !== "signed-out" ? account.user.id : null;
  // Before the first paint, so the pages do not show as one list first.
  useLayoutEffect(() => {
    if (me) tree.signedInAs(me);
  }, [tree, me]);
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
