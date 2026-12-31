// Optimistic paint: how an operation that has not committed yet rewrites the rows of the live
// queries that show its result, so the change paints in the frame of the input. Shared by the
// local backend (whose writes take a worker hop) and the remote one (an IPC round trip plus the
// write in the Electron main process). The next real emission reconciles; a failure rolls back.
import { operations } from "@lydie/contract";
import type {
  ChildEntry,
  DatabaseDefinition,
  DatabaseProperty,
  Properties,
  TreeEntry,
} from "@lydie/contract";
import type {
  DatabaseViewItem,
  DatabaseViewParams,
  DocWithBody,
  HistoryState,
  LiveParams,
  LiveQueryName,
  LiveRow,
  LiveState,
} from "@lydie/plugin-api/core";

import type { LiveSource } from "./live-registry.ts";

// What an operation changes, by name, as text: `title:<id>`, `value:<id>:<key>`.
type Cells = ReadonlyMap<string, string>;

// Rewrites a live query's rows for an operation; null when it does not touch them or they show its
// result already.
export type Patcher<T> = ((
  rows: readonly T[],
  op: string,
  input: unknown,
) => readonly T[] | null) & {
  // What `rows` hold where the operation changes them, which tells a result read before it from
  // one read after. Null: not known for this operation, any result ends its patch.
  cells?: (rows: readonly T[], op: string, input: unknown) => Cells | null;
};

// What a patcher may need beyond its rows: a database's properties (value keys by property id).
export type PatchContext = {
  properties(databaseId: string): readonly DatabaseProperty[] | null;
};

// The operations that paint before they commit.
export const OPTIMISTIC_OPS: ReadonlySet<string> = new Set([
  "doc.rename",
  "doc.move",
  "doc.create",
  "doc.delete",
  "doc.setProperties",
  "database.setValues",
  "database.deleteRows",
  "database.updateView",
  "database.renameView",
  "database.renameProperty",
  "database.moveOption",
]);

type RenameInput = { id: string; title: string };
type MoveInput = { id: string; parentId: string | null; afterId?: string; beforeId?: string };
type CreateInput = {
  id?: string;
  workspaceId: string;
  teamspaceId?: string | null;
  parentId?: string | null;
  title?: string;
  properties?: Properties;
  afterId?: string;
  beforeId?: string;
};

const renameRows = <T extends { id: string; title: string }>(
  rows: readonly T[],
  input: RenameInput,
) => {
  const index = rows.findIndex((r) => r.id === input.id);
  if (index === -1 || rows[index]!.title === input.title) return null;
  const next = [...rows];
  next[index] = { ...rows[index]!, title: input.title };
  return next;
};

const without = <T extends { id: string }>(rows: readonly T[], id: string) =>
  rows.some((r) => r.id === id) ? rows.filter((r) => r.id !== id) : null;

const same = (a: unknown, b: unknown) => (JSON.stringify(a) ?? "") === (JSON.stringify(b) ?? "");

const valueCells = (id: string, properties: Record<string, unknown>, keys: Iterable<string>) =>
  [...keys].map((key): [string, string] => [
    `value:${id}:${key}`,
    JSON.stringify(properties[key]) ?? "",
  ]);

// Of rows that are documents, for the operations on one document.
function documentCells(
  rows: readonly { id: string; title: string; parentId?: string | null; sortKey?: string }[],
  op: string,
  raw: unknown,
): Cells | null {
  const { id } = raw as { id?: string };
  const row = rows.find((r) => r.id === id);
  const place = [`place:${id}`, row ? `${row.parentId}/${row.sortKey}` : ""] as const;
  if (op === "doc.rename") return new Map(row ? [[`title:${id}`, row.title]] : []);
  if (op === "doc.move") return new Map([place]);
  if (op === "doc.create" || op === "doc.delete")
    return new Map([[`here:${id}`, row ? "yes" : "no"], place]);
  return null;
}

