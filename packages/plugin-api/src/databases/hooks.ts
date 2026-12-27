import type {
  DatabaseDefinition,
  ViewGroup,
  ViewRow,
  ViewSummaries,
  ViewType,
} from "@lydie/contract";
import { useState, useSyncExternalStore } from "react";

import type { DatabaseViewItem, DatabaseViewParams, LiveHandle, LiveState } from "../backend.ts";
import { useBackend, useQuery } from "../react.tsx";

// A database's settings, properties and views; null while loading or when `id` is not a
// (live) database.
export function useDatabase(id: string | null): {
  definition: DatabaseDefinition | null;
  isLoading: boolean;
  error: Error | undefined;
} {
  const state = useQuery("database.get", id ? { id } : null);
  return { definition: state.data[0] ?? null, isLoading: state.isLoading, error: state.error };
}

export type ViewWindowState = {
  // The window's rows, in order; `rows[i]` is row `offset + i` of the whole result.
  rows: readonly ViewRow[];
  offset: number;
  // Rows matching the view (all groups).
  total: number;
  // Every group (and sub-group) with its count and the position of its first row.
  groups: readonly ViewGroup[];
  viewType: ViewType | null;
  // With `aggregates`: the view's summaries the backend computed (null: none, compute them from
  // the rows); each group carries its own in `summaries` when the view is grouped once.
  summaries: ViewSummaries | null;
  // The query this result answers: the previous one while a new one loads, null before the first.
  answers: DatabaseViewParams | null;
  // Nothing to show yet (first load).
  isLoading: boolean;
  error: Error | undefined;
};

const EMPTY: ViewWindowState = Object.freeze({
  rows: Object.freeze([]) as readonly ViewRow[],
  offset: 0,
  total: 0,
  groups: Object.freeze([]) as readonly ViewGroup[],
  viewType: null,
  summaries: null,
  answers: null,
  isLoading: true,
  error: undefined,
});

const IDLE_STATE: LiveState<DatabaseViewItem> = Object.freeze({
  data: Object.freeze([]) as readonly DatabaseViewItem[],
  isLoading: false,
  error: undefined,
});

const IDLE_HANDLE: LiveHandle<DatabaseViewItem> = {
  key: "idle",
  getSnapshot: () => IDLE_STATE,
  subscribe: () => () => {},
};

function toWindow(
  state: LiveState<DatabaseViewItem>,
  params: DatabaseViewParams | null,
): ViewWindowState {
  const rows: ViewRow[] = [];
  const groups: ViewGroup[] = [];
  let total = 0;
  let offset = 0;
  let viewType: ViewType | null = null;
  let summaries: ViewSummaries | null = null;
  for (const item of state.data) {
    if (item.kind === "row") rows.push(item.row);
    else if (item.kind === "group") groups.push(item.group);
    else {
      total = item.total;
      offset = item.offset;
      viewType = item.viewType;
      summaries = item.summaries ?? null;
    }
  }
  return {
    rows,
    offset,
    total,
    groups,
    viewType,
    summaries,
    answers: state.isLoading ? null : params,
    isLoading: state.isLoading,
    error: state.error,
  };
}

// The snapshot `useDatabaseView` returns for a handle's state: the same object while the state is,
// and while a new query of the same database loads the last result that had data.
export function createWindowCache() {
  let key = "";
  let state: LiveState<DatabaseViewItem> | null = null;
  let result = EMPTY;
  let ready: { databaseId: string | null; window: ViewWindowState } | null = null;
  return (
    handle: LiveHandle<DatabaseViewItem>,
    params: DatabaseViewParams | null,
  ): ViewWindowState => {
    const databaseId = params?.databaseId ?? null;
    const next = handle.getSnapshot();
    if (key === handle.key && state === next) return result;
    key = handle.key;
    state = next;
    if (ready && ready.databaseId !== databaseId) ready = null;
    if (next.isLoading && ready) {
      result = ready.window;
    } else {
      result = toWindow(next, params);
      if (!next.isLoading && !next.error) ready = { databaseId, window: result };
    }
    return result;
  };
}

