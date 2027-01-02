// The sync engine for connectors (`./types.ts`): plans what a source's items change in a
// collection (pure, tested), then writes it through operations in one transaction, so a sync is
// one undo step.
import { checkValue, titleOf, withOptionNames } from "@lydie/contract";
import type { DatabaseProperty, PropertyValue } from "@lydie/contract";
import { allPagesView } from "@lydie/contract/collection";

import type { Backend, TransactionOps } from "../backend.ts";
import type { SourceDef, SourceField, SourceItem } from "./types.ts";
import { LINK_FIELD } from "./types.ts";

// What the engine needs of a collection's pages.
export type SyncRow = {
  id: string;
  title: string;
  properties: Readonly<Record<string, unknown>>;
};

export type PropertyToAdd = { name: string; type: SourceField["type"]; key: string };

export type RowWrite = {
  id?: string;
  title?: string;
  values: Record<string, PropertyValue>;
  markdown?: string;
};

export type SyncPlan = {
  addProperties: PropertyToAdd[];
  writes: RowWrite[];
  created: number;
  updated: number;
  unchanged: number;
};

type PropertyLike = Pick<DatabaseProperty, "name" | "type" | "key" | "config">;

// The collection's property for each field (its key), and the ones to add. A field is the
// property with its key, else the one with its name (any case), so a person's own "Year" is used.
export function resolveFields(
  properties: readonly PropertyLike[],
  fields: readonly SourceField[],
): { keys: Map<string, PropertyLike>; add: PropertyToAdd[] } {
  const keys = new Map<string, PropertyLike>();
  const add: PropertyToAdd[] = [];
  for (const field of [LINK_FIELD, ...fields]) {
    const found =
      properties.find((p) => p.key === field.key) ??
      properties.find((p) => p.name.toLowerCase() === field.name.toLowerCase());
    if (found) {
      keys.set(field.key, found);
      continue;
    }
    const property = { name: field.name, type: field.type, key: field.key, config: {} };
    keys.set(field.key, property);
    add.push({ name: field.name, type: field.type, key: field.key });
  }
  return { keys, add };
}

// A value as the property would store it, for comparing (select names trimmed, lists de-duplicated);
// undefined when the property cannot take it (a person's own property of another type).
function stored(p: PropertyLike, value: PropertyValue): PropertyValue | undefined {
  const checked = checkValue({ type: p.type, config: p.config }, value);
  return checked.ok ? checked.value : undefined;
}

const same = (a: unknown, b: unknown) => JSON.stringify(a ?? null) === JSON.stringify(b ?? null);

// Values of `item` that differ from the page's, by property key.
function changedValues(
  keys: Map<string, PropertyLike>,
  item: SourceItem,
  current: Readonly<Record<string, unknown>>,
): Record<string, PropertyValue> {
  const out: Record<string, PropertyValue> = {};
  const values: Record<string, PropertyValue | null> = {
    ...item.values,
    [LINK_FIELD.key]: item.link,
  };
  for (const [fieldKey, value] of Object.entries(values)) {
    if (value === null || value === undefined) continue;
    const p = keys.get(fieldKey);
    if (!p) continue;
    const given = stored(p, value);
    if (given === undefined || given === null) continue;
    // The source goes on calling a renamed option what it was.
    const next = withOptionNames(p, given);
    const now = stored(p, current[p.key] as PropertyValue) ?? current[p.key];
    // The page was matched by its Link: one written another way (case, a trailing slash) stays.
    if (fieldKey === LINK_FIELD.key && typeof now === "string" && now) continue;
    if (!same(now, next)) out[p.key] = next;
  }
  return out;
}

// SourceDef.defaults for the properties the collection has (by key, else name), checked.
function defaultValues(
  properties: readonly PropertyLike[],
  defaults: Readonly<Record<string, PropertyValue>> | undefined,
): Record<string, PropertyValue> {
  const out: Record<string, PropertyValue> = {};
  for (const [name, value] of Object.entries(defaults ?? {})) {
    const p =
      properties.find((q) => q.key === name) ??
      properties.find((q) => q.name.toLowerCase() === name.toLowerCase());
    const v = p ? stored(p, value) : undefined;
    if (p && v !== undefined && v !== null) out[p.key] = v;
  }
  return out;
}

