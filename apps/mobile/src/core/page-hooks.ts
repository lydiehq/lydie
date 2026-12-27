// The screens over the page tree, as hooks: each opens its driver over the workspace that is open.
import {
  commentsScreen,
  editPropertyScreen,
  homeScreen,
  inboxScreen,
  movePageScreen,
  pageHeadScreen,
  pagePropertiesScreen,
  searchScreen,
  trashScreen,
} from "@lydie/contract/screens";
import type {
  CommentsOpen,
  CommentsScreen,
  CommentsState,
  EditPropertyOpen,
  EditPropertyScreen,
  EditPropertyState,
  HomeContext,
  HomeScreen,
  HomeState,
  InboxContext,
  InboxScreen,
  InboxState,
  MovePageScreen,
  MovePageState,
  PageHeadPorts,
  PageHeadScreen,
  PageHeadState,
  PagePorts,
  PagePropertiesScreen,
  PagePropertiesState,
  Screen,
  SearchScreen,
  SearchState,
  SyncState,
  TrashScreen,
  TrashState,
} from "@lydie/contract/screens";
import type { SyncStatus } from "@lydie/sync";
import { useEffect, useState, useSyncExternalStore } from "react";

import { clock } from "./clock";
import { createCollectionContext } from "./collection";
import { useAsking, useNames } from "./collection-hooks";
import type { Core } from "./core-host";
import { useInboxCount } from "./inbox-hooks";
import { push } from "./inbox-push-native";
import { pagePorts, searchPorts, settable } from "./page-ports";
import { useAccount, useCore, useSyncStatus } from "./react";
import { cloud } from "./session-native";
import { useMe } from "./threads-hooks";
import { threadsViewOf } from "./threads-view";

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
export function syncOf(status: SyncStatus | null): SyncState | null {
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

// Who looks at a page's values.
function useValuesPorts(): PageHeadPorts {
  const core = useCore();
  const now = { ...useAsking(), names: useNames(), canEdit: true, hosted: core.hosted !== null };
  const [context] = useState(() => createCollectionContext(now));
  useEffect(() => context.set(now));
  return { ...portsOf(core), views: core.live, context };
}

export function usePageHead(id: string): { state: PageHeadState; screen: PageHeadScreen } {
  const ports = useValuesPorts();
  const [screen] = useState(() => pageHeadScreen(id, ports));
  return { state: useScreenState(screen), screen };
}

export function usePageProperties(id: string): {
  state: PagePropertiesState;
  screen: PagePropertiesScreen;
} {
  const ports = useValuesPorts();
  const [screen] = useState(() => pagePropertiesScreen(id, ports));
  return { state: useScreenState(screen), screen };
}

export function useEditProperty(open: EditPropertyOpen): {
  state: EditPropertyState;
  screen: EditPropertyScreen;
} {
  const ports = useValuesPorts();
  const [screen] = useState(() => editPropertyScreen(open, ports));
  return { state: useScreenState(screen), screen };
}

const never = () => () => {};

export function useInboxScreen(): { state: InboxState; screen: InboxScreen } {
  const { hosted } = useCore();
  const asked = useSyncExternalStore(push?.state.subscribe ?? never, () => push?.state.get());
  useEffect(() => {
    push?.check().catch((error: unknown) => console.warn("Notifications", error));
  }, []);
  const now: InboxContext = {
    me: useMe(),
    names: useNames(),
    notifications: asked === "off" || asked === "denied" ? asked : null,
  };
  const [context] = useState(() => settable(now));
  const [screen] = useState(() => inboxScreen({ ...clock, inbox: hosted?.inbox ?? null, context }));
  useEffect(() => context.set(now));
  return { state: useScreenState(screen), screen };
}

export function useComments(open: CommentsOpen): { state: CommentsState; screen: CommentsScreen } {
  const core = useCore();
  const now = { me: useMe(), names: useNames() };
  const [context] = useState(() => settable(now));
  const [screen] = useState(() =>
    commentsScreen(open, {
      ...portsOf(core),
      ...clock,
      context,
      view: threadsViewOf(open.page),
    }),
  );
  useEffect(() => context.set(now));
  return { state: useScreenState(screen), screen };
}
