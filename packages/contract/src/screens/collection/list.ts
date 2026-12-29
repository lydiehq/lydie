// A view read in windows: the rows near the screen, the total and the groups.
import {
  createWindowCache,
  dataWindow,
  FIRST_WINDOW,
  PENDING_SHAPE,
  shapeOf,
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

// The headings and rows as one list, worked out where it is looked at: a view can have 50,000 pages, and
// an object for each took longer than reading and drawing those on screen.
export type ListItems = {
  length: number;
  slice(start?: number, end?: number): ListItem[];
  // Whether the row at this place in the view is among them, and not in a closed group.
  hasRow(position: number): boolean;
};

type Part = { group: ViewGroup | null; first: number; start: number; rows: number };

function listItems(shape: ViewShape, collapsed: ReadonlySet<GroupKey>): ListItems {
  const parts: Part[] = [];
  let length = 0;
  if (shape.groups.length === 0) {
    parts.push({ group: null, first: 0, start: 0, rows: shape.total });
    length = shape.total;
  }
  for (const group of shape.groups) {
    if (group.subKey !== null || group.count === 0) continue;
    const rows = collapsed.has(group.key) ? 0 : group.count;
    parts.push({ group, first: length, start: group.start, rows });
    length += rows + 1;
  }
  // The last part that begins at `index` or before it.
  const partAt = (index: number) => {
    let low = 0;
    let high = parts.length - 1;
    while (low < high) {
      const middle = Math.ceil((low + high) / 2);
      if (parts[middle]!.first <= index) low = middle;
      else high = middle - 1;
    }
    return low;
  };
  return {
    length,
    slice(start = 0, end = length) {
      const items: ListItem[] = [];
      const last = Math.min(end, length);
      let index = Math.max(0, start);
      for (let at = partAt(index); index < last; at++) {
        const { group, first, start: from, rows } = parts[at]!;
        if (group && index === first) {
          items.push({ kind: "group", group, collapsed: collapsed.has(group.key) });
          index++;
        }
        const top = first + (group ? 1 : 0);
        for (; index < last && index < top + rows; index++)
          items.push({
            kind: "row",
            position: from + index - top,
            group: group ? group.key : null,
          });
      }
      return items;
    },
    hasRow: (position) =>
      parts.some(({ start, rows }) => position >= start && position < start + rows),
  };
}

export type CollectionListState = {
  items: ListItems;
  // The groups that are closed.
  closed: ReadonlySet<GroupKey>;
  // Every group that has pages, also a closed one.
  groups: readonly ViewGroup[];
  // By position in the view; only those near the screen are here.
  rowAt: (position: number) => ViewRow | undefined;
  // Of the rows that are here, one that is listed.
  find: (id: string) => ViewRow | undefined;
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
  let closed: ReadonlySet<GroupKey> = new Set();
  let items = listItems({ ...PENDING_SHAPE, groups: [] }, closed);
  let range = { start: 0, end: 0 };
  let asked = FIRST_WINDOW;
  let moves = 0;
  let cancel: (() => void) | null = null;
  let off: (() => void) | null = null;
  let window: ViewWindowState | null = null;
  let state: CollectionListState = {
    items,
    closed,
    groups: [],
    rowAt: () => undefined,
    find: () => undefined,
    isLoading: true,
    error: undefined,
  };

  const layOut = () => {
    closed = new Set(collapsed);
    items = listItems(shape, closed);
  };

  const ask = () => {
    if (!params) return;
    const seen = items.slice(range.start, range.end);
    asked = dataWindow(asked, seen, 0, seen.length);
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
    const now = items;
    state = {
      items,
      closed,
      groups: shape.groups,
      rowAt: (position) => rows[position - offset],
      find: (id) => rows.find((row, i) => row.id === id && now.hasRow(offset + i)),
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
