// What the connectors plugin does with a collection: connect it to a source, sync a feed, add
// lookup results, fill in pages from a lookup, disconnect. Reading is the source's; writing is
// `@lydie/plugin-api/sources`, through operations (undoable).
import type { AppApi } from "@lydie/plugin-api";
import type { DatabaseDefinition } from "@lydie/plugin-api/databases";
import {
  addItems,
  fillRows,
  LINK_FIELD,
  readRows,
  resolveFields,
  rowsWithoutLink,
  sourceAvailable,
  sourceContext,
  syncFeed,
  titleKey,
} from "@lydie/plugin-api/sources";
import type { SourceDef, SourceItem, SyncResult } from "@lydie/plugin-api/sources";

import { SourceError } from "./sources/http.ts";

// When a feed syncs by itself: on opening its collection, at most this often.
export const AUTO_SYNC_MS = 30 * 60_000;
// Pages "Fill in details" looks up in one go.
export const FILL_LIMIT = 50;

// Per device (the plugin's storage): how the last sync of a collection went.
export type SyncStatus = { at: string; ok: boolean; message: string };
export const statusKey = (databaseId: string) => `sync:${databaseId}`;

type View = DatabaseDefinition["views"][number];
type ViewUpdate = {
  view: string;
  config: { layout: View["config"]["layout"]; columns?: View["config"]["columns"] };
};

const STATUS_COLORS = ["gray", "blue", "green", "orange", "purple"] as const;

async function definitionOf(app: AppApi, databaseId: string): Promise<DatabaseDefinition> {
  const [definition] = await app.backend.query("database.get", { id: databaseId });
  if (!definition) throw new SourceError("This collection is gone.");
  return definition;
}

export function errorText(error: unknown): string {
  if (error instanceof SourceError) return error.message;
  if (error instanceof Error && error.message) return error.message;
  return "Something went wrong.";
}