function insertAt<T extends { id: string }>(
  rows: readonly T[],
  row: T,
  placement: { afterId?: string | undefined; beforeId?: string | undefined },
): T[] {
  const rest = rows.filter((r) => r.id !== row.id);
  let at = rest.length;
  if (placement.beforeId)
    at = Math.max(
      0,
      rest.findIndex((r) => r.id === placement.beforeId),
    );
  else if (placement.afterId) {
    const after = rest.findIndex((r) => r.id === placement.afterId);
    at = after === -1 ? rest.length : after + 1;
  }
  return [...rest.slice(0, at), row, ...rest.slice(at)];
}

// A new document's row, as close to what the database will hold as the client knows.
function newChild(input: CreateInput, sortKey: string): ChildEntry {
  const now = new Date().toISOString();
  return {
    id: input.id!,
    workspaceId: input.workspaceId,
    parentId: input.parentId ?? null,
    title: input.title ?? "Untitled",
    sortKey,
    properties: input.properties ?? {},
    createdAt: now,
    updatedAt: now,
    deletedAt: null,
    childCount: 0,
    ...(input.teamspaceId !== undefined ? { teamspaceId: input.teamspaceId } : {}),
  };
}

// One level of the tree: renames in place; moves leave or join it at the requested position;
// creates join it (with a client-minted id); deletes leave it.
const childrenPatcher = (params: LiveParams<"doc.children">): Patcher<ChildEntry> => {
  const patcher: Patcher<ChildEntry> = (rows, op, raw) => {
    const parentId = params.parentId;
    if (op === "doc.rename") return renameRows(rows, raw as RenameInput);
    if (op === "doc.delete") return without(rows, (raw as { id: string }).id);
    if (op === "doc.create") {
      const input = raw as CreateInput;
      if (!input.id || (input.parentId ?? null) !== parentId) return null;
      if (rows.some((r) => r.id === input.id)) return null;
      // A space's top level (hosted) shows only pages created into that space: a teamspace, or
      // (teamspaceId null) a private section.
      if (parentId === null && params.teamspaceId !== undefined) {
        if ((input.teamspaceId ?? null) !== params.teamspaceId) return null;
      }
      const last = rows.at(-1)?.sortKey ?? "";
      return insertAt(rows, newChild(input, `${last}~`), input);
    }
    if (op !== "doc.move") return null;
    const input = raw as MoveInput;
    const index = rows.findIndex((r) => r.id === input.id);
    if (input.parentId !== parentId) return index === -1 ? null : without(rows, input.id);
    if (index === -1) return null;
    const moved = insertAt(rows, rows[index]!, input);
    return moved.every((r, i) => r === rows[i]) ? null : moved;
  };
  patcher.cells = documentCells;
  return patcher;
};

const docGetPatcher: Patcher<DocWithBody> = (rows, op, raw) => {
  const row = rows[0];
  if (!row) return null;
  const doc = row.document;
  const input = raw as { id: string };
  if (doc.id !== input.id) return null;
  if (op === "doc.rename") {
    const title = (raw as RenameInput).title;
    return doc.title === title ? null : [{ ...row, document: { ...doc, title } }];
  }
  if (op === "doc.delete") {
    if (doc.deletedAt) return null;
    return [{ ...row, document: { ...doc, deletedAt: new Date().toISOString() } }];
  }
  if (op === "doc.setProperties") {
    const { set = {}, unset = [] } = raw as { set?: Properties; unset?: string[] };
    const properties = { ...doc.properties, ...set };
    for (const key of unset) delete properties[key];
    if ([...Object.keys(set), ...unset].every((k) => same(properties[k], doc.properties[k])))
      return null;
    return [{ ...row, document: { ...doc, properties } }];
  }
  return null;
};