export const normalizeLink = (link: string) => link.trim().replace(/\/+$/, "").toLowerCase();

// What pulling `items` changes: new items become pages (title, values, markdown); pages already
// there (same Link) get the source's values where they differ. Nothing is deleted.
export function planSync(input: {
  properties: readonly PropertyLike[];
  rows: readonly SyncRow[];
  items: readonly SourceItem[];
  fields: readonly SourceField[];
  // SourceDef.defaults: values for created pages only.
  defaults?: Readonly<Record<string, PropertyValue>>;
}): SyncPlan {
  const { keys, add } = resolveFields(input.properties, input.fields);
  const linkKey = keys.get(LINK_FIELD.key)!.key;
  const byLink = new Map<string, SyncRow>();
  for (const row of input.rows) {
    const link = row.properties[linkKey];
    if (typeof link === "string" && link && !byLink.has(normalizeLink(link))) {
      byLink.set(normalizeLink(link), row);
    }
  }
  const plan: SyncPlan = { addProperties: add, writes: [], created: 0, updated: 0, unchanged: 0 };
  const defaults = defaultValues(input.properties, input.defaults);
  const seen = new Set<string>();
  for (const item of input.items) {
    const link = normalizeLink(item.link);
    if (!link || seen.has(link)) continue;
    seen.add(link);
    const row = byLink.get(link);
    if (row) {
      const values = changedValues(keys, item, row.properties);
      if (Object.keys(values).length === 0) plan.unchanged++;
      else {
        plan.writes.push({ id: row.id, values });
        plan.updated++;
      }
      continue;
    }
    plan.writes.push({
      title: titleOf(item.title),
      values: { ...defaults, ...changedValues(keys, item, {}) },
      ...(item.markdown ? { markdown: item.markdown } : {}),
    });
    plan.created++;
  }
  return plan;
}

// Filling in one page from a lookup's match: the source's values, never the title or text.
export function planFill(input: {
  properties: readonly PropertyLike[];
  row: SyncRow;
  item: SourceItem;
  fields: readonly SourceField[];
}): SyncPlan {
  const { keys, add } = resolveFields(input.properties, input.fields);
  const values = changedValues(keys, input.item, input.row.properties);
  const changed = Object.keys(values).length > 0;
  return {
    addProperties: add,
    writes: changed ? [{ id: input.row.id, values }] : [],
    created: 0,
    updated: changed ? 1 : 0,
    unchanged: changed ? 0 : 1,
  };
}

// Pages of a lookup collection that have no Link yet: the ones "Fill in details" looks up.
export function rowsWithoutLink(
  properties: readonly PropertyLike[],
  rows: readonly SyncRow[],
): SyncRow[] {
  const { keys } = resolveFields(properties, []);
  const linkKey = keys.get(LINK_FIELD.key)!.key;
  return rows.filter((r) => {
    const link = r.properties[linkKey];
    return !(typeof link === "string" && link.trim()) && r.title.trim() !== "";
  });
}

// A matching title, for picking a lookup's result for a page: case, accents and punctuation aside.
export function titleKey(title: string): string {
  return title
    .normalize("NFKD")
    .replace(/[̀-ͯ]/g, "")
    .toLowerCase()
    .replace(/^(the|a|an)\s+/, "")
    .replace(/[^\p{L}\p{M}\p{N}]+/gu, " ")
    .trim();
}

const WRITE_BATCH = 500;

export async function writePlan(ops: TransactionOps, databaseId: string, plan: SyncPlan) {
  if (plan.addProperties.length > 0) {
    await ops.database.changeSchema({ databaseId, add: plan.addProperties });
  }
  const ids: string[] = [];
  for (let i = 0; i < plan.writes.length; i += WRITE_BATCH) {
    const rows = plan.writes.slice(i, i + WRITE_BATCH);
    const out = await ops.database.writeRows({ databaseId, rows });
    ids.push(...out.rows.map((r) => r.id));
  }
  return ids;
}