// Connects the collection: stores the source, adds its properties and, if the collection has no
// board, a board of covers. One undo step; a feed's first sync is the next.
export async function connect(
  app: AppApi,
  databaseId: string,
  source: SourceDef,
  settings: Record<string, string>,
): Promise<void> {
  const definition = await definitionOf(app, databaseId);
  const { keys, add } = resolveFields(definition.properties, source.fields);
  const keyOf = (field: string) => keys.get(field)?.key ?? field;
  const board = source.board;
  const own = board
    ? definition.properties.find(
        (p) => p.key === board.groupBy || p.name.toLowerCase() === board.groupBy.toLowerCase(),
      )
    : undefined;
  const groupKey = board ? (own?.key ?? keyOf(board.groupBy)) : null;
  const groupExists = Boolean(own) || source.fields.some((f) => f.key === board?.groupBy);
  const addBoard =
    board && (groupExists || board.options) && !definition.views.some((v) => v.type === "board");
  const hidden = [
    LINK_FIELD.key,
    ...source.fields.filter((f) => f.card === false).map((f) => f.key),
  ].map(keyOf);
  await app.backend.transaction(
    `Connect to ${source.name}`,
    async (ops) => {
      await ops.database.update({ id: databaseId, source: { connector: source.id, settings } });
      const schema = [...add];
      if (board && !groupExists && board.options) {
        schema.push({ name: board.groupBy, type: "select", key: board.groupBy });
      }
      if (schema.length > 0) {
        await ops.database.changeSchema({
          databaseId,
          add: schema.map((p) =>
            p.type === "select" && board?.options && p.key === board.groupBy
              ? {
                  ...p,
                  config: {
                    options: board.options.map((name, i) => ({
                      name,
                      color: STATUS_COLORS[i % STATUS_COLORS.length]!,
                    })),
                  },
                }
              : p,
          ),
        });
      }
      if (addBoard && board) {
        await ops.database.changeViews({
          databaseId,
          add: [
            {
              name: board.name,
              type: "board",
              config: {
                groupBy: { propertyId: groupKey!, direction: board.direction ?? "asc" },
                columns: hidden.map((key) => ({ propertyId: key, visible: false })),
                ...(source.cover
                  ? {
                      layout: {
                        cover: { type: "property", propertyId: keyOf(source.cover) },
                        ...(board.coverStyle ? { coverStyle: board.coverStyle } : {}),
                      },
                    }
                  : {}),
              },
            },
          ],
        });
      }
      if (source.list && source.cover && !definition.views.some((v) => v.type === "list")) {
        await ops.database.changeViews({
          databaseId,
          add: [
            {
              name: source.list.name,
              type: "list",
              config: {
                columns: hidden.map((key) => ({ propertyId: key, visible: false })),
                layout: {
                  cover: { type: "property", propertyId: keyOf(source.cover) },
                  ...(board?.coverStyle ? { coverStyle: board.coverStyle } : {}),
                },
              },
            },
          ],
        });
      }
      // Views the person already has: boards (and, for a source with a list, lists) that show no
      // image get the source's, drawn its way, with the source's bookkeeping (Link, the image
      // itself) off them; ones that already show the source's image but in no style get its
      // style. A cover or style the person chose stays.
      const hiddenIds = new Set(
        definition.properties.filter((p) => hidden.includes(p.key)).map((p) => p.id),
      );
      const coverKey = source.cover ? keyOf(source.cover) : null;
      const coverIds = new Set(
        coverKey
          ? [coverKey, ...definition.properties.filter((p) => p.key === coverKey).map((p) => p.id)]
          : [],
      );
      const style = board?.coverStyle;
      const updates = coverKey
        ? definition.views.flatMap((v): ViewUpdate[] => {
            if (v.type !== "board" && !(v.type === "list" && source.list)) return [];
            const { cover, coverStyle } = v.config.layout;
            if (!cover) {
              return [
                {
                  view: v.id,
                  config: {
                    layout: {
                      ...v.config.layout,
                      cover: { type: "property", propertyId: coverKey },
                      ...(style && !coverStyle ? { coverStyle: style } : {}),
                    },
                    columns: [
                      ...v.config.columns.filter(
                        (c) => !hidden.includes(c.propertyId) && !hiddenIds.has(c.propertyId),
                      ),
                      ...hidden.map((key) => ({ propertyId: key, visible: false })),
                    ],
                  },
                },
              ];
            }
            if (
              style &&
              !coverStyle &&
              cover.type === "property" &&
              coverIds.has(cover.propertyId)
            ) {
              return [
                { view: v.id, config: { layout: { ...v.config.layout, coverStyle: style } } },
              ];
            }
            return [];
          })
        : [];
      if (updates.length > 0) {
        await ops.database.changeViews({ databaseId, update: updates });
      }
    },
    { scope: app.historyScope() },
  );
}

// The connect dialog's Connect: a feed is read first, so a mistyped username fails in the dialog
// rather than after connecting; then the connection, then the feed's first sync (its own step, in
// the background) or a word on what to do next. The collection is busy from the read to the end
// of the first sync, so the sync that starts when the connected collection shows waits its turn.
export async function connectAndSync(
  app: AppApi,
  databaseId: string,
  source: SourceDef,
  settings: Record<string, string>,
): Promise<void> {
  const release = claim(databaseId, "Connecting…");
  let items: readonly SourceItem[] | null;
  try {
    items = source.pull ? await source.pull(settings, sourceContext(app, source)) : null;
    await connect(app, databaseId, source, settings);
  } catch (error) {
    release();
    throw error;
  }
  if (!items) {
    release();
    app.notify({
      kind: "success",
      title: `Connected to ${source.name}`,
      description: "Add pages with “Add from…”, or fill in the ones you have.",
    });
    return;
  }
  setRunning(databaseId, "Syncing…");
  void writeFeed(app, databaseId, source, items)
    .catch((e: unknown) =>
      app.notify({
        kind: "error",
        title: `Could not sync from ${source.name}`,
        description: errorText(e),
      }),
    )
    .finally(release);
}

