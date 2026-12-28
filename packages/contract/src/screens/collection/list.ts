// A view read in windows: the rows near the screen, the total and the groups.
import {
  createWindowCache,
  dataWindow,
  FIRST_WINDOW,
  PENDING_SHAPE,
  shapeOf,
  tableItems,
} from "../../collection/index.ts";
import type {
  TableItem,
  ViewItemsState,
  ViewParams,
  ViewShape,
  ViewWindowState,
} from "../../collection/index.ts";
import type { GroupKey, ViewGroup, ViewRow } from "../../database/index.ts";
import { timeout } from "../screen.ts";
import type { LiveEntry, Wait } from "../screen.ts";

// Where views are read from: the same params give the same live query.
export type LiveViews = { view(params: ViewParams): LiveEntry<ViewItemsState> };

export type ListItem = Exclude<TableItem, { kind: "add" }>;

export type CollectionListState = {
  items: readonly ListItem[];
  // Every group that has pages, also a closed one.
  groups: readonly ViewGroup[];
  // By position in the view; only those near the screen are here.
  rowAt: (position: number) => ViewRow | undefined;
  isLoading: boolean;
  error: Error | undefined;
};

const LOADING: ViewItemsState = { data: [], isLoading: true, error: undefined };

export type ViewReader = {
  getSnapshot: () => ViewWindowState;
  subscribe: (listener: () => void) => () => void;
  // Another window, search or day: what is shown stays until the answer is here.
  ask: (params: ViewParams) => void;
};

export function createViewReader(live: LiveViews): ViewReader {
  const listeners = new Set<() => void>();
  const read = createWindowCache();
  let asked: ViewParams | null = null;
  let key = "";
  let entry: LiveEntry<ViewItemsState> | null = null;
  let off: (() => void) | null = null;
  const emit = () => {
    for (const listener of [...listeners]) listener();
  };
  const attach = () => {
    if (!asked) return;
    // From the cache again: the query may have closed since the last reader left.
    entry = live.view(asked);
    const before = off;
    off = listeners.size > 0 ? entry.subscribe(emit) : null;
    before?.();
  };
  return {
    getSnapshot: () => read({ key, getSnapshot: () => entry?.getSnapshot() ?? LOADING }, asked),
    subscribe(listener) {
      listeners.add(listener);
      if (listeners.size === 1) attach();
      return () => {
        listeners.delete(listener);
        if (listeners.size > 0) return;
        off?.();
        off = null;
      };
    },
    ask(params) {
      const next = JSON.stringify(params);
      if (next === key) return;
      key = next;
      asked = params;
      attach();
      emit();
    },
  };
}

export type CollectionList = {
  getSnapshot: () => CollectionListState;
  subscribe: (listener: () => void) => () => void;
  // The view to list, and the groups that start closed.
  ask: (params: ViewParams, closed?: readonly GroupKey[]) => void;
  // The items [start, end) are on screen: reads the rows around them.
  show: (start: number, end: number) => void;
  // Opens or closes a group.
  toggle: (group: GroupKey) => void;
};

// A view as the items of one list, reading a window of its rows around what is on screen.
// Windows whose groups disagree can send it back and forth: so many moves, and then not before a frame has
// passed, in which the one that was left hears of the change too.
const MOVES = 2;
const FRAME_MS = 16;

export function createCollectionList(live: LiveViews, wait: Wait = timeout): CollectionList {
  const listeners = new Set<() => void>();
  const reader = createViewReader(live);
  let params: ViewParams | null = null;
  let collapsed = new Set<GroupKey>();
  let shape: ViewShape = PENDING_SHAPE;
  let items: ListItem[] = [];
  let range = { start: 0, end: 0 };
  let asked = FIRST_WINDOW;
  let moves = 0;
  let cancel: (() => void) | null = null;
  let off: (() => void) | null = null;
  let window: ViewWindowState | null = null;
  let state: CollectionListState = {
    items,
    groups: [],
    rowAt: () => undefined,
    isLoading: true,
    error: undefined,
  };

  const layOut = () => {
    items = tableItems(shape.total, shape.groups, shape.groups.length > 0, [...collapsed]).filter(
      (item): item is ListItem =>
        item.kind !== "add" && !(item.kind === "group" && item.group.count === 0),
    );
  };

  const ask = () => {
    if (!params) return;
    asked = dataWindow(asked, items, range.start, range.end);
    reader.ask({ ...params, window: asked });
  };

  // Asking tells `update` before it returns, so this is entered again from within.
  const follow = () => {
    if (moves === MOVES) {
      if (listeners.size === 0) return;
      cancel ??= wait(FRAME_MS, () => {
        cancel = null;
        ask();
        update();
      });
      return;
    }
    moves++;
    ask();
    moves--;
  };

  const refresh = (): boolean => {
    let result = reader.getSnapshot();
    const next = shapeOf(shape, result);
    if (next !== shape) {
      shape = next;
      layOut();
      follow();
      result = reader.getSnapshot();
    }
    if (result === window && items === state.items) return false;
    window = result;
    const { rows, offset, isLoading, error } = result;
    state = {
      items,
      groups: shape.groups,
      rowAt: (position) => rows[position - offset],
      isLoading,
      error,
    };
    return true;
  };

  function update() {
    if (!refresh()) return;
    for (const listener of [...listeners]) listener();
  }

  return {
    getSnapshot: () => state,
    subscribe(listener) {
      listeners.add(listener);
      if (listeners.size === 1) {
        off = reader.subscribe(update);
        refresh();
      }
      return () => {
        listeners.delete(listener);
        if (listeners.size > 0) return;
        off?.();
        off = null;
        cancel?.();
        cancel = null;
      };
    },
    ask(next, closed = []) {
      params = next;
      collapsed = new Set(closed);
      layOut();
      ask();
      update();
    },
    show(start, end) {
      if (start === range.start && end === range.end) return;
      range = { start, end };
      ask();
      update();
    },
    toggle(group) {
      if (!collapsed.delete(group)) collapsed.add(group);
      layOut();
      ask();
      update();
    },
  };
}