// Every page of the collection with its stored values (pages of 1,000, unfiltered).
export async function readRows(backend: Backend, databaseId: string): Promise<SyncRow[]> {
  const rows: SyncRow[] = [];
  for (let offset = 0; ; offset += 1000) {
    const result = await backend.ops.database.query({
      databaseId,
      view: allPagesView(),
      window: { offset, limit: 1000 },
    });
    rows.push(...result.rows.map((r) => ({ id: r.id, title: r.title, properties: r.properties })));
    if (!result.hasMore) return rows;
  }
}

export type SyncResult = { created: number; updated: number; unchanged: number; ids: string[] };

export type SyncOptions = {
  // false: not an undo step of its own (a sync that runs by itself when the collection opens).
  history?: boolean;
  scope?: string;
  // The undo step's name; default "Sync from <source>".
  label?: string;
};

async function definitionOf(backend: Backend, databaseId: string) {
  const [definition] = await backend.query("database.get", { id: databaseId });
  if (!definition) throw new Error("This collection is gone");
  return definition;
}

const txOptions = (options: SyncOptions) => ({
  ...(options.history === false ? { history: false } : {}),
  ...(options.scope ? { scope: options.scope } : {}),
});

// Pulls a feed and writes what changed, as one step ("Sync from Letterboxd"). Reads come first,
// outside the write transaction (where reads share one connection, a read inside it would wait
// for the transaction).
export async function syncFeed(
  backend: Backend,
  databaseId: string,
  source: SourceDef,
  items: readonly SourceItem[],
  options: SyncOptions = {},
): Promise<SyncResult> {
  const definition = await definitionOf(backend, databaseId);
  const plan = planSync({
    properties: definition.properties,
    rows: await readRows(backend, databaseId),
    items,
    fields: source.fields,
    ...(source.defaults ? { defaults: source.defaults } : {}),
  });
  if (plan.writes.length === 0 && plan.addProperties.length === 0) {
    return { created: 0, updated: 0, unchanged: plan.unchanged, ids: [] };
  }
  const ids = await backend.transaction(
    options.label ?? `Sync from ${source.name}`,
    (ops) => writePlan(ops, databaseId, plan),
    txOptions(options),
  );
  return { created: plan.created, updated: plan.updated, unchanged: plan.unchanged, ids };
}

// Adds lookup results as pages (the "Add from …" search), or refreshes the ones already there.
export async function addItems(
  backend: Backend,
  databaseId: string,
  source: SourceDef,
  items: readonly SourceItem[],
  options: SyncOptions = {},
): Promise<SyncResult> {
  return syncFeed(backend, databaseId, source, items, {
    label: `Add from ${source.name}`,
    ...options,
  });
}

// Fills in pages from their chosen matches (page id → item), as one step.
export async function fillRows(
  backend: Backend,
  databaseId: string,
  source: SourceDef,
  matches: ReadonlyMap<string, SourceItem>,
  options: SyncOptions = {},
): Promise<SyncResult> {
  const definition = await definitionOf(backend, databaseId);
  const rows = new Map((await readRows(backend, databaseId)).map((r) => [r.id, r]));
  const { add } = resolveFields(definition.properties, source.fields);
  const plan: SyncPlan = { addProperties: add, writes: [], created: 0, updated: 0, unchanged: 0 };
  for (const [rowId, item] of matches) {
    const row = rows.get(rowId);
    if (!row) continue;
    const one = planFill({ properties: definition.properties, row, item, fields: source.fields });
    plan.writes.push(...one.writes);
    plan.updated += one.updated;
    plan.unchanged += one.unchanged;
  }
  if (plan.writes.length === 0)
    return { created: 0, updated: 0, unchanged: plan.unchanged, ids: [] };
  const ids = await backend.transaction(
    `Fill in details from ${source.name}`,
    (ops) => writePlan(ops, databaseId, plan),
    txOptions(options),
  );
  return { created: 0, updated: plan.updated, unchanged: plan.unchanged, ids };
}