// Refused while a task runs: a sync finishing after it would write the old source's pages and
// bring its status back.
export async function disconnect(app: AppApi, databaseId: string, source: SourceDef | null) {
  assertIdle(databaseId);
  await app.backend.execute(
    "database.update",
    { id: databaseId, source: null },
    { label: `Disconnect from ${source?.name ?? "source"}`, scope: app.historyScope() },
  );
  app.storage.set(statusKey(databaseId), null);
}

// What is running per collection in this window ("Syncing…"), for every button showing it.
// Absent: idle. One task per collection at a time.
const running = new Map<string, string>();
const listeners = new Set<() => void>();
const changed = () => {
  for (const listener of [...listeners]) listener();
};
export const runningLabel = (databaseId: string) => running.get(databaseId) ?? null;
export function subscribeRunning(listener: () => void) {
  listeners.add(listener);
  return () => void listeners.delete(listener);
}
// Relabels the running task.
export function setRunning(databaseId: string, label: string) {
  if (!running.has(databaseId)) return;
  running.set(databaseId, label);
  changed();
}

export class BusyError extends SourceError {
  constructor(label: string) {
    super(`Wait until “${label.replace(/…$/, "")}” finishes.`);
  }
}

function assertIdle(databaseId: string) {
  const label = running.get(databaseId);
  if (label !== undefined) throw new BusyError(label);
}

// Makes the collection busy until the returned release is called (once).
function claim(databaseId: string, label: string): () => void {
  assertIdle(databaseId);
  running.set(databaseId, label);
  changed();
  let released = false;
  return () => {
    if (released) return;
    released = true;
    running.delete(databaseId);
    changed();
  };
}

// Runs `task` as the collection's one running task; throws BusyError if another is running.
export async function track<T>(
  databaseId: string,
  label: string,
  task: () => Promise<T>,
): Promise<T> {
  const release = claim(databaseId, label);
  try {
    return await task();
  } finally {
    release();
  }
}

function record(app: AppApi, databaseId: string, ok: boolean, message: string) {
  app.storage.set(statusKey(databaseId), {
    at: new Date().toISOString(),
    ok,
    message,
  } satisfies SyncStatus);
}

export function summary(result: Pick<SyncResult, "created" | "updated">, noun = "page"): string {
  const parts: string[] = [];
  if (result.created)
    parts.push(`${result.created} new ${result.created === 1 ? noun : `${noun}s`}`);
  if (result.updated) parts.push(`${result.updated} updated`);
  return parts.length ? parts.join(", ") : "Up to date";
}

// Pulls a feed and writes what changed. `quiet`: the sync that runs on opening the collection
// (not an undo step, no toast unless it fails).
export async function syncNow(
  app: AppApi,
  databaseId: string,
  source: SourceDef,
  settings: Readonly<Record<string, string>>,
  options: { quiet?: boolean; signal?: AbortSignal } = {},
): Promise<SyncResult | null> {
  if (!source.pull) return null;
  if (!sourceAvailable(app, source)) {
    if (!options.quiet) {
      app.notify({ kind: "warning", title: `${source.name} syncs in the desktop app` });
    }
    return null;
  }
  try {
    return await track(databaseId, "Syncing…", async () => {
      const items = await source.pull!(settings, sourceContext(app, source, options.signal));
      if (options.signal?.aborted) return null;
      return writeFeed(app, databaseId, source, items, options);
    });
  } catch (error) {
    if (options.signal?.aborted) return null;
    if (error instanceof BusyError) {
      if (!options.quiet) app.notify({ kind: "info", title: error.message });
      return null;
    }
    record(app, databaseId, false, errorText(error));
    app.notify({
      kind: "error",
      title: `Could not sync from ${source.name}`,
      description: errorText(error),
    });
    return null;
  }
}

// Writes what a feed's pull returned, and remembers how it went.
export async function writeFeed(
  app: AppApi,
  databaseId: string,
  source: SourceDef,
  items: readonly SourceItem[],
  options: { quiet?: boolean } = {},
): Promise<SyncResult> {
  const result = await syncFeed(app.backend, databaseId, source, items, {
    ...(options.quiet ? { history: false } : { scope: app.historyScope() }),
  });
  record(app, databaseId, true, summary(result));
  if (!options.quiet) app.notify({ kind: "success", title: summary(result) });
  return result;
}

