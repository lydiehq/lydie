import {
  collectionViewsScreen,
  moveCardScreen,
  onlyReads,
  viewOptionsScreen,
} from "@lydie/contract/screens";
import type {
  CollectionScreen,
  CollectionState,
  CollectionViewsScreen,
  CollectionViewsState,
  MoveCardOpen,
  MoveCardScreen,
  MoveCardState,
  SheetPorts,
  ViewOptionsOpen,
  ViewOptionsScreen,
  ViewOptionsState,
} from "@lydie/contract/screens";
import { localToday, queries } from "@lydie/store";
import { useEffect, useState, useSyncExternalStore } from "react";
import { AppState } from "react-native";

import { createCollectionContext, openCollection } from "./collection";
import type { Asking } from "./collection";
import type { Names } from "./collection-row";
import { viewChoices } from "./collection-view";
import { pageReads } from "./page-reads";
import { useAccount, useCore, useLive } from "./react";
import { msLeftToday } from "./today";

function useToday(): string {
  const [today, setToday] = useState(localToday);
  useEffect(() => {
    let timer: ReturnType<typeof setTimeout>;
    const check = () => {
      clearTimeout(timer);
      setToday(localToday());
      timer = setTimeout(check, msLeftToday(new Date()));
    };
    check();
    // A timer does not run while the app is suspended.
    const foreground = AppState.addEventListener("change", (state) => {
      if (state === "active") check();
    });
    return () => {
      clearTimeout(timer);
      foreground.remove();
    };
  }, []);
  return today;
}

const ON_THIS_PHONE = "local";

export function useAsking(): Asking {
  const { hosted } = useCore();
  const account = useAccount();
  const today = useToday();
  const me = hosted && account.status !== "signed-out" ? account.user.id : ON_THIS_PHONE;
  return { me, today };
}

// The people a value can name: a hosted workspace's members, or whoever holds this phone.
export function useNames(): Names {
  const { workspaceId, hosted } = useCore();
  const { data } = useLive(queries.workspaceMembers(workspaceId));
  if (!hosted) return new Map([[ON_THIS_PHONE, "Me"]]);
  return new Map(
    data.map((member) => [member.userId, member.userName ?? member.userEmail ?? member.userId]),
  );
}

// The screen of a collection: what it shows, and what is said to it (@lydie/contract/screens).
export function useCollection(
  id: string,
  canEdit: boolean,
): { state: CollectionState; screen: CollectionScreen } {
  const core = useCore();
  const now = { ...useAsking(), names: useNames(), canEdit, hosted: core.hosted !== null };
  const [context] = useState(() => createCollectionContext(now));
  const [screen] = useState(() => openCollection(core, id, context));
  useEffect(() => context.set(now));
  return { state: useSyncExternalStore(screen.subscribe, () => screen.state), screen };
}

function useSheetPorts(collection: string): SheetPorts {
  const core = useCore();
  const { store, live, runtime, hosted } = core;
  const level = useLive(queries.myAccess(collection)).data[0]?.level;
  const now = {
    ...useAsking(),
    names: useNames(),
    canEdit: !onlyReads(level),
    hosted: hosted !== null,
  };
  const [context] = useState(() => createCollectionContext(now));
  useEffect(() => context.set(now));
  return {
    definition: live.definition,
    views: live,
    context,
    choices: viewChoices(store),
    writer: runtime,
  };
}

export function useCollectionViews(id: string): {
  state: CollectionViewsState;
  screen: CollectionViewsScreen;
} {
  const ports = useSheetPorts(id);
  const [screen] = useState(() => collectionViewsScreen(id, ports));
  return { state: useSyncExternalStore(screen.subscribe, () => screen.state), screen };
}

export function useViewOptions(open: ViewOptionsOpen): {
  state: ViewOptionsState;
  screen: ViewOptionsScreen;
} {
  const ports = useSheetPorts(open.collection);
  const [screen] = useState(() => viewOptionsScreen(open, ports));
  return { state: useSyncExternalStore(screen.subscribe, () => screen.state), screen };
}

export function useMoveCard(open: MoveCardOpen): { state: MoveCardState; screen: MoveCardScreen } {
  const { store, workspaceId } = useCore();
  const ports = useSheetPorts(open.collection);
  const [screen] = useState(() =>
    moveCardScreen(open, { ...ports, reads: pageReads(store, workspaceId) }),
  );
  return { state: useSyncExternalStore(screen.subscribe, () => screen.state), screen };
}