docGetPatcher.cells = (rows, op, raw) => {
  const doc = rows[0]?.document;
  const { id, set = {}, unset = [] } = raw as { id: string; set?: Properties; unset?: string[] };
  if (!doc || doc.id !== id) return null;
  if (op === "doc.rename") return new Map([[`title:${id}`, doc.title]]);
  if (op === "doc.delete") return new Map([[`here:${id}`, doc.deletedAt ? "no" : "yes"]]);
  if (op !== "doc.setProperties") return null;
  return new Map(valueCells(id, doc.properties, [...Object.keys(set), ...unset]));
};

const ancestorsPatcher: Patcher<LiveRow<"doc.ancestors">> = (rows, op, raw) =>
  op === "doc.rename" ? renameRows(rows, raw as RenameInput) : null;
ancestorsPatcher.cells = documentCells;

// The flattened tree: renames; a deleted document leaves with its descendants (deeper rows
// right after it).
const treePatcher: Patcher<TreeEntry> = (rows, op, raw) => {
  if (op === "doc.rename") return renameRows(rows, raw as RenameInput);
  if (op !== "doc.delete") return null;
  const index = rows.findIndex((r) => r.id === (raw as { id: string }).id);
  if (index === -1) return null;
  let end = index + 1;
  while (end < rows.length && rows[end]!.depth > rows[index]!.depth) end++;
  return [...rows.slice(0, index), ...rows.slice(end)];
};
treePatcher.cells = documentCells;

const searchPatcher: Patcher<{ id: string; title: string }> = (rows, op, raw) => {
  if (op === "doc.rename") return renameRows(rows, raw as RenameInput);
  if (op === "doc.delete") return without(rows, (raw as { id: string }).id);
  return null;
};
searchPatcher.cells = documentCells;

type SetValuesInput = {
  databaseId: string;
  rowIds?: readonly string[];
  set?: Record<string, unknown>;
  unset?: readonly string[];
  updates?: readonly { rowId: string; set?: Record<string, unknown>; unset?: readonly string[] }[];
};

const STORED = new Set([
  "text",
  "number",
  "select",
  "multiSelect",
  "status",
  "date",
  "checkbox",
  "url",
  "email",
  "phone",
  "person",
  "files",
  "relation",
]);

// A database view's window: value edits, row renames, deletions. Filters, sorts and groups catch
// up when the view re-runs.
export function viewPatcher(
  params: DatabaseViewParams,
  ctx: PatchContext,
): Patcher<DatabaseViewItem> {
  const valueChanges = (raw: unknown) => {
    const changes = new Map<string, { set: Record<string, unknown>; unset: readonly string[] }>();
    const input = raw as SetValuesInput;
    if (input.databaseId !== params.databaseId) return changes;
    for (const id of input.rowIds ?? [])
      changes.set(id, { set: input.set ?? {}, unset: input.unset ?? [] });
    for (const u of input.updates ?? [])
      changes.set(u.rowId, { set: u.set ?? {}, unset: u.unset ?? [] });
    return changes;
  };
  const propertiesById = () =>
    new Map((ctx.properties(params.databaseId) ?? []).map((p) => [p.id, p]));

  const patcher: Patcher<DatabaseViewItem> = (rows, op, raw) => {
    if (op === "doc.delete" || op === "database.deleteRows") {
      const ids = new Set(
        op === "doc.delete"
          ? [(raw as { id: string }).id]
          : (raw as { databaseId: string; rowIds: string[] }).databaseId === params.databaseId
            ? (raw as { rowIds: string[] }).rowIds
            : [],
      );
      if (!rows.some((i) => i.kind === "row" && ids.has(i.row.id))) return null;
      return rows.filter((i) => i.kind !== "row" || !ids.has(i.row.id));
    }
    if (op !== "database.setValues" && op !== "doc.rename") return null;
    const changes = op === "database.setValues" ? valueChanges(raw) : new Map();
    const byId = propertiesById();
    let changed = false;
    const out = rows.map((item) => {
      if (item.kind !== "row") return item;
      if (op === "doc.rename") {
        const input = raw as RenameInput;
        if (item.row.id !== input.id || item.row.title === input.title) return item;
        changed = true;
        return { ...item, row: { ...item.row, title: input.title } };
      }
      const change = changes.get(item.row.id);
      if (!change) return item;
      const properties = { ...item.row.properties };
      for (const [id, value] of Object.entries(change.set)) {
        const property = byId.get(id);
        if (!property || !STORED.has(property.type)) continue;
        if (value === null || value === undefined) delete properties[property.key];
        else properties[property.key] = value;
      }
      for (const id of change.unset) {
        const property = byId.get(id);
        if (property) delete properties[property.key];
      }
      if (same(properties, item.row.properties)) return item;
      changed = true;
      return { ...item, row: { ...item.row, properties } };
    });
    return changed ? out : null;
  };
  patcher.cells = (rows, op, raw) => {
    const documents = rows.flatMap((i) => (i.kind === "row" ? [i.row] : []));
    if (op === "doc.rename" || op === "doc.delete") return documentCells(documents, op, raw);
    if (op !== "database.setValues") return null;
    const changes = valueChanges(raw);
    const byId = propertiesById();
    return new Map(
      documents.flatMap((row) => {
        const change = changes.get(row.id);
        if (!change) return [];
        const ids = [...Object.keys(change.set), ...change.unset];
        const keys = ids.flatMap((id) => byId.get(id)?.key ?? []);
        return valueCells(row.id, row.properties, keys);
      }),
    );
  };
  return patcher;
}

