import type {
  DatabaseDefinition,
  DatabaseView,
  Document,
  GroupKey,
  ViewRow,
} from "@lydie/contract";
import { chartQuery, pageRowViewParams } from "@lydie/contract/collection";
import type { ViewParams, ViewWindowState } from "@lydie/contract/collection";
import { localToday, queries } from "@lydie/store";
import type { LiveState } from "@lydie/store";
import { useEffect, useState, useSyncExternalStore } from "react";
import { AppState } from "react-native";

import { createCollectionList, createViewReader, listParams, openView } from "./collection";
import type { Asking, CollectionList, CollectionListState } from "./collection";
import { createChartReader } from "./collection-chart";
import type { ChartState } from "./collection-chart";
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

export function useCollectionList(
  definition: DatabaseDefinition,
  view: DatabaseView,
  search: string,
): CollectionListState & { list: CollectionList } {
  const { live } = useCore();
  // Another view starts empty: its columns do not belong on the rows of the one before.
  const [held, setHeld] = useState(() => ({ viewId: view.id, list: createCollectionList(live) }));
  if (held.viewId !== view.id) setHeld({ viewId: view.id, list: createCollectionList(live) });
  const { list } = held;
  // A closed group would hide what the search found.
  const closed = search ? [] : (view.config.groupBy?.collapsed ?? []);
  const question = JSON.stringify([listParams(definition, view, useAsking(), search), closed]);
  useEffect(() => {
    list.ask(...(JSON.parse(question) as [ViewParams, GroupKey[]]));
  }, [list, question]);
  return { ...useSyncExternalStore(list.subscribe, list.getSnapshot), list };
}

export function useChart(
  definition: DatabaseDefinition,
  view: DatabaseView,
  search: string,
): ChartState {
  const { live } = useCore();
  const [reader] = useState(() => createChartReader(live));
  const asking = useAsking();
  useEffect(() => {
    const params = listParams(definition, view, asking, search);
    reader.ask({
      query: chartQuery(definition, view, params, asking.today),
      settings: view.config.layout.chart,
      today: asking.today,
    });
  });
  return useSyncExternalStore(reader.subscribe, reader.getSnapshot);
}
