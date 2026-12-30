// Database views for the UI: one-shot (`queryView`) and live (`liveView`). A live view re-runs
// when documents or the database's schema or views change, and keeps unchanged rows and groups as
// the same objects, so `memo` row components skip re-rendering.
import { ViewConfig, ViewWindow } from "@lydie/contract";
import type { ViewResult, ViewRow, ViewType } from "@lydie/contract";
import type { ViewItem, ViewParams } from "@lydie/contract/collection";
import { viewQueryOf } from "@lydie/runtime";
import type { ViewQuery } from "@lydie/runtime";
import type { CommonPowerSyncDatabase } from "@powersync/common";

import { coalescedRerun, DEFAULT_COALESCE_MS } from "./coalesce.ts";
import {
  DATABASE_COLUMNS,
  PROPERTY_COLUMNS,
  toDatabase,
  toProperty,
  toView,
  VIEW_COLUMNS,
} from "./rows.ts";
import type { LiveQuery, LiveState } from "./store.ts";
import { runViewQuery } from "./views.ts";

export type LiveView = LiveQuery<ViewItem> & {
  // The same data as a ViewResult (rows keep their identity), or null while loading.
  readonly result: ViewResult | null;
};

type Row = Record<string, unknown>;

const MINUTE_MS = 60_000;

const TABLES = ["documents", "databases", "database_properties", "database_views"];

export function localToday(d = new Date()): string {
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
}

// What relative dates are relative to. Read on every run: a definition outlives the day.
function clockOf(params: ViewParams): Pick<ViewQuery, "now" | "today"> {
  const now = new Date();
  return { now: now.toISOString(), today: params.today ?? localToday(now) };
}

// Calls `changed` when the local date does. Looks every minute, on the minute, instead of waiting
// for midnight: timers stop while the computer sleeps, and the time zone can change.
function watchToday(changed: () => void): () => void {
  let today = localToday();
  let timer: ReturnType<typeof setTimeout>;
  const wait = () => {
    timer = setTimeout(
      () => {
        const next = localToday();
        if (next !== today) {
          today = next;
          changed();
        }
        wait();
      },
      MINUTE_MS - (Date.now() % MINUTE_MS),
    );
  };
  wait();
  return () => clearTimeout(timer);
}

export function rowKey(row: Pick<ViewRow, "id" | "group" | "subGroup">): string {
  return `r:${row.id}:${JSON.stringify([row.group, row.subGroup])}`;
}

