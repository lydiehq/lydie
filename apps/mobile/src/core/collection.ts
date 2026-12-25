// A collection's views and rows on the phone, over the shared model in @lydie/contract/collection.
// Views are made on the desktop and used here: nothing in this file changes one.
import type {
  DatabaseDefinition,
  DatabaseProperty,
  DatabaseView,
  GroupKey,
  InputOf,
  Operations,
  PropertyValue,
  ViewRow,
} from "@lydie/contract";
import { isStoredType } from "@lydie/contract";
import {
  createWindowCache,
  dataWindow,
  effectiveDefault,
  PENDING_SHAPE,
  shapeOf,
  tableItems,
  titleProperty,
  visibleColumns,
  withSearch,
} from "@lydie/contract/collection";
import type {
  TableItem,
  ViewItem,
  ViewItemsState,
  ViewParams,
  ViewShape,
  ViewWindowState,
} from "@lydie/contract/collection";
import { uuid } from "@lydie/runtime";
import { queries } from "@lydie/store";
import type { Store } from "@lydie/store";

import type { Core } from "./core-host";
import type { LiveCache, LiveEntry } from "./live-cache";
import { UNTITLED } from "./pages";

// The desktop keeps the open view in each tab, so there is no choice of a device's to share.
const viewLayout = (databaseId: string) => `mobile-view:${databaseId}`;

export async function rememberedView(
  store: Pick<Store, "layouts">,
  databaseId: string,
): Promise<string | null> {
  const saved = await store.layouts.load(viewLayout(databaseId));
  return typeof saved === "string" ? saved : null;
}

export async function rememberView(
  store: Pick<Store, "layouts">,
  databaseId: string,
  viewId: string,
): Promise<void> {
  await store.layouts.save(viewLayout(databaseId), viewId);
}

// The view last open here, or the first when that one is gone.
export function openView(
  definition: DatabaseDefinition,
  chosen: string | null,
): DatabaseView | null {
  return definition.views.find((v) => v.id === chosen) ?? definition.views[0] ?? null;
}

// The date a calendar places its pages by: the view's, or the collection's first.
export function placingDate(
  { properties }: DatabaseDefinition,
  view: DatabaseView,
): DatabaseProperty | undefined {
  if (view.type !== "calendar") return undefined;
  return (
    properties.find((p) => p.id === view.config.layout.calendarPropertyId) ??
    properties.find((p) => p.type === "date")
  );
}

// What every query of a view depends on besides the view.
export type Asking = {
  // Who "me" filters mean.
  me: string;
  // The day relative dates count from: a query keeps the one it was asked with.
  today: string;
};

// The query of a view drawn as a list or a board, among the pages that match `search`.
export function listParams(
  definition: DatabaseDefinition,
  view: DatabaseView,
  { me, today }: Asking,
  search = "",
): ViewParams {
  const date = placingDate(definition, view);
  const uniqueIds = definition.properties.filter((p) => p.type === "uniqueId");
  const { filter } = view.config;
  const found = withSearch(filter, titleProperty(definition)?.id ?? null, search, uniqueIds);
  return {
    databaseId: view.databaseId,
    viewId: view.id,
    view: {
      config: {
        // A list has one level of groups; a board's lanes would repeat them.
        subGroupBy: null,
        ...(found === filter ? {} : { filter: found }),
        ...(date && view.config.sorts.length === 0
          ? { sorts: [{ propertyId: date.id, direction: "asc" }] }
          : {}),
      },
    },
    me,
    today,
  };
}

// Whether a page can be put in a group: a computed value cannot be set.
export function takesPages(grouping: DatabaseProperty | undefined): boolean {
  return grouping !== undefined && isStoredType(grouping.type);
}

// The properties a row shows under its title: the view's visible ones, but not what the group's
// header says already.
export function listProperties(
  definition: DatabaseDefinition,
  view: DatabaseView,
): DatabaseProperty[] {
  return visibleColumns(definition, view)
    .map((c) => c.property)
    .filter(
      (p) => p.type !== "title" && p.type !== "button" && p.id !== view.config.groupBy?.propertyId,
    );
}

export type ListItem = Exclude<TableItem, { kind: "add" }>;

export type CollectionListState = {
  items: readonly ListItem[];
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

export function createViewReader(live: Pick<LiveCache, "view">): ViewReader {
  const listeners = new Set<() => void>();
  const read = createWindowCache();
  let asked: ViewParams | null = null;
  let key = "";
  let entry: LiveEntry<ViewItem> | null = null;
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
export function createCollectionList(live: Pick<LiveCache, "view">): CollectionList {
  const listeners = new Set<() => void>();
  const reader = createViewReader(live);
  let params: ViewParams | null = null;
  let collapsed = new Set<GroupKey>();
  let shape: ViewShape = PENDING_SHAPE;
  let items: ListItem[] = [];
  let range = { start: 0, end: 0 };
  let off: (() => void) | null = null;
  let window: ViewWindowState | null = null;
  let state: CollectionListState = {
    items,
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

  // Without the total: a window cut to it would be another query as soon as the total is known.
  const ask = () => {
    if (params)
      reader.ask({ ...params, window: dataWindow(items, range.start, range.end, undefined) });
  };

  const refresh = (): boolean => {
    let result = reader.getSnapshot();
    const next = shapeOf(shape, result);
    if (next !== shape) {
      shape = next;
      layOut();
      ask();
      result = reader.getSnapshot();
    }
    if (result === window && items === state.items) return false;
    window = result;
    const { rows, offset, isLoading, error } = result;
    state = { items, rowAt: (position) => rows[position - offset], isLoading, error };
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

// `withoutText`: it has the template's properties only. A hosted template's text is not in this
// database, nor does the server add it.
export type CreatedRow = { withoutText: boolean };

// The collection's default template applies, as with "New" on the desktop, and so does what the
// view's filter and the group imply, unless `values` (by property id) says otherwise. The id is
// minted here, so the page can open at once.
export function createRow(
  core: Pick<Core, "store" | "runtime" | "hosted">,
  definition: DatabaseDefinition,
  input: { viewId?: string; group?: GroupKey; values?: Record<string, PropertyValue> } = {},
) {
  const { id: databaseId, config } = definition.database;
  const id = uuid();
  const create = async (): Promise<CreatedRow> => {
    const templates = await core.store.query(queries.databaseTemplates(databaseId));
    const templateId = effectiveDefault(templates, config.defaultTemplateId);
    await core.runtime.execute("database.createRow", {
      databaseId,
      id,
      title: UNTITLED,
      ...input,
      ...(templateId ? { templateId } : {}),
    });
    return { withoutText: core.hosted !== null && Boolean(templateId) };
  };
  return { id, created: create() };
}

// Values by property id; null clears one.
export async function setValues(
  core: Pick<Core, "runtime">,
  databaseId: string,
  rowIds: string[],
  values: Record<string, PropertyValue>,
): Promise<void> {
  const set = Object.fromEntries(Object.entries(values).filter(([, value]) => value !== null));
  const unset = Object.keys(values).filter((id) => values[id] === null);
  await core.runtime.execute("database.setValues", { databaseId, rowIds, set, unset });
}

export async function moveRow(
  core: Pick<Core, "runtime">,
  input: InputOf<Operations["database.moveRow"]>,
): Promise<void> {
  await core.runtime.execute("database.moveRow", input);
}
