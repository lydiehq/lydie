// A live query of a view, as both apps ask for it and read it.
import { ViewConfig } from "../database/index.ts";
import type {
  DatabaseDefinition,
  FilterNode,
  GroupBy,
  ViewConfigInput,
  ViewGroup,
  ViewRow,
  ViewSummaries,
  ViewType,
  ViewWindowInput,
} from "../database/index.ts";

export type ViewParams = {
  databaseId: string;
  // A saved view; default the database's first view.
  viewId?: string;
  // Ad-hoc changes over the saved view (an unsaved filter, a search, another type).
  view?: { type?: ViewType; config?: Partial<ViewConfigInput> };
  window?: ViewWindowInput;
  // Only this row, whether or not the filters match it, and also when it is a template.
  rowId?: string;
  // The signed-in user's id, for "me" filters.
  me?: string | null;
  // The user's local date (YYYY-MM-DD) for relative date filters; default the device's.
  today?: string;
  // The IANA time zone whose days created and updated times fall on; default the device's.
  timeZone?: string;
  // Also compute the view's summaries (`config.summaries`): on the meta item over the whole view,
  // and on each group when the view is grouped but not sub-grouped. A backend may leave some or
  // all out; compute those from the rows.
  aggregates?: boolean;
};

// What a live view holds, flattened so it fits a plain live query: the window's rows in order,
// then every group header, then one meta item with the total (and the summaries, when asked for).
export type ViewItem =
  | { kind: "row"; key: string; row: ViewRow }
  | { kind: "group"; key: string; group: ViewGroup }
  | {
      kind: "meta";
      key: "meta";
      total: number;
      offset: number;
      viewType: ViewType;
      summaries?: ViewSummaries;
    };

export type ViewItemsState = {
  data: readonly ViewItem[];
  isLoading: boolean;
  error: Error | undefined;
};

type ViewHandle = { readonly key: string; getSnapshot: () => ViewItemsState };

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
  // The query this result answers: the previous one while a new one of the same groups loads
  // (`canStandIn`), null before the first.
  answers: ViewParams | null;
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

export function toWindow(state: ViewItemsState, params: ViewParams | null): ViewWindowState {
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

const grouping = (by: Pick<GroupBy, "propertyId" | "dateBucket"> | null | undefined) =>
  by === undefined ? "as saved" : by && [by.propertyId, by.dateBucket ?? "month"];

const groupsAsked = ({ databaseId, viewId, rowId, view }: ViewParams) =>
  JSON.stringify([
    databaseId,
    viewId,
    rowId,
    grouping(view?.config?.groupBy),
    grouping(view?.config?.subGroupBy),
  ]);

// Whether the answer to `before` may show while `next` loads: both ask for the same groups of one
// view (another window, search, sort or fold of them). In other groups a page has other places, and
// a page in two of them would be listed twice where nothing is grouped.
export function canStandIn(before: ViewParams | null, next: ViewParams | null): boolean {
  return before !== null && next !== null && groupsAsked(before) === groupsAsked(next);
}

// The window for a handle's state: the same object while the state is, and while a new query loads
// the last result that can stand in for it.
export function createWindowCache() {
  let key = "";
  let state: ViewItemsState | null = null;
  let result = EMPTY;
  let ready: ViewWindowState | null = null;
  return (handle: ViewHandle, params: ViewParams | null): ViewWindowState => {
    const next = handle.getSnapshot();
    if (key === handle.key && state === next) return result;
    key = handle.key;
    state = next;
    if (ready && !canStandIn(ready.answers, params)) ready = null;
    if (next.isLoading && ready) {
      result = ready;
    } else {
      result = toWindow(next, params);
      if (!next.isLoading && !next.error) ready = result;
    }
    return result;
  };
}

// The view that shows all of a collection's pages, or those `filter` keeps. A query without a
// `viewId` takes what it leaves out from the collection's first view, so this names every setting.
export function allPagesView(filter: FilterNode | null = null) {
  return { type: "table" as const, config: ViewConfig.parse({ filter }) };
}

// The view a page's own row is read from: its computed values (relation titles, rollups, formulas).
export function pageRowViewParams(
  definition: DatabaseDefinition,
  page: { id: string },
): ViewParams {
  return {
    databaseId: definition.database.id,
    rowId: page.id,
    view: { config: { groupBy: null, subGroupBy: null, sorts: [] } },
    window: { offset: 0, limit: 1 },
  };
}