export function createViews(db: CommonPowerSyncDatabase) {
  const read = (sql: string, params: unknown[]) => db.getAll<Row>(sql, params);

  async function resolve(params: ViewParams): Promise<{ query: ViewQuery; type: ViewType }> {
    const [database] = (
      await read(`SELECT ${DATABASE_COLUMNS} FROM databases WHERE id = ? AND deleted_at IS NULL`, [
        params.databaseId,
      ])
    ).map(toDatabase);
    if (!database) throw new Error(`Database ${params.databaseId} not found`);
    const properties = (
      await read(
        `SELECT ${PROPERTY_COLUMNS} FROM database_properties WHERE database_id = ? AND deleted_at IS NULL ORDER BY sort_key, id`,
        [database.id],
      )
    ).map(toProperty);
    const views = (
      await read(
        `SELECT ${VIEW_COLUMNS} FROM database_views WHERE database_id = ? AND deleted_at IS NULL ORDER BY sort_key, id`,
        [database.id],
      )
    ).map(toView);
    const saved = params.viewId ? views.find((v) => v.id === params.viewId) : views[0];
    if (params.viewId && !saved) throw new Error(`View ${params.viewId} not found`);
    const config = ViewConfig.parse({ ...(saved?.config ?? {}), ...(params.view?.config ?? {}) });
    const ofIds = (column: "id" | "database_id") => async (ids: string[]) =>
      (
        await read(
          `SELECT ${PROPERTY_COLUMNS} FROM database_properties WHERE ${column} IN (SELECT value FROM json_each(?)) AND deleted_at IS NULL ORDER BY sort_key, id`,
          [JSON.stringify(ids)],
        )
      ).map(toProperty);
    return {
      type: params.view?.type ?? saved?.type ?? "table",
      query: await viewQueryOf(
        { database, properties },
        {
          config,
          window: ViewWindow.parse(params.window ?? {}),
          ...(params.rowId ? { rowId: params.rowId } : {}),
          me: params.me ?? null,
          thisPage: params.thisPage ?? null,
          ...clockOf(params),
          ...(params.aggregates ? { aggregates: true } : {}),
        },
        { byId: ofIds("id"), ofDatabases: ofIds("database_id") },
      ),
    };
  }

  async function queryView(
    params: ViewParams,
    cached?: { query: ViewQuery; type: ViewType },
  ): Promise<ViewResult & { viewType: ViewType }> {
    const { query, type } = cached ?? (await resolve(params));
    return { ...(await runViewQuery(read, query)), viewType: type };
  }

  function liveView(params: ViewParams, options: { throttleMs?: number } = {}): LiveView {
    let state: LiveState<ViewItem> = { data: [], isLoading: true, error: undefined };
    let result: ViewResult | null = null;
    let previous = new Map<string, { item: ViewItem; json: string }>();
    const listeners = new Set<() => void>();
    let closed = false;
    // The resolved definition, reused while no database, property or view changed (row edits only
    // re-query). After such a change it is resolved again, and the view re-runs only if that gives
    // another definition: a change to another collection's schema or views leaves it alone.
    let resolved: { query: ViewQuery; type: ViewType } | null = null;
    let definition: string | null = null;
    let schemaChanged = false;
    // The change counters (derived `doc_parent_versions`) of the databases whose rows the view
    // shows or reads (relation targets, and theirs for rollups of rollups), as of the last run. A
    // write elsewhere in the workspace leaves them alone, and the view does not re-run for it.
    let versions: string | null = null;
    const versionsOf = async (query: ViewQuery) => {
      const parents = [
        query.databaseId,
        ...[...query.properties, ...(query.schemas ?? [])].flatMap((p) =>
          p.type === "relation" && p.config.relation ? [p.config.relation.databaseId] : [],
        ),
      ];
      const rows = await read(
        "SELECT parent_id, version FROM doc_parent_versions WHERE parent_id IN (SELECT value FROM json_each(?)) ORDER BY parent_id",
        [JSON.stringify(parents)],
      );
      return JSON.stringify(rows);
    };

    const emit = () => {
      for (const listener of listeners) listener();
    };

    async function refresh() {
      try {
        if (resolved === null || schemaChanged) {
          schemaChanged = false;
          resolved = await resolve(params);
        }
        const query = { ...resolved.query, ...clockOf(params) };
        const { now: _, ...stable } = query;
        const nextDefinition = JSON.stringify([resolved.type, stable]);
        // Read before the view, so a write in between only causes one more run.
        const current = await versionsOf(query);
        const settled = !state.isLoading && state.error === undefined;
        if (settled && nextDefinition === definition && current === versions) return;
        definition = nextDefinition;
        versions = current;
        const next = await queryView(params, { type: resolved.type, query });
        if (closed) return;
        const fresh: ViewItem[] = [
          ...next.rows.map((row): ViewItem => ({ kind: "row", key: rowKey(row), row })),
          ...next.groups.map((group): ViewItem => ({
            kind: "group",
            key: `g:${JSON.stringify([group.subKey, group.key])}`,
            group,
          })),
          {
            kind: "meta",
            key: "meta",
            total: next.total,
            offset: next.offset,
            viewType: next.viewType,
            ...(next.summaries ? { summaries: next.summaries } : {}),
          },
        ];
        const seen = new Map<string, { item: ViewItem; json: string }>();
        const items = fresh.map((item) => {
          const json = JSON.stringify(item);
          const old = previous.get(item.key);
          const kept = old && old.json === json ? old.item : item;
          seen.set(item.key, { item: kept, json });
          return kept;
        });
        previous = seen;
        const changed =
          state.isLoading ||
          state.error !== undefined ||
          items.length !== state.data.length ||
          items.some((x, i) => x !== state.data[i]);
        if (changed) {
          result = {
            total: next.total,
            offset: next.offset,
            rows: items.flatMap((i) => (i.kind === "row" ? [i.row] : [])),
            groups: items.flatMap((i) => (i.kind === "group" ? [i.group] : [])),
            ...(next.summaries ? { summaries: next.summaries } : {}),
          };
          state = { data: items, isLoading: false, error: undefined };
          emit();
        }
      } catch (error) {
        if (closed) return;
        resolved = null;
        state = {
          ...state,
          isLoading: false,
          error: error instanceof Error ? error : new Error(String(error)),
        };
        emit();
      }
    }

    // Coalesced like `store.live` (coalesce.ts): runs never overlap, and a change during one causes
    // one more.
    const rerun = coalescedRerun(refresh, options.throttleMs ?? DEFAULT_COALESCE_MS);
    const dispose = db.onChange(
      {
        onChange: (event) => {
          // PowerSync reports its internal table names (ps_data_local__documents, …).
          const tables = event.changedTables.map((t) => t.replace(/^ps_data(_local)?__/, ""));
          if (tables.some((t) => t !== "documents")) schemaChanged = true;
          rerun.changed();
        },
      },
      { tables: TABLES, throttleMs: 0 },
    );
    const stopWatchingToday = params.today ? null : watchToday(rerun.changed);
    rerun.changed();

    return {
      get state() {
        return state;
      },
      get result() {
        return result;
      },
      subscribe(listener) {
        listeners.add(listener);
        return () => listeners.delete(listener);
      },
      async close() {
        closed = true;
        stopWatchingToday?.();
        rerun.dispose();
        dispose();
        listeners.clear();
      },
    };
  }

  return { queryView, liveView };
}