// Adds a lookup's result as a page (or refreshes the page it already is).
export async function addFromLookup(
  app: AppApi,
  databaseId: string,
  source: SourceDef,
  item: SourceItem,
): Promise<SyncResult> {
  return addItems(app.backend, databaseId, source, [item], { scope: app.historyScope() });
}

// A result's title without its subtitle ("Thinking in Systems: A Primer" → "Thinking in
// Systems", "Alien (film)" → "Alien").
const mainTitle = (title: string) => title.split(/\s*[:(]|\s+[-–—]\s+/)[0] ?? title;

// A year at the end of a page title ("Dune (2021)", "Dune 2021"), to tell remakes apart.
const YEAR_SUFFIX = /\s*\(?\b((?:18|19|20)\d{2})\)?\s*$/;

// The result to fill a page in from, or null when none is the page's: the first whose title is
// the page's (case, accents, punctuation and the result's subtitle aside), else, for a page
// title ending in a year, one with the rest of the title and that year (or no year known). A
// search returns something for almost any query, so the first result is never taken on its own:
// that would fill the page in with another film or book.
export function bestMatch(title: string, results: readonly SourceItem[]): SourceItem | null {
  const matching = (wanted: string) => {
    const key = titleKey(wanted);
    if (!key) return [];
    return [
      ...results.filter((r) => titleKey(r.title) === key),
      ...results.filter((r) => titleKey(mainTitle(r.title)) === key),
    ];
  };
  const named = matching(title)[0];
  if (named) return named;
  const suffix = YEAR_SUFFIX.exec(title);
  if (!suffix) return null;
  const year = Number(suffix[1]);
  const yearOf = (r: SourceItem) => (typeof r.values.Year === "number" ? r.values.Year : null);
  const candidates = matching(title.slice(0, suffix.index));
  return (
    candidates.find((r) => yearOf(r) === year) ?? candidates.find((r) => yearOf(r) === null) ?? null
  );
}

// Looks up pages that have no Link yet by their title (four at a time) and fills them in.
export async function fillIn(
  app: AppApi,
  databaseId: string,
  source: SourceDef,
  settings: Readonly<Record<string, string>>,
): Promise<{ filled: number; missed: string[]; total: number }> {
  if (!source.search) return { filled: 0, missed: [], total: 0 };
  return track(databaseId, "Looking up…", () => fillInNow(app, databaseId, source, settings));
}

async function fillInNow(
  app: AppApi,
  databaseId: string,
  source: SourceDef,
  settings: Readonly<Record<string, string>>,
): Promise<{ filled: number; missed: string[]; total: number }> {
  const definition = await definitionOf(app, databaseId);
  const rows = rowsWithoutLink(
    definition.properties,
    await readRows(app.backend, databaseId),
  ).slice(0, FILL_LIMIT);
  const ctx = sourceContext(app, source);
  const matches = new Map<string, SourceItem>();
  const missed: string[] = [];
  const failures: unknown[] = [];
  let done = 0;
  const queue = [...rows];
  await Promise.all(
    Array.from({ length: Math.min(4, queue.length) }, async () => {
      for (let row = queue.shift(); row; row = queue.shift()) {
        const results = await source.search!(row.title, settings, ctx).catch((error: unknown) => {
          failures.push(error);
          return [];
        });
        const match = bestMatch(row.title, results);
        if (match) matches.set(row.id, match);
        else missed.push(row.title);
        setRunning(databaseId, `Looking up ${++done} of ${rows.length}…`);
      }
    }),
  );
  // Every lookup failed (offline, the source is down): say why rather than "0 of N".
  if (rows.length > 0 && failures.length === rows.length) throw failures[0];
  if (matches.size > 0) {
    await fillRows(app.backend, databaseId, source, matches, { scope: app.historyScope() });
  }
  return { filled: matches.size, missed, total: rows.length };
}
