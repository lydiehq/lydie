import type { DatabaseDefinition, ViewGroup, ViewRow } from "@lydie/contract";
import { canStandIn, createWindowCache, toWindow } from "@lydie/contract/collection";
import type { ViewWindowState } from "@lydie/contract/collection";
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

// A live window of a database view. When the params change (scrolling to another window, a new
// filter) the previous result stays until the new one arrives, so nothing flashes empty; not that
// of another view or other groups (`canStandIn`).
// Unchanged rows keep their identity across emissions.
export function useDatabaseView(params: DatabaseViewParams | null): ViewWindowState {
  const backend = useBackend();
  const handle = params ? backend.live("database.view", params) : IDLE_HANDLE;
  const [snapshotOf] = useState(createWindowCache);
  const getSnapshot = () => snapshotOf(handle, params);
  return useSyncExternalStore(handle.subscribe, getSnapshot, getSnapshot);
}

const WINDOW = 1000;

export type ViewRowsState = {
  // Every row of the view, in order (a row in several groups once per group).
  rows: readonly ViewRow[];
  total: number;
  groups: readonly ViewGroup[];
  // Nothing to show yet; afterwards the last complete result stays while a new query of the same
  // groups loads.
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
  let ready: { params: DatabaseViewParams; rows: ViewRowsState } | null = null;
  return (
    params: DatabaseViewParams,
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
      result = ready && canStandIn(ready.params, params) ? ready.rows : LOADING_ROWS;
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
    if (!error) ready = { params, rows: result };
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
  const getSnapshot = () => (params ? snapshotOf(params, shape, handles) : LOADING_ROWS);
  return useSyncExternalStore(subscribe, getSnapshot, getSnapshot);
}
