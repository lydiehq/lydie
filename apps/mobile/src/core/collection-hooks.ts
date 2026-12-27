import type { DatabaseDefinition, DatabaseView, Document, ViewRow } from "@lydie/contract";
import { pageRowViewParams } from "@lydie/contract/collection";
import type { ViewParams, ViewWindowState } from "@lydie/contract/collection";
import type { CollectionScreen, CollectionState } from "@lydie/contract/screens";
import { localToday, queries } from "@lydie/store";
import type { LiveState } from "@lydie/store";
import { useEffect, useState, useSyncExternalStore } from "react";
import { AppState } from "react-native";

import { createCollectionContext, createViewReader, openCollection, openView } from "./collection";
import type { Asking } from "./collection";
import { pageRow } from "./collection-row";
import type { Names } from "./collection-row";
import { shownView, viewChoices } from "./collection-view";
import type { LiveEntry } from "./live-cache";
import { useAccount, useCore, useLive } from "./react";
import { msLeftToday } from "./today";

const NO_PAGE: LiveState<DatabaseDefinition> = { data: [], isLoading: false, error: undefined };
const noPage: LiveEntry<DatabaseDefinition> = {
  getSnapshot: () => NO_PAGE,
  subscribe: () => () => {},
};

// One row while the page is a collection, none otherwise. Null: no page to ask about.
export function useDefinition(id: string | null): LiveState<DatabaseDefinition> {
  const { live } = useCore();
  const entry = id === null ? noPage : live.definition(id);
  return useSyncExternalStore(entry.subscribe, entry.getSnapshot);
}

export type OpenView = {
  // As it is saved, and as it is shown here.
  saved: DatabaseView | null;
  view: DatabaseView | null;
  edited: boolean;
  // What was chosen here is being read.
  isLoading: boolean;
};

// The view of a collection that is open on this phone, or the one named.
export function useOpenView(definition: DatabaseDefinition, viewId?: string): OpenView {
  const { store } = useCore();
  const choices = viewChoices(store);
  const { id } = definition.database;
  const chosen = useSyncExternalStore(choices.subscribe, () => choices.get(id));
  const saved = chosen ? openView(definition, viewId ?? chosen.viewId) : null;
  useEffect(() => {
    void choices.load(id);
  }, [choices, id]);
  useEffect(() => {
    if (saved) choices.settle(saved);
  }, [choices, saved]);
  const shown = saved ? shownView(saved, chosen?.personal[saved.id]) : null;
  return {
    saved,
    view: shown?.view ?? null,
    edited: shown?.edited ?? false,
    isLoading: chosen === null,
  };
}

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

// A window of a view, live. What is shown stays while another is read. Null: nothing to ask yet.
export function useViewWindow(params: ViewParams | null): ViewWindowState {
  const { live } = useCore();
  const [reader] = useState(() => createViewReader(live));
  const question = JSON.stringify(params);
  useEffect(() => {
    const asked = JSON.parse(question) as ViewParams | null;
    if (asked) reader.ask(asked);
  }, [reader, question]);
  return useSyncExternalStore(reader.subscribe, reader.getSnapshot);
}

// A page as a row of its collection, with what is computed from its values.
export function useRow(definition: DatabaseDefinition, page: Document): ViewRow {
  const { rows } = useViewWindow({ ...pageRowViewParams(definition, page), ...useAsking() });
  return pageRow(page, rows);
}

// The screen of a collection: what it shows, and what is said to it (@lydie/contract/screens).
export function useCollection(
  definition: DatabaseDefinition,
  canEdit: boolean,
): { state: CollectionState; screen: CollectionScreen } {
  const core = useCore();
  const now = { ...useAsking(), names: useNames(), canEdit, hosted: core.hosted !== null };
  const [context] = useState(() => createCollectionContext(now));
  const [screen] = useState(() => openCollection(core, definition.database.id, context));
  useEffect(() => context.set(now));
  return { state: useSyncExternalStore(screen.subscribe, () => screen.state), screen };
}
