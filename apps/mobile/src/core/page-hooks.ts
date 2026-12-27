// The screens over the page tree, as hooks: each opens its driver over the workspace that is open.
import { homeScreen, movePageScreen, searchScreen, trashScreen } from "@lydie/contract/screens";
import type {
  HomeContext,
  HomeScreen,
  HomeState,
  MovePageScreen,
  MovePageState,
  PagePorts,
  Screen,
  SearchScreen,
  SearchState,
  SyncState,
  TrashScreen,
  TrashState,
} from "@lydie/contract/screens";
import type { SyncStatus } from "@lydie/sync";
import { useEffect, useState, useSyncExternalStore } from "react";

import type { Core } from "./core-host";
import { useInboxCount } from "./inbox-hooks";
import { pagePorts, searchPorts, settable } from "./page-ports";
import { useAccount, useCore, useSyncStatus } from "./react";
import { cloud } from "./session-native";

const signedIn = () => {
  const account = cloud?.session.state.get();
  return account && account.status !== "signed-out" ? account.user.id : null;
};

export const portsOf = (core: Core): PagePorts =>
  pagePorts(core, () => ({
    me: core.hosted ? signedIn() : null,
    api: cloud?.session.api ?? null,
  }));

export const useScreenState = <State>(screen: Screen<State, never, unknown>): State =>
  useSyncExternalStore(screen.subscribe, () => screen.state);

// Without what changes with every byte sent.
function syncOf(status: SyncStatus | null): SyncState | null {
  if (!status) return null;
  const { state, pendingOperations, rejected, outdated, awaitingFirstSync } = status;
  return { state, pendingOperations, rejected, outdated, awaitingFirstSync };
}

export function useHome(): { state: HomeState; screen: HomeScreen } {
  const core = useCore();
  const account = useAccount();
  const now: HomeContext = {
    me: core.hosted && account.status !== "signed-out" ? account.user.id : null,
    canSwitch: cloud !== null,
    unread: useInboxCount(),
    sync: syncOf(useSyncStatus()),
  };
  const [context] = useState(() => settable(now));
  const [screen] = useState(() => homeScreen({ ...portsOf(core), context }));
  useEffect(() => context.set(now));
  return { state: useScreenState(screen), screen };
}

export function useMovePage(id: string): { state: MovePageState; screen: MovePageScreen } {
  const core = useCore();
  const [screen] = useState(() => movePageScreen(id, { ...portsOf(core), ...searchPorts(core) }));
  useEffect(() => () => screen.close(), [screen]);
  return { state: useScreenState(screen), screen };
}

export function useTrash(): { state: TrashState; screen: TrashScreen } {
  const core = useCore();
  const [screen] = useState(() =>
    trashScreen({
      ...portsOf(core),
      dayText: (timestamp) =>
        new Date(timestamp).toLocaleDateString(undefined, { month: "short", day: "numeric" }),
    }),
  );
  return { state: useScreenState(screen), screen };
}

export function useSearch(text: string): { state: SearchState; screen: SearchScreen } {
  const core = useCore();
  const [screen] = useState(() =>
    searchScreen(
      {
        ...portsOf(core),
        ...searchPorts(core),
        prefetch: (ids) => core.hosted?.prefetch(ids),
      },
      text,
    ),
  );
  useEffect(() => screen.dispatch({ type: "search", text }), [screen, text]);
  return { state: useScreenState(screen), screen };
}