// A database's definition: view settings, view and property renames, the order of options.
const definitionPatcher: Patcher<DatabaseDefinition> = (rows, op, raw) => {
  const def = rows[0];
  if (!def) return null;
  const input = raw as { id: string; name?: string; type?: string; config?: object };
  if (op === "database.updateView" || op === "database.renameView") {
    const index = def.views.findIndex((v) => v.id === input.id);
    if (index === -1) return null;
    const views = [...def.views];
    const view = views[index]!;
    views[index] = {
      ...view,
      ...(input.name ? { name: input.name } : {}),
      ...(input.type ? { type: input.type as typeof view.type } : {}),
      config: { ...view.config, ...input.config },
    };
    return [{ ...def, views }];
  }
  if (op === "database.renameProperty") {
    const index = def.properties.findIndex((p) => p.id === input.id);
    if (index === -1 || !input.name) return null;
    const properties = [...def.properties];
    properties[index] = { ...properties[index]!, name: input.name };
    return [{ ...def, properties }];
  }
  if (op === "database.moveOption") {
    const move = raw as { propertyId: string; optionId: string; index: number };
    const property = def.properties.find((p) => p.id === move.propertyId);
    const option = property?.config.options?.find((o) => o.id === move.optionId);
    if (!property || !option) return null;
    const options = property.config.options!.filter((o) => o !== option);
    options.splice(move.index, 0, option);
    const moved = { ...property, config: { ...property.config, options } };
    return [{ ...def, properties: def.properties.map((p) => (p === property ? moved : p)) }];
  }
  return null;
};

export function patcherFor(
  name: LiveQueryName,
  params: unknown,
  ctx: PatchContext,
): Patcher<unknown> | undefined {
  switch (name) {
    case "doc.children":
      return childrenPatcher(params as LiveParams<"doc.children">) as Patcher<unknown>;
    case "doc.get":
      return docGetPatcher as Patcher<unknown>;
    case "doc.ancestors":
      return ancestorsPatcher as Patcher<unknown>;
    case "doc.tree":
      return treePatcher as Patcher<unknown>;
    case "doc.search":
      return searchPatcher as Patcher<unknown>;
    case "database.view":
      return viewPatcher(params as DatabaseViewParams, ctx) as Patcher<unknown>;
    case "database.get":
      return definitionPatcher as Patcher<unknown>;
    default:
      return undefined;
  }
}

// Overlays over any live source

type Pending = { id: number; op: string; input: unknown; settled: boolean };

