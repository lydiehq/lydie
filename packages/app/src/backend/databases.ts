// A view window for the local backend (the store's live view), with optimistic paint for value
// edits.
import type { DatabaseProperty, ViewResult } from "@lydie/contract";
import type { ViewParams } from "@lydie/contract/collection";
import type { DatabaseViewItem } from "@lydie/plugin-api/core";
import { queries, rowKey } from "@lydie/store";
import type { LiveQuery, Store } from "@lydie/store";

export function viewItems(result: ViewResult & { viewType: string }): DatabaseViewItem[] {
  return [
    ...result.rows.map((row): DatabaseViewItem => ({ kind: "row", key: rowKey(row), row })),
    ...result.groups.map((group): DatabaseViewItem => ({
      kind: "group",
      key: `g:${JSON.stringify([group.subKey, group.key])}`,
      group,
    })),
    {
      kind: "meta",
      key: "meta",
      total: result.total,
      offset: result.offset,
      viewType: result.viewType as never,
      ...(result.summaries ? { summaries: result.summaries } : {}),
    },
  ];
}

// The properties of the database a view shows, kept current for the optimistic patcher.
export type PropertyIndex = { byId: Map<string, DatabaseProperty> };

export function liveView(
  store: Store,
  params: ViewParams,
  index: PropertyIndex,
): LiveQuery<DatabaseViewItem> {
  const view = store.liveView(params) as unknown as LiveQuery<DatabaseViewItem>;
  const properties = store.live(queries.databaseProperties(params.databaseId));
  const sync = () => {
    index.byId = new Map(properties.state.data.map((p) => [p.id, p]));
  };
  const off = properties.subscribe(sync);
  sync();
  return {
    get state() {
      return view.state;
    },
    subscribe: (listener) => view.subscribe(listener),
    refresh: (done) => view.refresh(done),
    async close() {
      off();
      await Promise.all([view.close(), properties.close()]);
    },
  };
}
