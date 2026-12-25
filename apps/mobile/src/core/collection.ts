// A collection's views and rows on the phone, over the shared model in @lydie/contract/collection.
// Views are made on the desktop and used here: nothing in this file changes one.
import type {
  Color,
  DatabaseDefinition,
  DatabaseProperty,
  DatabaseView,
  GroupKey,
  InputOf,
  Operations,
  PropertyValue,
  ViewRow,
} from "@lydie/contract";
import {
  createWindowCache,
  dataWindow,
  effectiveDefault,
  isEmptyValue,
  optionFor,
  PENDING_SHAPE,
  relatedRows,
  rowValue,
  shapeOf,
  tableItems,
  valueText,
  visibleColumns,
} from "@lydie/contract/collection";
import type {
  TableItem,
  ViewItem,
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

const placingDate = (view: DatabaseView): string | null =>
  view.type === "calendar" ? (view.config.layout.calendarPropertyId ?? null) : null;

// The query of a view drawn as a list. `me`: who "me" filters mean.
export function listParams(view: DatabaseView, me: string): ViewParams {
  const date = placingDate(view);
  return {
    databaseId: view.databaseId,
    viewId: view.id,
    view: {
      config: {
        // A list has one level of groups; a board's lanes would repeat them.
        subGroupBy: null,
        ...(date && view.config.sorts.length === 0
          ? { sorts: [{ propertyId: date, direction: "asc" }] }
          : {}),
      },
    },
    me,
  };
}

// The properties a row shows under its title: the view's visible ones, but not what the group's
// header says already.
export function listProperties(
  definition: DatabaseDefinition,
  view: DatabaseView,
): DatabaseProperty[] {
  const shown = visibleColumns(definition, view)
    .map((c) => c.property)
    .filter(
      (p) => p.type !== "title" && p.type !== "button" && p.id !== view.config.groupBy?.propertyId,
    );
  // A calendar shows its date by where a page is; a list has to say it.
  const date = definition.properties.find((p) => p.id === placingDate(view));
  return date && !shown.includes(date) ? [date, ...shown] : shown;
}

export type RowValue = {
  key: string;
  text: string;
  // Set for an option, which shows as a chip.
  color?: Color;
};

const PEOPLE = new Set(["person", "createdBy", "updatedBy"]);

// What a row's second line says. `names`: people by user id.
export function rowValues(
  properties: readonly DatabaseProperty[],
  row: ViewRow,
  names: ReadonlyMap<string, string>,
): RowValue[] {
  return properties.flatMap((property): RowValue[] => {
    const value = rowValue(property, row);
    if (isEmptyValue(value)) return [];
    const { id, type } = property;
    if (type === "select" || type === "status" || type === "multiSelect") {
      const options = Array.isArray(value) ? value.map(String) : [String(value)];
      return options.map((name) => ({
        key: `${id}:${name}`,
        text: name,
        color: optionFor(property, name)?.color ?? "default",
      }));
    }
    let text: string;
    // "Yes" alone would not say what is: the property's name does.
    if (type === "checkbox") text = value === true ? `✓ ${property.name}` : "";
    else if (type === "files") {
      const count = Array.isArray(value) ? value.length : 1;
      text = count === 1 ? "1 file" : `${count} files`;
    } else if (PEOPLE.has(type)) {
      const people = Array.isArray(value) ? value.map(String) : [String(value)];
      text = people.flatMap((person) => names.get(person) ?? []).join(", ");
    } else if (type === "relation") {
      const related = relatedRows(property, row);
      text = related ? valueText(property, value, related) : "";
    } else {
      text = valueText(property, value);
    }
    return text ? [{ key: id, text }] : [];
  });
}

export type ListItem = Exclude<TableItem, { kind: "add" }>;

export type CollectionListState = {
  items: readonly ListItem[];
  // By position in the view; only those near the screen are here.
  rowAt: (position: number) => ViewRow | undefined;
  isLoading: boolean;
  error: Error | undefined;
};

export type CollectionList = {
  getSnapshot: () => CollectionListState;
  subscribe: (listener: () => void) => () => void;
  // The items [start, end) are on screen: reads the rows around them.
  show: (start: number, end: number) => void;
  // Opens or closes a group.
  toggle: (group: GroupKey) => void;
};

// A view as the items of one list, reading a window of its rows around what is on screen.
export function createCollectionList(
  live: Pick<LiveCache, "view">,
  params: ViewParams,
  closed: readonly GroupKey[] = [],
): CollectionList {
  const listeners = new Set<() => void>();
  const readWindow = createWindowCache();
  const collapsed = new Set(closed);
  let shape: ViewShape = PENDING_SHAPE;
  let items: ListItem[] = [];
  let range = { start: 0, end: 0 };
  let query = params;
  let key = "";
  let entry: LiveEntry<ViewItem>;
  let off: (() => void) | null = null;
  let window: ViewWindowState | null = null;
  let state: CollectionListState;

  const layOut = () => {
    items = tableItems(shape.total, shape.groups, shape.groups.length > 0, [...collapsed]).filter(
      (item): item is ListItem =>
        item.kind !== "add" && !(item.kind === "group" && item.group.count === 0),
    );
  };

  const attach = () => {
    entry = live.view(query);
    const before = off;
    off = listeners.size > 0 ? entry.subscribe(update) : null;
    before?.();
  };

  // Without the total: a window cut to it would be another query as soon as the total is known.
  const ask = (): boolean => {
    const next = dataWindow(items, range.start, range.end, undefined);
    const nextKey = JSON.stringify(next);
    if (nextKey === key) return false;
    key = nextKey;
    query = { ...params, window: next };
    attach();
    return true;
  };

  const refresh = (): boolean => {
    let result = readWindow({ key, getSnapshot: entry.getSnapshot }, query);
    const next = shapeOf(shape, result);
    if (next !== shape) {
      shape = next;
      layOut();
      if (ask()) result = readWindow({ key, getSnapshot: entry.getSnapshot }, query);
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

  state = { items, rowAt: () => undefined, isLoading: true, error: undefined };
  ask();
  refresh();

  return {
    getSnapshot: () => state,
    subscribe(listener) {
      listeners.add(listener);
      // The query may have closed since the last reader left.
      if (listeners.size === 1) {
        attach();
        refresh();
      }
      return () => {
        listeners.delete(listener);
        if (listeners.size > 0) return;
        off?.();
        off = null;
      };
    },
    show(start, end) {
      if (start === range.start && end === range.end) return;
      range = { start, end };
      if (ask()) update();
    },
    toggle(group) {
      if (!collapsed.delete(group)) collapsed.add(group);
      layOut();
      ask();
      update();
    },
  };
}

// The collection's default template applies, as with "New" on the desktop, and so does what the
// view's filter and the group imply. The id is minted here, so the page can open at once.
export function createRow(
  core: Pick<Core, "store" | "runtime">,
  definition: DatabaseDefinition,
  input: { viewId?: string; group?: GroupKey } = {},
) {
  const { id: databaseId, config } = definition.database;
  const id = uuid();
  const create = async () => {
    const templates = await core.store.query(queries.databaseTemplates(databaseId));
    const templateId = effectiveDefault(templates, config.defaultTemplateId);
    await core.runtime.execute("database.createRow", {
      databaseId,
      id,
      title: UNTITLED,
      ...input,
      ...(templateId ? { templateId } : {}),
    });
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