export type Overlays = {
  // The writes run in this process: by the first emission they are usually committed.
  readonly inProcess: boolean;
  // Starts showing an operation's patch; settle once it is done (ok: until the next real emission
  // of each query, failed: at once).
  begin(op: string, input: unknown): (ok: boolean) => void;
  pending(): readonly Pending[];
  // Stops showing what is done, after an undo or redo: its result may never be delivered.
  dropSettled(): void;
  subscribe(listener: () => void): () => void;
};

export function createOverlays({ inProcess = false } = {}): Overlays {
  let pending: Pending[] = [];
  let next = 1;
  const listeners = new Set<() => void>();
  const changed = () => {
    for (const listener of [...listeners]) listener();
  };
  return {
    inProcess,
    begin(op, input) {
      const entry: Pending = { id: next++, op, input, settled: false };
      pending = [...pending, entry];
      changed();
      return (ok) => {
        if (!ok) {
          pending = pending.filter((p) => p !== entry);
          changed();
          return;
        }
        entry.settled = true;
        // Queries the operation did not change never re-emit: stop applying it after a while.
        setTimeout(() => {
          if (!pending.includes(entry)) return;
          pending = pending.filter((p) => p !== entry);
          changed();
        }, 2000);
      };
    },
    pending: () => pending,
    dropSettled() {
      if (!pending.some((p) => p.settled)) return;
      pending = pending.filter((p) => !p.settled);
      changed();
    },
    subscribe(listener) {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
  };
}

// Which patches one query still needs. A result can be of a read made before the operation (another
// change set it off), so the first one after it does not end its patch: what tells is whether the
// cells the operation changes still hold what they held before.
function trackPatches<T>(patcher: Patcher<T>, { inProcess, pending }: Overlays) {
  const done = new Set<number>();
  // By operation and cell, what a result from before it can hold: the rows as they were, and as
  // the operations ahead of it leave them.
  const before = new Map<number, Map<string, Set<string>>>();
  const remember = (p: Pending, cells: Cells | null | undefined) => {
    const known = before.get(p.id) ?? new Map<string, Set<string>>();
    before.set(p.id, known);
    for (const [name, value] of cells ?? [])
      known.set(name, (known.get(name) ?? new Set()).add(value));
  };
  const apply = (rows: readonly T[], each?: (p: Pending, rows: readonly T[]) => void) => {
    let data = rows;
    for (const p of pending()) {
      each?.(p, data);
      if (!done.has(p.id)) data = patcher(data, p.op, p.input) ?? data;
    }
    return data;
  };
  return {
    apply: (rows: readonly T[]) => apply(rows),
    // The operations changed; `rows` is what the source last said, null when it has not yet.
    follow(rows: readonly T[] | null) {
      const live = new Set(pending().map((p) => p.id));
      for (const id of [...done, ...before.keys()]) {
        if (live.has(id)) continue;
        done.delete(id);
        before.delete(id);
      }
      if (!rows || pending().every((p) => before.has(p.id))) return;
      const states: (readonly T[])[] = [];
      apply(rows, (p, data) => {
        states.push(data);
        if (before.has(p.id)) return;
        for (const state of states) remember(p, patcher.cells?.(state, p.op, p.input));
      });
    },
    // A result from the source.
    receive(rows: readonly T[]) {
      const seen = new Set<Pending>();
      // Cells an earlier operation is seen in: for the ones behind it that is still before.
      const taken = new Set<string>();
      for (const p of pending()) {
        if (done.has(p.id)) continue;
        const cells = patcher.cells?.(rows, p.op, p.input);
        if (!cells) {
          if (p.settled || inProcess) done.add(p.id);
          continue;
        }
        const known = before.get(p.id);
        const moved = [...cells].filter(([name, value]) => known?.get(name)?.has(value) === false);
        if (moved.some(([name]) => !taken.has(name))) seen.add(p);
        else {
          remember(p, new Map(moved));
          // Or the rows are as it leaves them.
          if (p.settled && cells.size > 0 && patcher(rows, p.op, p.input) === null) seen.add(p);
        }
        for (const [name] of moved) taken.add(name);
      }
      // With one change to a document the ones to it ahead of that are in the rows too.
      const later = new Set<string>();
      for (const p of [...pending()].reverse()) {
        const { id } = p.input as { id?: string };
        if (!seen.has(p) && !(id && later.has(id))) continue;
        if (id) later.add(id);
        done.add(p.id);
      }
    },
  };
}

// Shows `source`'s states with the pending operations' patches on top, each until the source shows
// the result itself.
export function overlaySource<T>(
  source: LiveSource<T>,
  patcher: Patcher<T>,
  overlays: Overlays,
): LiveSource<T> {
  return (emit) => {
    let real: LiveState<T> | null = null;
    const patches = trackPatches(patcher, overlays);
    let shown: LiveState<T> | null = null;
    // `now`: a change of the pending operations, which happens in the handler of the input that
    // made it, so the patch paints in that task (the registry batches the rest per frame).
    const show = (now = false) => {
      if (!real) return;
      const data = real.isLoading ? real.data : patches.apply(real.data);
      const next = data === real.data ? real : { ...real, data };
      if (next === shown) return;
      shown = next;
      emit(next, { now });
    };
    const stop = source((state, options) => {
      real = state;
      if (!state.isLoading) patches.receive(state.data);
      show(options?.now);
    });
    const off = overlays.subscribe(() => {
      patches.follow(real && !real.isLoading ? real.data : null);
      show(true);
    });
    return () => {
      off();
      stop();
    };
  };
}

// The undo label of a change that has painted but not committed (LYD-259)

// The undo label an operation will record, or null when it records none (queries, history: false).
export function recordedLabel(
  id: string,
  options: { history?: boolean; label?: string } | undefined,
): string | null {
  const op = (operations as Record<string, { kind: string; summary: string; undo?: unknown }>)[id];
  // `undo: { none }` operations record no step; composites record their parts' inverses.
  const notUndoable = typeof op?.undo === "object" && op.undo !== null;
  if (!op || op.kind !== "mutation" || options?.history === false || notUndoable) return null;
  return options?.label ?? op.summary;
}

type HistorySource = {
  state(scope?: string): HistoryState;
  subscribe(listener: (scope: string) => void): () => void;
};

// The change is on screen before the runtime records its undo step, so for that moment the real
// history still names the step before it. While a recorded operation is in flight, its scope
// reports it as the next undo (undo waits for it anyway).
export function pendingHistory(base: HistorySource) {
  const pending = new Map<string, string[]>();
  const shown = new Map<string, { real: HistoryState; label: string; state: HistoryState }>();
  const listeners = new Set<(scope: string) => void>();
  const notify = (scope: string) => {
    for (const listener of [...listeners]) listener(scope);
  };
  return {
    // Returns the function to call once the step is recorded (or the operation failed).
    begin(scope: string, label: string): () => void {
      const labels = [...(pending.get(scope) ?? []), label];
      pending.set(scope, labels);
      notify(scope);
      let ended = false;
      return () => {
        if (ended) return;
        ended = true;
        const rest = (pending.get(scope) ?? []).filter((l, i, all) => i !== all.indexOf(label));
        if (rest.length) pending.set(scope, rest);
        else pending.delete(scope);
        notify(scope);
      };
    },
    state(scope = "default"): HistoryState {
      const real = base.state(scope);
      const label = pending.get(scope)?.at(-1);
      if (label === undefined) return real;
      // Stable per (real state, label), for useSyncExternalStore.
      const cached = shown.get(scope);
      if (cached && cached.real === real && cached.label === label) return cached.state;
      const state = { ...real, canUndo: true, undoLabel: label, canRedo: false, redoLabel: null };
      shown.set(scope, { real, label, state });
      return state;
    },
    subscribe(listener: (scope: string) => void) {
      listeners.add(listener);
      const off = base.subscribe(listener);
      return () => {
        listeners.delete(listener);
        off();
      };
    },
  };
}