// A live window of a database view. When the params change (scrolling to another window, a new
// filter) the previous result stays until the new one arrives, so nothing flashes empty.
// Unchanged rows keep their identity across emissions.
export function useDatabaseView(params: DatabaseViewParams | null): ViewWindowState {
  const backend = useBackend();
  const handle = params ? backend.live("database.view", params) : IDLE_HANDLE;
  const [snapshotOf] = useState(createWindowCache);
  const getSnapshot = () => snapshotOf(handle, params);
  return useSyncExternalStore(handle.subscribe, getSnapshot, getSnapshot);
}

// The view a page's own row is read from (its computed values: relation titles, rollups,
// formulas): rows with its title, pick it by id. The properties panel reads it and `prefetchDoc`
// starts it, so both must ask for the same query.
export function pageRowViewParams(
  definition: DatabaseDefinition,
  doc: { title: string },
): DatabaseViewParams | null {
  const title = definition.properties.find((p) => p.type === "title");
  if (!title) return null;
  return {
    databaseId: definition.database.id,
    view: {
      config: {
        filter: { type: "condition", propertyId: title.id, op: "eq", value: doc.title },
        groupBy: null,
        subGroupBy: null,
        sorts: [],
      },
    },
    window: { offset: 0, limit: 50 },
  };
}

const WINDOW = 1000;

export type ViewRowsState = {
  // Every row of the view, in order (a row in several groups once per group).
  rows: readonly ViewRow[];
  total: number;
  groups: readonly ViewGroup[];
  // Nothing to show yet (first load); afterwards the last complete result stays while a new
  // query loads.
  isLoading: boolean;
  error: Error | undefined;
};

const LOADING_ROWS: ViewRowsState = Object.freeze({
  rows: Object.freeze([]) as readonly ViewRow[],
  total: 0,
  groups: Object.freeze([]) as readonly ViewGroup[],
  isLoading: true,
  error: undefined,
});

function createRowsCache() {
  let shape: ViewWindowState | null = null;
  let states: readonly LiveState<DatabaseViewItem>[] = [];
  let result = LOADING_ROWS;
  let ready: ViewRowsState | null = null;
  return (
    nextShape: ViewWindowState,
    handles: readonly LiveHandle<DatabaseViewItem>[],
  ): ViewRowsState => {
    const next = handles.map((h) => h.getSnapshot());
    if (
      nextShape === shape &&
      next.length === states.length &&
      next.every((state, i) => state === states[i])
    )
      return result;
    shape = nextShape;
    states = next;
    const error = nextShape.error ?? next.find((state) => state.error)?.error;
    if (!error && (nextShape.isLoading || next.some((state) => state.isLoading))) {
      result = ready ?? LOADING_ROWS;
      return result;
    }
    const windows = next.map((state) => toWindow(state, null));
    result = {
      rows: windows.flatMap((w) => w.rows),
      total: nextShape.total,
      groups: windows[0]?.groups ?? nextShape.groups,
      isLoading: false,
      error,
    };
    if (!error) ready = result;
    return result;
  };
}

// Every row of a view, live: read in windows of 1,000 (the most one query returns), each a live
// query of its own, so an edit to any row arrives. For what needs them all at once, when the
// backend did not compute it (`aggregates`): a formula column's summary, a chart's sums of a
// rollup. A `window` in `params` gives its group or range; the hook sets the offset and limit.
export function useViewRows(params: DatabaseViewParams | null): ViewRowsState {
  const backend = useBackend();
  const scope = params?.window;
  const shape = useDatabaseView(
    params ? { ...params, window: { ...scope, offset: 0, limit: 0 } } : null,
  );
  const count = params && !shape.isLoading ? Math.ceil(shape.total / WINDOW) : 0;
  const handles = Array.from({ length: count }, (_, i) =>
    backend.live("database.view", {
      ...params!,
      window: { ...scope, offset: i * WINDOW, limit: WINDOW },
    }),
  );
  const [snapshotOf] = useState(createRowsCache);
  const subscribe = (listener: () => void) => {
    const offs = handles.map((h) => h.subscribe(listener));
    return () => {
      for (const off of offs) off();
    };
  };
  const getSnapshot = () => (params ? snapshotOf(shape, handles) : LOADING_ROWS);
  return useSyncExternalStore(subscribe, getSnapshot, getSnapshot);
}
