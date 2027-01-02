import {
  checkValue,
  convertValue,
  findOption,
  formatsNumbers,
  formatUniqueId,
  fromFileValue,
  isPersonsOwn,
  isStoredType,
  isUuid,
  keepFormerNames,
  linkKey,
  localTime,
  LydieError,
  NO_KEY,
  OPTION_TYPES,
  optionIndex,
  optionKey,
  ownedBy,
  ownedId,
  ownerRoleOf,
  ownValue,
  parseExpression,
  personBehind,
  renameOptionsInFilter,
  renameOptionsInView,
  sameOwner,
  ViewConfig,
  withFormerNames,
  withOptionNames,
  withSpelledOptionNames,
} from "@lydie/contract";
import type {
  Automation,
  AutomationAction,
  AutomationTrigger,
  Color,
  Database,
  DatabaseConfig,
  DatabaseDefinition,
  DatabaseOwner,
  DatabaseProperty,
  DatabaseView,
  Document,
  FilterNode,
  GroupKey,
  Operations,
  ParsedInputOf,
  PropertyConfig,
  PropertyConfigInput,
  PropertyInput,
  PropertyType,
  PropertyValue,
  SchemaRewrite,
  SelectOption,
  ViewGroup,
  ViewInput,
  ViewType,
  WrittenRow,
} from "@lydie/contract";
import {
  groupedValues,
  groupMoveValues,
  impliedValues,
  removeOptionInFilter,
  removeOptionInView,
  retypeInFilter,
} from "@lydie/contract/collection";
import { generateKeyBetween, generateNKeysBetween } from "fractional-indexing";

import type { ActivityHint } from "../activity.ts";
import { resolveActions, resolveAutomations } from "../database/automations.ts";
import {
  resolveFilterRefs,
  resolvePageLayouts,
  resolver,
  resolveView,
  resolveViewConfig,
  resolveWindow,
  rowResolver,
} from "../database/refs.ts";
import { queryContext, queryRelated, viewQueryOf } from "../database/related.ts";
import { reconcileTwoWay } from "../database/two-way.ts";
import { bucketOf, runView, templatesOf } from "../database/view.ts";
import type { ViewContext } from "../database/view.ts";
import { plain } from "../places.ts";
import type { DatabasesRead, DatabasesWrite, DbRead, DbTx } from "../ports.ts";
import { placeInTie, placePage, rekey, stillTied } from "../position.ts";
import type { Place, Placement } from "../position.ts";
import { relationKeysIn } from "../property-links.ts";
import { relinkRelations, renameLinkProperty } from "../relation-links.ts";
import type { Handlers, MutationContext, QueryContext } from "../runtime.ts";
import { relinkProperties, requireDoc, requireLive, unsupported, withTargets } from "./doc.ts";

type Tx = DbRead | DbTx;

function dbs(tx: DbTx): DatabasesRead & DatabasesWrite;
function dbs(tx: DbRead): DatabasesRead;
function dbs(tx: Tx): DatabasesRead {
  return tx.databases ?? unsupported("Databases");
}

// `workspaceId`: the only one it may be in, for one that something else names by its id.
export async function requireDatabase(
  tx: Tx,
  id: string,
  workspaceId?: string,
): Promise<{ database: Database; doc: Document }> {
  const database = await dbs(tx).get(id);
  const isElsewhere = workspaceId !== undefined && database?.workspaceId !== workspaceId;
  if (!database || database.deletedAt || isElsewhere)
    throw new LydieError("not_found", `Database ${id} not found`);
  const doc = await requireLive(tx, id);
  return { database, doc };
}

// The same for what undo puts back: the collection may be a page again or in the trash by now, and
// what it held comes back with it.
async function anyDatabase(tx: Tx, id: string): Promise<{ database: Database; doc: Document }> {
  const database = await dbs(tx).get(id);
  const doc = await tx.docs.get(id);
  if (!database || !doc) throw new LydieError("not_found", `Database ${id} not found`);
  return { database, doc };
}

async function requireProperty(tx: Tx, id: string, options: { live?: boolean } = {}) {
  const p = await dbs(tx).property(id);
  if (!p || (options.live !== false && p.deletedAt)) {
    throw new LydieError("not_found", `Database property ${id} not found`);
  }
  return p;
}

async function requireView(tx: Tx, id: string, options: { live?: boolean } = {}) {
  const v = await dbs(tx).view(id);
  if (!v || (options.live !== false && v.deletedAt)) {
    throw new LydieError("not_found", `Database view ${id} not found`);
  }
  return v;
}

export async function definitionOf(tx: Tx, id: string): Promise<DatabaseDefinition> {
  const { database } = await requireDatabase(tx, id);
  const [properties, views] = await Promise.all([dbs(tx).properties(id), dbs(tx).views(id)]);
  return { database, properties, views };
}

// What an owned database refuses (LYD-712): losing a property its plugin reads, or its being a
// database. Against accidents, not a boundary: setOwner lifts it. The file bridge writes what the
// folder says, and the owner's next ensureOwned repairs it.
const guarded = (ctx: MutationContext) => ctx.actor.type !== "system";

function refuseBound(
  ctx: MutationContext,
  database: Database | null,
  p: Pick<DatabaseProperty, "id" | "name">,
  what: string,
) {
  const owner = database?.config.owner;
  if (!owner || !guarded(ctx) || !ownerRoleOf(owner, p.id)) return;
  throw new LydieError(
    "forbidden",
    `${p.name} cannot ${what}: the ${owner.plugin} plugin reads it`,
    {
      hint: "Give the plugin another property for this (database.setOwner), or remove the owner.",
      details: { owner: { plugin: owner.plugin, key: owner.key }, propertyId: p.id },
    },
  );
}

const stamp = (ctx: MutationContext) => ({ updatedAt: ctx.now, updatedBy: ctx.actorRef });

function changedKeys(before: Document["properties"], after: Document["properties"]): string[] {
  return [...new Set([...Object.keys(before), ...Object.keys(after)])].filter(
    (key) => JSON.stringify(ownValue(before, key)) !== JSON.stringify(ownValue(after, key)),
  );
}

function changed(
  ctx: MutationContext,
  workspaceId: string,
  id: string,
  change: "database" | "properties" | "views" | "options",
) {
  ctx.emit("database.changed", workspaceId, { id, change });
}

// Ordering of properties and views (fractional keys, like documents)

type Item = { id: string; sortKey: string };

// The slot of a property or a view, with room made for it among those that share a key.
async function placeWithRoom(
  ctx: MutationContext,
  table: "properties" | "views",
  items: readonly Item[],
  placement: Placement,
  moving?: Item,
): Promise<{ sortKey: string; back: string | undefined }> {
  const { sortKey } = placement;
  const anchor = items.find((i) => i.id === (placement.afterId ?? placement.beforeId));
  const next = items.find((i) => anchor && i.id !== moving?.id && i.sortKey > anchor.sortKey);
  const place: Place = (sortKey
    ? { sortKey, siblings: stillTied(items, placement.siblings), back: moving?.sortKey }
    : placeInTie(items, placement, next?.sortKey ?? null, moving)) ?? {
    sortKey: placeAmong(items, placement, moving?.id),
    siblings: [],
    back: moving?.sortKey,
  };
  const store = dbs(ctx.tx);
  await rekey(ctx, place.siblings, (id, patch) =>
    table === "views" ? store.updateView(id, patch) : store.updateProperty(id, patch),
  );
  return place;
}

function placeAmong(items: readonly Item[], placement: Placement, excludeId?: string): string {
  if (placement.sortKey) return placement.sortKey;
  const list = items.filter((i) => i.id !== excludeId);
  const at = (id: string, field: string) => {
    const i = list.findIndex((x) => x.id === id);
    if (i === -1) throw new LydieError("invalid_input", `${field} ${id} is not in this database`);
    return i;
  };
  // Two devices can give two of them one key: the neighbour is the next one with another key.
  if (placement.afterId) {
    const key = list[at(placement.afterId, "afterId")]!.sortKey;
    return generateKeyBetween(key, list.find((x) => x.sortKey > key)?.sortKey ?? null);
  }
  if (placement.beforeId) {
    const key = list[at(placement.beforeId, "beforeId")]!.sortKey;
    return generateKeyBetween(list.filter((x) => x.sortKey < key).at(-1)?.sortKey ?? null, key);
  }
  return generateKeyBetween(list.at(-1)?.sortKey ?? null, null);
}

// Properties and views as a definition has them.
const partsOf = (parts: {
  properties: readonly DatabaseProperty[];
  views: readonly DatabaseView[];
}) => ({
  properties: parts.properties.map(({ id, name, type, key, config }): PropertyInput => ({
    id,
    name,
    type,
    key,
    config,
  })),
  views: parts.views.map(({ id, name, type, config }): ViewInput => ({ id, name, type, config })),
});

const FILE_KEYS: Partial<Record<PropertyType, string>> = {
  title: "name",
  createdTime: "ctime",
  updatedTime: "mtime",
};
const COLOR_CYCLE: readonly Color[] = [
  "gray",
  "brown",
  "orange",
  "yellow",
  "green",
  "blue",
  "purple",
  "pink",
  "red",
];
const STATUS_DEFAULTS: readonly [string, Color, SelectOption["group"]][] = [
  ["Not started", "default", "todo"],
  ["In progress", "blue", "inProgress"],
  ["Done", "green", "complete"],
];

// A list of options as it is stored. Each is one of `before` by its id, or without one by its name.
// Another name for the same id is a rename, unless the list was made before the option got the name it has.
function optionsFrom(
  ctx: MutationContext,
  type: PropertyType,
  given: PropertyConfigInput["options"] & {},
  before: readonly SelectOption[],
): SelectOption[] {
  const known = new Map<(typeof given)[number], SelectOption>();
  const byId = new Map(before.map((o) => [o.id, o]));
  for (const o of given) {
    const found = o.id && byId.get(o.id);
    if (found) known.set(o, found);
  }
  for (const as of [(name: string) => name, optionKey]) {
    const taken = new Set(known.values());
    const byName = new Map(before.filter((o) => !taken.has(o)).map((o) => [as(o.name), o]));
    for (const o of given) {
      if (o.id || known.has(o)) continue;
      const found = byName.get(as(o.name));
      if (found && byName.delete(as(o.name))) known.set(o, found);
    }
  }
  // A new one that differs from another only in case is that one.
  const spelled = new Map(
    given
      .filter((o) => o.id || known.has(o))
      .map((o) => [optionKey(o.name), o.id ? o.name : known.get(o)!.name]),
  );
  const names = new Set<string>();
  return given.flatMap((o) => {
    const was = known.get(o);
    if (!o.id && !was) {
      const other = spelled.get(optionKey(o.name));
      if (other !== undefined && other !== o.name) return [];
      spelled.set(optionKey(o.name), o.name);
    }
    const isOld = was?.formerNames?.some((f) => f.name === o.name && f.until > ctx.madeAt);
    const name = was && (!o.id || isOld) ? was.name : o.name.normalize("NFC");
    if (names.has(name)) throw new LydieError("invalid_input", `Duplicate option "${name}"`);
    names.add(name);
    const option: SelectOption = {
      ...o,
      id: o.id ?? was?.id ?? ctx.ids.uuid(),
      name,
      color: o.color ?? "default",
    };
    if (type === "status") option.group = o.group ?? was?.group ?? "todo";
    else delete option.group;
    return [withFormerNames(option, was, ctx.madeAt)];
  });
}

// The names options got, by the ones they had.
function renamesIn(before: PropertyConfig, after: PropertyConfig): Map<string, string> {
  const names = new Map((after.options ?? []).map((o) => [o.id, o.name]));
  const renamed = new Map<string, string>();
  for (const { id, name } of before.options ?? []) {
    const now = names.get(id);
    if (now !== undefined && now !== name) renamed.set(name, now);
  }
  return renamed;
}

// Settings an undo puts back: with the names its options got since, which an older app does not send either.
// One that gets a name back has not been without it.
function withKeptNames(config: PropertyConfig, before: PropertyConfig | undefined): PropertyConfig {
  if (!config.options || !before?.options) return config;
  const names = new Map(config.options.map((o) => [o.id, o.name]));
  const since = before.options.map((o) => ({
    ...o,
    formerNames: o.formerNames?.filter((f) => f.name !== names.get(o.id)),
  }));
  return { ...config, options: keepFormerNames(config.options, since) };
}

// Fills in what a type needs (option ids, status defaults) and rejects what it cannot use.
async function normaliseConfig(
  ctx: MutationContext,
  databaseId: string,
  type: PropertyType,
  config: PropertyConfigInput,
  // The property this config is for, when it has an id yet: a rollup may not read itself, and its
  // options keep who they are.
  self?: { id: string; config?: PropertyConfig },
): Promise<PropertyConfig> {
  const out = { ...config } as PropertyConfig;
  const selfId = self?.id;
  if (OPTION_TYPES.includes(type)) {
    let options = config.options ?? [];
    if (type === "status" && options.length === 0) {
      options = STATUS_DEFAULTS.map(([name, color, group]) => ({
        id: ctx.ids.uuid(),
        name,
        color,
        group,
      }));
    }
    out.options = optionsFrom(ctx, type, options, self?.config?.options ?? []);
  } else delete out.options;
  if (type === "relation") {
    const relation = out.relation;
    if (!relation)
      throw new LydieError("invalid_input", "A relation needs config.relation.databaseId");
    await requireDatabase(ctx.tx, relation.databaseId, await workspaceOf(ctx, databaseId));
    // The filter limiting the choices names the other database's properties.
    if (relation.filter) {
      const targets = await dbs(ctx.tx).properties(relation.databaseId);
      out.relation = {
        ...relation,
        filter: resolveFilterRefs(relation.filter, targets, ctx) ?? null,
      };
    }
  } else delete out.relation;
  if (type === "rollup") {
    const rollup = out.rollup;
    if (!rollup) throw new LydieError("invalid_input", "A rollup needs config.rollup");
    const relation = await requireProperty(ctx.tx, rollup.relationPropertyId);
    if (relation.type !== "relation" || relation.databaseId !== databaseId) {
      throw new LydieError(
        "invalid_input",
        "rollup.relationPropertyId must be a relation of this database",
      );
    }
    const target = await requireProperty(ctx.tx, rollup.targetPropertyId);
    if (target.databaseId !== relation.config.relation?.databaseId) {
      throw new LydieError(
        "invalid_input",
        "rollup.targetPropertyId must belong to the related database",
      );
    }
    // A rollup of a formula or rollup is evaluated in its collection (LYD-487); one that reads
    // itself, directly or through the rollup it reads, would never end. Longer cycles are cut
    // at run time (the value is empty).
    if (
      selfId &&
      (target.id === selfId ||
        (target.type === "rollup" && target.config.rollup?.targetPropertyId === selfId))
    ) {
      throw new LydieError("invalid_input", "A rollup cannot roll up itself");
    }
  } else delete out.rollup;
  if (type === "formula") {
    try {
      if (out.expression?.trim()) parseExpression(out.expression);
    } catch (error) {
      throw new LydieError("invalid_input", `Invalid formula: ${(error as Error).message}`);
    }
  } else delete out.expression;
  if (!formatsNumbers(type)) {
    delete out.numberFormat;
    delete out.decimals;
    delete out.currency;
  }
  if (type !== "date") {
    delete out.includeTime;
    delete out.range;
  }
  if (type !== "uniqueId" || !out.prefix) delete out.prefix;
  if (type === "button") {
    const button = out.button ?? { actions: [] };
    const properties = await dbs(ctx.tx).properties(databaseId);
    out.button = {
      ...(button.label ? { label: button.label } : {}),
      actions: await resolveActions(button.actions, properties, (id) =>
        collectionProperties(ctx, id, databaseId),
      ),
    };
  } else delete out.button;
  return out;
}

const workspaceOf = async (ctx: MutationContext, databaseId: string) =>
  (await dbs(ctx.tx).get(databaseId))?.workspaceId;

// A live collection's properties, for rules that name another collection's (null: none such).
async function collectionProperties(ctx: MutationContext, id: string, forDatabase: string) {
  const database = await dbs(ctx.tx).get(id);
  if (!database || database.deletedAt) return null;
  if (database.workspaceId !== (await workspaceOf(ctx, forDatabase))) return null;
  return dbs(ctx.tx).properties(id);
}

// What a page keeps under these is its look (`PAGE_OPTION_KEYS` in the plugin API), not a property.
const PAGE_OPTIONS: ReadonlySet<string> = new Set([
  "icon",
  "cover",
  "cover-position",
  "full-width",
]);

// Names may be 200 characters, keys 128: room is left for the number that makes one unique.
function uniqueKey(wanted: string, taken: ReadonlySet<string>): string {
  const base =
    wanted
      .trim()
      .replace(/^(file|formula|note|this)\./, "")
      .slice(0, 120)
      .replace(/[\uD800-\uDBFF]$/, "")
      .trim() || "property";
  if (!taken.has(base) && base !== NO_KEY && !PAGE_OPTIONS.has(base)) return base;
  for (let n = 2; ; n++) if (!taken.has(`${base} ${n}`)) return `${base} ${n}`;
}

// Keys in use: stored keys and formula names live in different namespaces of a .base file.
function takenKeys(
  properties: readonly DatabaseProperty[],
  type: PropertyType,
  excludeId?: string,
): Set<string> {
  const formulaLike = (t: PropertyType) =>
    t === "formula" || t === "rollup" || t === "createdBy" || t === "updatedBy" || t === "button";
  return new Set(
    properties
      .filter(
        (p) =>
          p.id !== excludeId &&
          (isStoredType(type) ? isStoredType(p.type) : formulaLike(type) && formulaLike(p.type)),
      )
      .map((p) => p.key),
  );
}

// Ids are one namespace for all databases, and a store refuses a second row with one.
async function requireFreeProperty(ctx: MutationContext, id: string): Promise<void> {
  if (await dbs(ctx.tx).property(id))
    throw new LydieError("conflict", `Property ${id} already exists`);
}

async function requireFreeView(ctx: MutationContext, id: string): Promise<void> {
  if (await dbs(ctx.tx).view(id)) throw new LydieError("conflict", `View ${id} already exists`);
}

// Which values of rows are links to pages follows from the schema: called before a change to it,
// and what it returns after.
async function watchRelations(
  ctx: MutationContext,
  databaseIds: readonly (string | undefined)[],
): Promise<() => Promise<void>> {
  const ids = [...new Set(databaseIds.filter((id) => id !== undefined))];
  const before = new Map<string, Set<string>>();
  for (const id of ids) before.set(id, await relationKeysIn(ctx.tx, id));
  return async () => {
    for (const [id, was] of before) {
      const is = await relationKeysIn(ctx.tx, id);
      const on = [...is].filter((key) => !was.has(key));
      const off = [...was].filter((key) => !is.has(key));
      if (on.length === 0 && off.length === 0) continue;
      const doc = await ctx.tx.docs.get(id);
      if (!doc) continue;
      const rows = await ctx.tx.docs.children(doc.workspaceId, id, { includeDeleted: true });
      await relinkRelations(ctx, rows, { on, off });
    }
  };
}

type Pending = Map<
  string,
  {
    doc: Document;
    next: Record<string, unknown>;
    changes: Map<string, { propertyId: string; key: string }>;
    // Where links in the values lead that are put back (`given`), and where those led that are gone.
    given?: Record<string, string> | undefined;
    unlinked?: Record<string, string>;
  }
>;

async function loadDocs(tx: Tx, ids: readonly string[]): Promise<Map<string, Document>> {
  const unique = [...new Set(ids)];
  return new Map((await tx.docs.getMany(unique)).map((d) => [d.id, d]));
}

// Pages a value or a setting names by id, which may be of any workspace the caller is in: those of this one.
async function namedDocs(tx: Tx, workspaceId: string, ids: readonly string[]) {
  const docs = await loadDocs(tx, ids);
  return new Map([...docs].filter(([, d]) => d.workspaceId === workspaceId));
}

async function writeRows(ctx: MutationContext, pending: Pending): Promise<string[]> {
  const updates: {
    id: string;
    patch: { properties: Document["properties"]; updatedAt: string; updatedBy: string };
  }[] = [];
  for (const [id, { doc, next }] of pending) {
    if (JSON.stringify(next) === JSON.stringify(doc.properties)) continue;
    updates.push({ id, patch: { properties: next as Document["properties"], ...stamp(ctx) } });
  }
  await ctx.tx.docs.updateMany(updates);
  for (const u of updates) {
    const entry = pending.get(u.id)!;
    const { doc } = entry;
    entry.unlinked = await relinkProperties(
      ctx,
      { ...doc, ...u.patch },
      doc.properties,
      entry.given,
    );
    ctx.emit(
      "doc.propertiesChanged",
      doc.workspaceId,
      { id: u.id, properties: u.patch.properties },
      rowHint(ctx, changedKeys(doc.properties, u.patch.properties), doc.title),
    );
  }
  return updates.map((u) => u.id);
}

// Runs `fn` as a schema rewrite of one database's rows (LYD-246): through the port's `rewrite`,
// which lets a backend that hides rows from the caller include them. Nested calls (a rewrite
// inside a rewrite of the same operation) run once. Rows written meanwhile are quiet in the
// activity log (`rowHint`), on every backend.
const activeRewrites = new WeakMap<MutationContext, SchemaRewrite>();
async function rewriting<T>(
  ctx: MutationContext,
  rewrite: SchemaRewrite,
  fn: () => Promise<T>,
): Promise<T> {
  if (activeRewrites.has(ctx)) return fn();
  const store = dbs(ctx.tx);
  activeRewrites.set(ctx, rewrite);
  try {
    return await (store.rewrite ? store.rewrite(rewrite, fn) : fn());
  } finally {
    activeRewrites.delete(ctx);
  }
}

// A rewritten row is not activity of its own: the schema change is one `database.changed` row
// (LYD-410). The event is still published (the file bridge writes the row's frontmatter).
// `title`: the row's, when the caller has it (the log would otherwise read it per row).
function rowHint(ctx: MutationContext, keys: string[], title?: string): ActivityHint {
  const hint: ActivityHint = title === undefined ? { keys } : { keys, title };
  return activeRewrites.has(ctx) ? { ...hint, quiet: true } : hint;
}

// Records `database.setValues` inverses (exact) restoring the previous values of every change,
// one per database. Rows changed by a schema rewrite get their own step, tagged with it, so undo
// restores them the same way (`rewriteOf`; default: the rewrite being undone, if any). After the
// rows are written, which tells where their links led.
function recordValuesInverse(
  ctx: MutationContext,
  pending: Pending,
  rewriteOf: (rowId: string) => SchemaRewrite | undefined = () => ctx.rewrite,
) {
  const byDatabase = new Map<
    string,
    {
      rowId: string;
      set: Record<string, PropertyValue>;
      unset: string[];
      linkTargets?: Record<string, string>;
    }[]
  >();
  const rewrites = new Map<string, SchemaRewrite>();
  for (const [id, { doc, next, changes, unlinked }] of pending) {
    const set: Record<string, PropertyValue> = {};
    const unset: string[] = [];
    for (const { propertyId, key } of changes.values()) {
      if (JSON.stringify(ownValue(doc.properties, key)) === JSON.stringify(ownValue(next, key)))
        continue;
      if (Object.hasOwn(doc.properties, key)) set[propertyId] = ownValue(doc.properties, key)!;
      else unset.push(propertyId);
    }
    if (Object.keys(set).length === 0 && unset.length === 0) continue;
    const rewrite = rewriteOf(id);
    const group = `${doc.parentId!}\u0000${rewrite ? JSON.stringify(rewrite) : ""}`;
    const list = byDatabase.get(group) ?? [];
    list.push({ rowId: id, set, unset, ...withTargets(unlinked ?? {}) });
    byDatabase.set(group, list);
    if (rewrite) rewrites.set(group, rewrite);
  }
  for (const [group, updates] of byDatabase) {
    const databaseId = group.slice(0, group.indexOf("\u0000"));
    const rewrite = rewrites.get(group);
    ctx.inverse(
      "database.setValues",
      { databaseId, updates, exact: true },
      rewrite ? { rewrite } : undefined,
    );
  }
}

function track(pending: Pending, doc: Document, p: Pick<DatabaseProperty, "id" | "key">) {
  let entry = pending.get(doc.id);
  if (!entry)
    pending.set(doc.id, (entry = { doc, next: { ...doc.properties }, changes: new Map() }));
  entry.changes.set(p.id, { propertyId: p.id, key: p.key });
  return entry.next;
}

// A value stored before its property was a relation (frontmatter as written): `[[links]]` naming a
// live row of the related database by title become its id; a value with none of those stays.
function resolveRelationValue(value: unknown, rowsByKey: ReadonlyMap<string, string>): unknown {
  if (typeof value !== "string" && !Array.isArray(value)) return value;
  const out = listOf(
    fromFileValue({ type: "relation" }, value, { idFor: (t) => rowsByKey.get(linkKey(t)) ?? null }),
  );
  return out.some((item, i) => item !== listOf(value)[i]) ? [...new Set(out)] : value;
}

// Whether a relation config change makes a pair that was not one (turned two-way, another side
// or another related database).
function pairs(was: PropertyConfig, now: PropertyConfig): boolean {
  const a = was.relation;
  const b = now.relation;
  return (
    !!b?.twoWay &&
    (!a?.twoWay || a.reversePropertyId !== b.reversePropertyId || a.databaseId !== b.databaseId)
  );
}

function rowsByTitle(rows: readonly Document[]): Map<string, string> {
  const out = new Map<string, string>();
  for (const row of rows) {
    const key = linkKey(row.title);
    if (!out.has(key)) out.set(key, row.id);
  }
  return out;
}

// When a relation is set up (added, turned two-way, restored, or given by a definition) over rows
// that already hold values: links naming rows of the related database become their ids, and a
// two-way pair is reconciled (reconcileTwoWay: each end becomes the union of both). One rewrite of
// both databases' rows with exact inverses, in the caller's undo step.
async function adoptRelation(ctx: MutationContext, p: DatabaseProperty): Promise<void> {
  const relation = p.config.relation;
  if (p.type !== "relation" || p.deletedAt || !relation) return;
  const store = dbs(ctx.tx);
  const found =
    relation.twoWay && relation.reversePropertyId
      ? await store.property(relation.reversePropertyId)
      : null;
  const reverse =
    found &&
    !found.deletedAt &&
    found.type === "relation" &&
    found.databaseId === relation.databaseId &&
    found.config.relation?.databaseId === p.databaseId
      ? found
      : null;
  const target = await dbs(ctx.tx).get(relation.databaseId);
  if (!target || target.deletedAt) return;
  const info = (databaseId: string, propertyId: string): SchemaRewrite => ({
    databaseId,
    propertyId,
    reason: "relation",
  });
  const own = info(p.databaseId, p.id);
  const other = info(relation.databaseId, reverse?.id ?? p.id);
  const { doc } = await anyDatabase(ctx.tx, p.databaseId);
  const rowsOf = (databaseId: string, rewrite: SchemaRewrite) =>
    rewriting(ctx, rewrite, () => ctx.tx.docs.children(doc.workspaceId, databaseId));
  const rows = await rowsOf(p.databaseId, own);
  const related =
    relation.databaseId === p.databaseId ? rows : await rowsOf(relation.databaseId, other);

  const pending: Pending = new Map();
  const values = new Map<string, Document>();
  const resolve = (list: readonly Document[], q: DatabaseProperty, by: Map<string, string>) => {
    for (const row of list) {
      const value = ownValue(row.properties, q.key);
      if (value === undefined) continue;
      const next = resolveRelationValue(value, by);
      if (next === value) continue;
      track(pending, row, q)[q.key] = next as PropertyValue;
    }
  };
  resolve(rows, p, rowsByTitle(related));
  if (reverse) resolve(related, reverse, rowsByTitle(rows));
  if (reverse) {
    const now = (row: Document) => ({
      ...row,
      properties: pending.get(row.id)?.next ?? row.properties,
    });
    const all = relation.databaseId === p.databaseId ? rows : [...rows, ...related];
    for (const row of all) values.set(row.id, row);
    const changes = reconcileTwoWay({ forward: p, reverse }, all.map(now));
    for (const [id, set] of changes) {
      const row = values.get(id)!;
      for (const [key, value] of Object.entries(set)) {
        const q = key === p.key && row.parentId === p.databaseId ? p : reverse;
        const next = track(pending, row, q);
        if (value === null) delete next[key];
        else next[key] = value;
      }
    }
  }
  if (pending.size === 0) return;
  const rewriteOf = (id: string) => (pending.get(id)?.doc.parentId === p.databaseId ? own : other);
  const byRewrite = new Map<SchemaRewrite, Pending>([
    [own, new Map()],
    [other, new Map()],
  ]);
  for (const [id, entry] of pending) byRewrite.get(rewriteOf(id))!.set(id, entry);
  for (const [rewrite, batch] of byRewrite) {
    if (batch.size > 0) await rewriting(ctx, rewrite, () => writeRows(ctx, batch));
  }
  recordValuesInverse(ctx, pending, rewriteOf);
}

const wholeNumber = (v: unknown): v is number =>
  typeof v === "number" && Number.isSafeInteger(v) && v > 0;

// 1 + the largest number under `key` in any row of the database, trashed rows included.
function nextUniqueId(ctx: MutationContext, databaseId: string, key: string) {
  return dbs(ctx.tx).nextUniqueId(databaseId, key);
}

// Numbers every row of the database, trashed ones too, in creation order, as one rewrite with an
// exact inverse. `keep`: rows that already hold a number not used by an earlier row keep it (a
// property added over existing values); the others continue after the largest.
async function numberRows(
  ctx: MutationContext,
  p: DatabaseProperty,
  keep: boolean,
): Promise<number> {
  const info: SchemaRewrite = {
    databaseId: p.databaseId,
    propertyId: p.id,
    reason: "uniqueId",
  };
  return rewriting(ctx, info, async () => {
    const { doc } = await requireDatabase(ctx.tx, p.databaseId);
    const rows = await ctx.tx.docs.children(doc.workspaceId, p.databaseId, {
      includeDeleted: true,
    });
    rows.sort((a, b) =>
      a.createdAt !== b.createdAt ? (a.createdAt < b.createdAt ? -1 : 1) : a.id < b.id ? -1 : 1,
    );
    const kept = new Set<string>();
    const used = new Set<number>();
    let next = 1;
    if (keep) {
      for (const row of rows) {
        const v = ownValue(row.properties, p.key);
        if (!wholeNumber(v) || used.has(v)) continue;
        used.add(v);
        kept.add(row.id);
        next = Math.max(next, v + 1);
      }
    }
    const pending: Pending = new Map();
    for (const row of rows) {
      if (kept.has(row.id)) continue;
      const value = next++;
      if (ownValue(row.properties, p.key) !== value) track(pending, row, p)[p.key] = value;
    }
    const written = await writeRows(ctx, pending);
    recordValuesInverse(ctx, pending, () => info);
    return written.length;
  });
}

// The key "id" is a document's identity in a folder (the file bridge writes it on new files).
function checkUniqueIdKey(type: PropertyType, key: string) {
  if (type === "uniqueId" && key === "id") {
    throw new LydieError("invalid_input", 'The key "id" is reserved; pick another key', {
      hint: "In a folder, every page keeps its identity under id.",
    });
  }
}

const listOf = (v: unknown): string[] =>
  Array.isArray(v) ? v.map(String) : typeof v === "string" ? [v] : [];

function userOf(ctx: { actor: MutationContext["actor"] }): string | null {
  if (ctx.actor.type === "user") return ctx.actor.id;
  if (ctx.actor.type === "agent") return ctx.actor.onBehalfOf;
  return null;
}

function localDay(d: Date): string {
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
}

const VIEW_NAMES: Record<ViewType, string> = {
  table: "Table",
  board: "Board",
  list: "List",
  calendar: "Calendar",
  chart: "Chart",
};

// A board groups by the first status (else select) property, a calendar places rows by the first
// date property, and a chart groups like a board (else by month of the first date), when the
// caller did not say.
function completeView(
  type: ViewType,
  config: ViewConfig,
  properties: readonly DatabaseProperty[],
): ViewConfig {
  const out = { ...config, layout: { ...config.layout } };
  if (type === "board" && !out.groupBy) {
    const p =
      properties.find((x) => x.type === "status") ?? properties.find((x) => x.type === "select");
    if (p) out.groupBy = { propertyId: p.id, direction: "asc" };
  }
  if (type === "chart" && !out.groupBy && out.layout.chart?.kind !== "heatmap") {
    const p =
      properties.find((x) => x.type === "status") ??
      properties.find((x) => x.type === "select") ??
      properties.find((x) => x.type === "date");
    if (p)
      out.groupBy = {
        propertyId: p.id,
        direction: "asc",
        ...(p.type === "date" ? { dateBucket: "month" as const } : {}),
      };
  }
  if (type === "calendar" && !out.layout.calendarPropertyId) {
    const p = properties.find((x) => x.type === "date");
    if (p) out.layout.calendarPropertyId = p.id;
  }
  return out;
}

type SetValuesInput = {
  databaseId: string;
  rowIds?: string[] | undefined;
  set: Record<string, PropertyValue>;
  unset: string[];
  updates?:
    | {
        rowId: string;
        set: Record<string, PropertyValue>;
        unset: string[];
        linkTargets?: Record<string, string> | undefined;
      }[]
    | undefined;
  exact: boolean;
  newOptions?: Record<string, SelectOption[]> | undefined;
};

async function setValues(
  ctx: MutationContext,
  input: SetValuesInput,
): Promise<{ updated: string[]; addedOptions?: AddedOption[] }> {
  const { database, doc: dbDoc } = await (input.exact ? anyDatabase : requireDatabase)(
    ctx.tx,
    input.databaseId,
  );
  const properties = new Map((await dbs(ctx.tx).properties(database.id)).map((p) => [p.id, p]));
  const named = !input.exact
    ? nameOptions(ctx, input, properties)
    : ctx.undoing && !ctx.rewrite
      ? renamedSince(input, properties)
      : null;
  if (named?.changed)
    ctx.pin(input.updates ? { updates: named.updates, rowIds: undefined } : { set: named.set });
  const updates =
    named?.updates ??
    input.updates ??
    (input.rowIds ?? []).map((rowId) => ({
      rowId,
      set: named?.set ?? input.set,
      unset: input.unset,
      linkTargets: undefined,
    }));
  const rows = await loadDocs(
    ctx.tx,
    updates.map((u) => u.rowId),
  );
  const pending: Pending = new Map();
  const newOptions = named?.added ?? new Map<string, SelectOption[]>();
  const relationChanges: RelationChange[] = [];

  const propertyFor = (id: string) => {
    const p = properties.get(id);
    if (!p)
      throw new LydieError(
        "invalid_input",
        `Property ${id} is not a live property of this database`,
      );
    if (!isStoredType(p.type))
      throw new LydieError("invalid_input", `${p.name} (${p.type}) is computed and cannot be set`);
    return p;
  };

  for (const u of updates) {
    const row = rows.get(u.rowId);
    // Undo may restore trashed rows' values (a uniqueId backfill numbers them too).
    if (!row || (row.deletedAt && !input.exact) || row.parentId !== database.id) {
      throw new LydieError(
        "invalid_input",
        `${u.rowId} is not a live row of database ${database.id}`,
      );
    }
    for (const [propertyId, raw] of Object.entries(u.set)) {
      const p = propertyFor(propertyId);
      // Unset wins, as in doc.setProperties: on both ends of a relation.
      if (u.unset.includes(propertyId)) continue;
      let value: PropertyValue = raw;
      if (!input.exact) {
        const check = checkValue(p, raw);
        if (!check.ok) throw new LydieError("invalid_input", `${p.name}: ${check.message}`);
        value = check.value;
      }
      const next = track(pending, row, p);
      if (p.type === "relation" && !input.exact) {
        relationChanges.push({
          row,
          p,
          before: listOf(ownValue(row.properties, p.key)).filter(isUuid),
          after: listOf(value),
        });
      }
      // Undo puts a null back as the null it was.
      if (value === null && !input.exact) delete next[p.key];
      else next[p.key] = value;
    }
    for (const propertyId of u.unset) {
      const p = propertyFor(propertyId);
      const next = track(pending, row, p);
      if (p.type === "relation" && !input.exact) {
        relationChanges.push({
          row,
          p,
          before: listOf(ownValue(row.properties, p.key)).filter(isUuid),
          after: [],
        });
      }
      delete next[p.key];
    }
  }

  for (const { rowId, linkTargets } of updates) {
    const entry = linkTargets && pending.get(rowId);
    if (entry) entry.given = linkTargets;
  }

  const reassigned = await syncTwoWay(ctx, pending, relationChanges, rows);

  for (const [propertyId, added] of newOptions) {
    const p = properties.get(propertyId)!;
    const options = [...(p.config.options ?? [])];
    for (const option of added) options.splice(optionIndex(p.type, options, option), 0, option);
    const config = { ...p.config, options };
    await dbs(ctx.tx).updateProperty(p.id, { config, ...stamp(ctx) });
    ctx.inverse("database.updateProperty", { id: p.id, config: p.config, exact: true });
    changed(ctx, dbDoc.workspaceId, database.id, "options");
  }
  if (newOptions.size > 0) ctx.pin({ newOptions: Object.fromEntries(newOptions) });
  // Values people and agents set may set off automations; restored ones (undo) and rewrites do not.
  const updated = await writeSynced(
    ctx,
    pending,
    reassigned,
    !input.exact && !activeRewrites.has(ctx),
  );
  recordValuesInverse(ctx, pending, (id) => reassigned.get(id) ?? ctx.rewrite);
  const addedOptions = [...newOptions].flatMap(([id, added]) =>
    added.map(({ name }) => ({ propertyId: id, property: properties.get(id)!.name, option: name })),
  );
  return { updated, ...(addedOptions.length > 0 ? { addedOptions } : {}) };
}

// What an undo puts back names options as they were: one that got another name since is called that. Not
// the undo of a schema change, whose options get their old names back with it.
function renamedSince(input: SetValuesInput, properties: ReadonlyMap<string, DatabaseProperty>) {
  const named = (set: Record<string, PropertyValue>) =>
    Object.fromEntries(
      Object.entries(set).map(([id, value]) => {
        const p = properties.get(id);
        return [id, p ? withSpelledOptionNames(p, value) : value];
      }),
    );
  const updates = input.updates?.map((u) => ({ ...u, set: named(u.set) }));
  const set = named(input.set);
  const changed = JSON.stringify([updates, set]) !== JSON.stringify([input.updates, input.set]);
  return { updates, set, added: new Map<string, SelectOption[]>(), changed };
}

type AddedOption = { propertyId: string; property: string; option: string };

// The values to set with every option called by its name, and the options to add for names of none. A name
// this device made an option for (`newOptions`) is a new one, also where an option was called that once.
function nameOptions(
  ctx: MutationContext,
  input: SetValuesInput,
  properties: ReadonlyMap<string, DatabaseProperty>,
) {
  const added = new Map<string, SelectOption[]>();
  const known = new Map<string, string>();
  let changed = false;
  const nameOf = (p: DatabaseProperty, written: string): string => {
    const key = `${p.id} ${written}`;
    const found = known.get(key);
    if (found !== undefined) return found;
    const more = added.get(p.id) ?? [];
    const options = [...(p.config.options ?? []), ...more];
    const made = input.newOptions?.[p.id]?.find((o) => optionKey(o.name) === optionKey(written));
    let option = made
      ? findOption(
          options.map(({ id, name }) => ({ id, name })),
          written,
        )
      : findOption(options, written, ctx.madeAt);
    if (!option) {
      const created: SelectOption = made ?? {
        id: ctx.ids.uuid(),
        name: written.normalize("NFC"),
        color: COLOR_CYCLE[options.length % COLOR_CYCLE.length]!,
        ...(p.type === "status" ? { group: "todo" as const } : {}),
      };
      added.set(p.id, [...more, created]);
      option = created;
    }
    known.set(key, option.name);
    return option.name;
  };
  const named = (set: Record<string, PropertyValue>, unset: readonly string[]) => {
    const out = { ...set };
    for (const [id, raw] of Object.entries(set)) {
      const p = properties.get(id);
      if (!p || !OPTION_TYPES.includes(p.type) || unset.includes(id)) continue;
      const check = checkValue(p, raw);
      if (!check.ok || check.value === null) continue;
      const names = [...new Set(listOf(check.value).map((name) => nameOf(p, name)))];
      const value = Array.isArray(check.value) ? names : names[0]!;
      if (JSON.stringify(value) === JSON.stringify(raw)) continue;
      out[id] = value;
      changed = true;
    }
    return out;
  };
  const updates = input.updates?.map((u) => ({ ...u, set: named(u.set, u.unset) }));
  const set = input.updates ? input.set : named(input.set, input.unset);
  return { updates, set, added, changed };
}

// doc.create and doc.setProperties on a row: options called by their names, as database.setValues does. A
// name of none stays text: these write a page's own properties, and change no collection. What the file
// bridge reads is left as the file has it.
export async function nameRowOptions(
  ctx: MutationContext,
  parentId: string | null,
  properties: Document["properties"],
): Promise<Document["properties"]> {
  if (!parentId || !ctx.tx.databases || ctx.undoing || ctx.actor.type === "system")
    return properties;
  if (!Object.values(properties).some((v) => typeof v === "string" || Array.isArray(v)))
    return properties;
  const database = await ctx.tx.databases.get(parentId);
  if (!database || database.deletedAt) return properties;
  let out = properties;
  for (const p of await ctx.tx.databases.properties(parentId)) {
    const value = ownValue(properties, p.key);
    if (value === undefined || !OPTION_TYPES.includes(p.type)) continue;
    const next = withOptionNames(p, value, ctx.madeAt);
    if (next !== value) out = { ...out, [p.key]: next };
  }
  return out;
}

type RelationChange = { row: Document; p: DatabaseProperty; before: string[]; after: string[] };

// Two-way relations (AGENTS.md, "Two-way relations"): each change reaches the other end as edge
// adds and removes, and an end the row names that lacks it gets it (a write repairs a pair that
// drifted apart). Reverse properties and the rows at the other end are read once; nothing is
// written here. Returns the rows reached only through a limit-one reassign.
async function syncTwoWay(
  ctx: MutationContext,
  pending: Pending,
  changes: readonly RelationChange[],
  known: ReadonlyMap<string, Document>,
): Promise<Map<string, SchemaRewrite>> {
  const reassigned = new Map<string, SchemaRewrite>();
  const reverses = new Map<string, DatabaseProperty | null>();
  const others = new Set<string>();
  for (const change of changes) {
    const config = change.p.config.relation;
    if (!config?.twoWay || !config.reversePropertyId) continue;
    if (!reverses.has(config.reversePropertyId)) {
      reverses.set(config.reversePropertyId, await dbs(ctx.tx).property(config.reversePropertyId));
    }
    for (const id of [...change.before, ...change.after]) {
      if (!known.has(id) && !pending.has(id)) others.add(id);
    }
  }
  if (reverses.size === 0) return reassigned;
  const targets = await loadDocs(ctx.tx, [...others]);
  for (const change of changes) {
    const config = change.p.config.relation;
    if (!config?.twoWay || !config.reversePropertyId) continue;
    const reverse = reverses.get(config.reversePropertyId);
    if (!reverse || reverse.deletedAt || reverse.type !== "relation") continue;
    // It was aimed at another collection since: its values are not pages of this one.
    if (reverse.config.relation?.databaseId !== change.p.databaseId) continue;
    const removed = change.before.filter((id) => !change.after.includes(id));
    const ends = new Set([...change.after, ...removed]);
    const docOf = (id: string) =>
      pending.get(id)?.doc ?? (ends.has(id) ? (targets.get(id) ?? known.get(id)) : undefined);
    const rowId = change.row.id;
    for (const id of ends) {
      const target = docOf(id);
      if (!target || target.deletedAt || target.parentId !== reverse.databaseId) continue;
      const adding = change.after.includes(id);
      const current = listOf(ownValue(pending.get(id)?.next ?? target.properties, reverse.key));
      if (current.includes(rowId) === adding) continue;
      const next = track(pending, target, reverse);
      let list = adding ? [...current, rowId] : current.filter((x) => x !== rowId);
      if (reverse.config.relation?.limit === "one" && adding) {
        // The target was related to another row: that row loses it, even when the caller cannot
        // see it (a schema rule, not the caller's edit).
        const reassign: SchemaRewrite = {
          databaseId: change.p.databaseId,
          propertyId: change.p.id,
          reason: "relation",
        };
        for (const previous of current) {
          const seen = docOf(previous);
          const other = seen ?? (await rewriting(ctx, reassign, () => ctx.tx.docs.get(previous)));
          if (!other || other.deletedAt || other.parentId !== change.p.databaseId) continue;
          if (!seen) reassigned.set(other.id, reassign);
          const otherNext = track(pending, other, change.p);
          const remaining = listOf(ownValue(otherNext, change.p.key)).filter(
            (x) => x !== target.id,
          );
          if (remaining.length > 0) otherNext[change.p.key] = remaining;
          else delete otherNext[change.p.key];
        }
        list = [rowId];
        // An earlier change of these may have taken it from this row: the last one has it.
        const own = track(pending, change.row, change.p);
        const has = listOf(ownValue(own, change.p.key));
        if (!has.includes(id))
          own[change.p.key] = change.after.filter((x) => x === id || has.includes(x));
      }
      if (list.length > 0) next[reverse.key] = list;
      else delete next[reverse.key];
    }
  }
  return reassigned;
}

// Writes the rows a value change touched; rows reached only through a limit-one reassign are
// written as that rewrite. `automations`: the caller's own rows may set automations off.
async function writeSynced(
  ctx: MutationContext,
  pending: Pending,
  reassigned: ReadonlyMap<string, SchemaRewrite>,
  automations: boolean,
): Promise<string[]> {
  const own: Pending = new Map();
  const viaRewrite = new Map<string, { rewrite: SchemaRewrite; rows: Pending }>();
  for (const [id, entry] of pending) {
    const rewrite = reassigned.get(id);
    if (!rewrite) {
      own.set(id, entry);
      continue;
    }
    const key = JSON.stringify(rewrite);
    const batch = viaRewrite.get(key) ?? { rewrite, rows: new Map() };
    batch.rows.set(id, entry);
    viaRewrite.set(key, batch);
  }
  const updated = await writeRows(ctx, own);
  if (automations) {
    for (const id of updated) {
      const { doc, next } = own.get(id)!;
      ctx.rowChanged?.({
        databaseId: doc.parentId!,
        rowId: id,
        before: doc.properties,
        after: next,
      });
    }
  }
  for (const { rewrite, rows } of viaRewrite.values()) {
    updated.push(...(await rewriting(ctx, rewrite, () => writeRows(ctx, rows))));
  }
  return updated;
}

// doc.create and doc.setProperties on a row: its two-way relation values reach the other end as
// with database.setValues. `before`: the row before the write (null: just created); `after`: as
// written. Other rows get exact setValues inverses, and so do the row's own relation values when
// `before` is given; returns the keys those cover, which the caller's own inverse leaves out.
export async function syncRowRelations(
  ctx: MutationContext,
  before: Document | null,
  after: Document,
): Promise<Set<string>> {
  const covered = new Set<string>();
  if (!after.parentId || !ctx.tx.databases) return covered;
  const was = before?.properties ?? {};
  const keys = [...new Set([...Object.keys(was), ...Object.keys(after.properties)])].filter(
    (k) =>
      JSON.stringify(ownValue(was, k)) !== JSON.stringify(ownValue(after.properties, k)) &&
      (listOf(ownValue(was, k)).some(isUuid) || listOf(ownValue(after.properties, k)).some(isUuid)),
  );
  if (keys.length === 0) return covered;
  const database = await dbs(ctx.tx).get(after.parentId);
  if (!database || database.deletedAt) return covered;
  const relations = (await dbs(ctx.tx).properties(after.parentId)).filter(
    (p) => p.type === "relation" && p.config.relation?.twoWay && keys.includes(p.key),
  );
  if (relations.length === 0) return covered;
  const pending: Pending = new Map();
  const changes: RelationChange[] = [];
  const entry = { doc: before ?? after, next: { ...after.properties }, changes: new Map() };
  pending.set(after.id, entry);
  for (const p of relations) {
    if (before) {
      entry.changes.set(p.id, { propertyId: p.id, key: p.key });
      covered.add(p.key);
    }
    changes.push({
      row: after,
      p,
      before: listOf(ownValue(was, p.key)).filter(isUuid),
      after: listOf(ownValue(after.properties, p.key)).filter(isUuid),
    });
  }
  const reassigned = await syncTwoWay(ctx, pending, changes, new Map([[after.id, after]]));
  recordValuesInverse(ctx, pending, (id) => reassigned.get(id) ?? ctx.rewrite);
  // The row itself is written already, unless the sync changed it too (a relation to its own
  // database whose other end is another property).
  if (JSON.stringify(entry.next) === JSON.stringify(after.properties)) pending.delete(after.id);
  else entry.doc = after;
  await writeSynced(ctx, pending, reassigned, false);
  return covered;
}

// Rewrites a property's values in every row of the database (option rename/delete, key change,
// type conversion) as one change with an exact inverse.
async function rewriteRows(
  ctx: MutationContext,
  p: DatabaseProperty,
  reason: SchemaRewrite["reason"],
  rewrite: (value: unknown, doc: Document) => { value: unknown } | null,
  key = p.key,
): Promise<number> {
  const info: SchemaRewrite = { databaseId: p.databaseId, propertyId: p.id, reason };
  return rewriting(ctx, info, async () => {
    const { doc: dbDoc } = await requireDatabase(ctx.tx, p.databaseId);
    const rows = await ctx.tx.docs.children(dbDoc.workspaceId, p.databaseId);
    const pending: Pending = new Map();
    for (const row of rows) {
      if (!Object.hasOwn(row.properties, p.key) && key === p.key) continue;
      const result = rewrite(ownValue(row.properties, p.key), row);
      if (!result) continue;
      const next = track(pending, row, { id: p.id, key: p.key });
      delete next[p.key];
      if (result.value !== null && result.value !== undefined) next[key] = result.value;
    }
    const written = await writeRows(ctx, pending);
    recordValuesInverse(ctx, pending, () => info);
    return written.length;
  });
}

// database.changePropertyType, run as a schema rewrite (see the handler).
async function changePropertyType(
  ctx: MutationContext,
  p: DatabaseProperty,
  input: ParsedInputOf<Operations["database.changePropertyType"]>,
) {
  if (p.type === "title" || input.type === "title") {
    throw new LydieError("invalid_input", "The title property keeps its type");
  }
  const store = dbs(ctx.tx);
  const { doc } = await (input.exact ? anyDatabase : requireDatabase)(ctx.tx, p.databaseId);
  const rows = await ctx.tx.docs.children(doc.workspaceId, p.databaseId);
  // A new uniqueId numbers the rows afresh (below) instead of converting their values.
  const convert =
    input.convert && isStoredType(p.type) && isStoredType(input.type) && input.type !== "uniqueId";
  // Unique ids convert as shown ("LYD-12"), except to numbers.
  const from: PropertyType = p.type === "uniqueId" && input.type !== "number" ? "text" : p.type;
  const source = (value: unknown): PropertyValue =>
    from !== p.type && typeof value === "number"
      ? formatUniqueId(value, p.config.prefix)
      : ((value ?? null) as PropertyValue);

  // Options for the new type: kept from a select-like type, built from the values otherwise.
  let config: PropertyConfigInput = input.config ?? { ...p.config };
  if (!input.config && OPTION_TYPES.includes(input.type) && !OPTION_TYPES.includes(p.type)) {
    const byKey = new Map<string, string>();
    if (convert) {
      for (const row of rows) {
        const v = convertValue(source(ownValue(row.properties, p.key)), from, input.type);
        for (const n of listOf(v)) if (!byKey.has(optionKey(n))) byKey.set(optionKey(n), n);
      }
    }
    const names = [...byKey.values()];
    config = {
      ...config,
      options: names.map((name, i) => ({
        id: ctx.ids.uuid(),
        name,
        color: COLOR_CYCLE[i % COLOR_CYCLE.length]!,
      })),
    };
  }
  // Undoing (or redoing) a type change puts the other config back as it was, without checking what
  // it points at: a relation whose target is gone (a folder imported with ids that do not match)
  // must still come back, or the change could never be undone.
  const info: SchemaRewrite = { databaseId: p.databaseId, propertyId: p.id, reason: "type" };
  const restoring =
    ctx.rewrite?.reason === "type" && ctx.rewrite.propertyId === p.id && input.config !== undefined;
  const exact = input.exact && input.config !== undefined;
  const normalised =
    exact || restoring
      ? withKeptNames(input.config as PropertyConfig, p.config)
      : await normaliseConfig(ctx, p.databaseId, input.type, config, p);
  const renames = exact || restoring ? new Map() : renamesIn(p.config, normalised);
  if (renames.size > 0) await replaceOptions(ctx, p, renames);
  const taken = takenKeys(await store.properties(p.databaseId), input.type, p.id);
  const given = input.exact ? input.key : undefined;
  if (given !== undefined && taken.has(given) && !FILE_KEYS[input.type])
    throw new LydieError("conflict", `Another property uses the key "${given}"`);
  const key =
    given ?? (isStoredType(input.type) === isStoredType(p.type) ? p.key : uniqueKey(p.key, taken));
  if (p.type !== "uniqueId") checkUniqueIdKey(input.type, key);

  let converted = 0;
  if (convert) {
    const titles = new Map<string, string>();
    const target = input.type === "relation" ? normalised.relation?.databaseId : undefined;
    const byKey = target
      ? rowsByTitle(await ctx.tx.docs.children(doc.workspaceId, target))
      : new Map<string, string>();
    if (p.type === "relation") {
      const ids = rows.flatMap((r) => listOf(ownValue(r.properties, p.key)));
      for (const d of (await namedDocs(ctx.tx, p.workspaceId, ids)).values())
        titles.set(d.id, d.title);
    }
    // Record the exact values first so undo restores them after the type is back.
    converted = await rewriteRows(ctx, p, "type", (value) => {
      const given = target ? (resolveRelationValue(value, byKey) as PropertyValue) : value;
      const converted = convertValue(source(given), from, input.type, {
        titleOf: (id) => titles.get(id) ?? null,
      });
      const next = withOptionNames({ type: input.type, config: normalised }, converted);
      return JSON.stringify(next) === JSON.stringify(value ?? null) ? null : { value: next };
    });
  }
  if (converted === 0 && !saysMore(p, { type: input.type, key, config: normalised })) {
    ctx.pin({ config: normalised });
    return { property: p, converted };
  }
  const relink = await watchRelations(ctx, [p.databaseId]);
  await store.updateProperty(p.id, { type: input.type, key, config: normalised, ...stamp(ctx) });
  await relink();
  ctx.inverse(
    "database.changePropertyType",
    {
      id: p.id,
      type: p.type,
      config: p.config,
      convert: false,
      exact: true,
      ...(key !== p.key ? { key: p.key } : {}),
    },
    { rewrite: info },
  );
  // An undo puts the filters and automations back itself.
  if (!input.exact && !restoring) {
    const filter = (node: FilterNode | null) =>
      retypeInFilter(node, { id: p.id, from: p.type, to: input.type });
    // One whose trigger no longer fits is off, not without its condition: that would run on every change.
    await rewriteAutomations(ctx, await store.get(p.databaseId), (a) => {
      const waits = a.trigger.type === "valueChanged" && a.trigger.propertyId === p.id;
      const trigger =
        waits && !isStoredType(input.type) ? null : rewriteTrigger(a.trigger, p, filter);
      return trigger ? { ...a, trigger } : { ...a, enabled: false };
    });
    await rewriteViewSettings(ctx, p, {
      filter,
      view: (config) => {
        const next = filter(config.filter);
        return next === config.filter ? config : { ...config, filter: next };
      },
    });
  }
  const property = { ...p, type: input.type, key, config: normalised, ...stamp(ctx) };
  // After the type change, so undo restores the previous values while the property can hold them.
  // Not with `convert: false`, which keeps the numbers rows have (undo).
  if (input.convert && input.type === "uniqueId" && p.type !== "uniqueId") {
    converted = await numberRows(ctx, property, false);
  }
  ctx.pin({ config: normalised });
  changed(ctx, p.workspaceId, p.databaseId, "properties");
  return { property, converted };
}

const isSame = (a: unknown, b: unknown) => JSON.stringify(plain(a)) === JSON.stringify(plain(b));

// Whether a definition changes this part. One that does not leaves no trace on it: who wrote it last counts
// when someone undoes what they made.
const saysMore = (part: DatabaseProperty | DatabaseView, fields: object) =>
  part.deletedAt !== null ||
  Object.entries(fields).some(([key, value]) => !isSame(part[key as "name"], value));

// Parts that stay in their order keep their places.
function sortKeysFor(
  wanted: readonly { id: string }[],
  before: readonly { id: string; sortKey: string }[],
): string[] {
  const known = new Map(before.map(({ id, sortKey }) => [id, sortKey]));
  const keys = wanted.flatMap(({ id }) => known.get(id) ?? []);
  const isInOrder =
    keys.length === wanted.length && keys.every((key, i) => !i || keys[i - 1]! < key);
  return isInOrder ? keys : generateNKeysBetween(null, null, wanted.length);
}

const settingsOf = (config: DatabaseConfig) => ({
  filter: config.filter,
  templateIds: config.templateIds,
  defaultTemplateId: config.defaultTemplateId ?? null,
  source: config.source ?? null,
  pageLayouts: config.pageLayouts ?? null,
  automations: config.automations ?? null,
  clips: config.clips ?? null,
});

// The fields of `before` that `after` has otherwise.
const differing = <T extends object>(before: T, after: T): Partial<T> =>
  Object.fromEntries(
    Object.entries(before).filter(
      ([key, value]) => JSON.stringify(value) !== JSON.stringify(after[key as keyof T]),
    ),
  ) as Partial<T>;

export const databaseHandlers: Handlers<Operations> = {
  async "database.create"(ctx, input) {
    if (input.titlePropertyId) await requireFreeProperty(ctx, input.titlePropertyId);
    if (input.viewId) await requireFreeView(ctx, input.viewId);
    let doc: Document;
    if (input.documentId) {
      doc = await requireLive(ctx.tx, input.documentId);
      if (doc.workspaceId !== input.workspaceId)
        throw new LydieError("invalid_input", "The document is in another workspace");
      const existing = await dbs(ctx.tx).get(doc.id);
      if (existing && !existing.deletedAt)
        throw new LydieError("conflict", `${doc.id} is already a database`);
      if (existing) {
        const relink = await watchRelations(ctx, [doc.id]);
        await dbs(ctx.tx).update(doc.id, { deletedAt: null, ...stamp(ctx) });
        await relink();
        ctx.inverse("database.delete", { id: doc.id });
        changed(ctx, doc.workspaceId, doc.id, "database");
        return definitionOf(ctx.tx, doc.id);
      }
      ctx.inverse("database.delete", { id: doc.id });
    } else {
      const id = input.id ?? ctx.ids.uuid();
      if (await ctx.tx.docs.get(id))
        throw new LydieError("conflict", `Document ${id} already exists`);
      if (input.parentId) {
        const parent = await requireLive(ctx.tx, input.parentId);
        if (parent.workspaceId !== input.workspaceId)
          throw new LydieError("invalid_input", "The parent is in another workspace");
      }
      const { sortKey } = await placePage(ctx, input.workspaceId, input.parentId, input);
      doc = {
        id,
        workspaceId: input.workspaceId,
        parentId: input.parentId,
        title: input.title,
        sortKey,
        properties: {},
        createdAt: ctx.now,
        updatedAt: ctx.now,
        deletedAt: null,
        createdBy: ctx.actorRef,
        updatedBy: ctx.actorRef,
      };
      await ctx.tx.docs.insert(doc);
      ctx.pin({ id, sortKey });
      ctx.inverse("doc.delete", { id });
      ctx.emit("doc.created", doc.workspaceId, { document: doc });
      await ctx.tx.links.resolveDangling(doc.workspaceId, linkKey(doc.title), doc.id);
    }
    const base = {
      workspaceId: doc.workspaceId,
      createdAt: ctx.now,
      deletedAt: null,
      createdBy: ctx.actorRef,
      ...stamp(ctx),
    };
    await dbs(ctx.tx).insert({
      id: doc.id,
      config: {
        filter: null,
        source: null,
        templateIds: [],
        extra: {},
      },
      ...base,
    });
    const titlePropertyId = input.titlePropertyId ?? ctx.ids.uuid();
    const title: DatabaseProperty = {
      id: titlePropertyId,
      databaseId: doc.id,
      name: "Name",
      type: "title",
      key: "name",
      config: {},
      sortKey: generateKeyBetween(null, null),
      ...base,
    };
    await dbs(ctx.tx).insertProperty(title);
    const viewId = input.viewId ?? ctx.ids.uuid();
    await dbs(ctx.tx).insertView({
      id: viewId,
      databaseId: doc.id,
      name: VIEW_NAMES[input.viewType],
      type: input.viewType,
      config: ViewConfig.parse({}),
      sortKey: generateKeyBetween(null, null),
      ...base,
    });
    ctx.pin({ titlePropertyId, viewId });
    changed(ctx, doc.workspaceId, doc.id, "database");
    return definitionOf(ctx.tx, doc.id);
  },

  async "database.update"(ctx, input) {
    const { database } = await (input.exact ? anyDatabase : requireDatabase)(ctx.tx, input.id);
    const properties = await dbs(ctx.tx).properties(database.id);
    const { exact } = input;
    const filter =
      exact && !ctx.undoing ? input.filter : resolveFilterRefs(input.filter, properties, ctx);
    if (filter !== input.filter) ctx.pin({ filter });
    const pageLayouts = exact
      ? input.pageLayouts
      : input.pageLayouts && resolvePageLayouts(input.pageLayouts, properties);
    if (pageLayouts) ctx.pin({ pageLayouts });
    const automations = exact
      ? input.automations
      : input.automations &&
        (await resolveAutomations(input.automations, properties, (id) =>
          collectionProperties(ctx, id, database.id),
        ));
    if (automations) ctx.pin({ automations });
    // A field can only go to a property this collection has, of a kind that holds a value.
    for (const id of (input.clips ?? []).flatMap((rule) => Object.values(rule.fields ?? {}))) {
      if (id === null || exact) continue;
      const property = properties.find((p) => p.id === id);
      if (!property || !isStoredType(property.type)) {
        throw new LydieError("invalid_input", `Property ${id} cannot take a clip's field`);
      }
    }
    const templateIds = input.templateIds ?? templatesOf(database.config);
    if (input.defaultTemplateId && !templateIds.includes(input.defaultTemplateId)) {
      throw new LydieError("invalid_input", "The default template must be one of the templates");
    }
    const requested =
      input.defaultTemplateId === undefined
        ? database.config.defaultTemplateId
        : (input.defaultTemplateId ?? undefined);
    // A page that stops being a template stops being the default.
    const defaultTemplateId = requested && templateIds.includes(requested) ? requested : undefined;
    const config: DatabaseConfig = {
      ...database.config,
      ...(filter !== undefined ? { filter } : {}),
      ...(input.templateIds !== undefined ? { templateIds: input.templateIds } : {}),
      ...(defaultTemplateId ? { defaultTemplateId } : {}),
      ...(input.source !== undefined ? { source: input.source } : {}),
      ...(pageLayouts ? { pageLayouts } : {}),
      ...(automations ? { automations } : {}),
      ...(input.clips ? { clips: input.clips } : {}),
    };
    if (input.clips === null || input.clips?.length === 0) delete config.clips;
    if (input.pageLayouts === null) delete config.pageLayouts;
    // None is stored as none (configs without automations stay as they were).
    if (input.automations === null || automations?.length === 0) delete config.automations;
    if (!defaultTemplateId) delete config.defaultTemplateId;
    if (JSON.stringify(config) === JSON.stringify(database.config)) return database;
    await dbs(ctx.tx).update(database.id, { config, ...stamp(ctx) });
    // Only what changed, so that undo leaves the settings someone else changes meanwhile.
    ctx.inverse("database.update", {
      id: database.id,
      ...differing(settingsOf(database.config), settingsOf(config)),
      exact: true,
    });
    changed(ctx, database.workspaceId, database.id, "database");
    return { ...database, config, ...stamp(ctx) };
  },

  async "database.delete"(ctx, input) {
    const database = await dbs(ctx.tx).get(input.id);
    if (!database) throw new LydieError("not_found", `Database ${input.id} not found`);
    if (database.deletedAt) return database;
    const owner = database.config.owner;
    if (owner && guarded(ctx)) {
      throw new LydieError(
        "forbidden",
        `This database belongs to the ${owner.plugin} plugin and cannot be turned back into a page`,
        { hint: "Remove the owner first (database.setOwner with owner: null)." },
      );
    }
    const patch = { deletedAt: ctx.now, ...stamp(ctx) };
    const relink = await watchRelations(ctx, [database.id]);
    await dbs(ctx.tx).update(database.id, patch);
    await relink();
    ctx.inverse("database.restore", { id: database.id });
    changed(ctx, database.workspaceId, database.id, "database");
    return { ...database, ...patch };
  },

  async "database.restore"(ctx, input) {
    const database = await dbs(ctx.tx).get(input.id);
    if (!database) throw new LydieError("not_found", `Database ${input.id} not found`);
    if (!database.deletedAt) return database;
    const patch = { deletedAt: null, ...stamp(ctx) };
    const relink = await watchRelations(ctx, [database.id]);
    await dbs(ctx.tx).update(database.id, patch);
    await relink();
    ctx.inverse("database.delete", { id: database.id });
    changed(ctx, database.workspaceId, database.id, "database");
    return { ...database, ...patch };
  },

  async "database.setOwner"(ctx, input) {
    const { database } = await requireDatabase(ctx.tx, input.id);
    if (input.owner) {
      const live = await dbs(ctx.tx).properties(database.id);
      for (const [role, id] of Object.entries(input.owner.roles)) {
        if (!live.some((p) => p.id === id)) {
          throw new LydieError(
            "invalid_input",
            `The ${role} role names a property this database does not have`,
          );
        }
      }
    }
    const config: DatabaseConfig = { ...database.config };
    if (input.owner) config.owner = input.owner;
    else delete config.owner;
    if (JSON.stringify(config) === JSON.stringify(database.config)) return database;
    await dbs(ctx.tx).update(database.id, { config, ...stamp(ctx) });
    ctx.inverse("database.setOwner", { id: database.id, owner: database.config.owner ?? null });
    changed(ctx, database.workspaceId, database.id, "database");
    return { ...database, config, ...stamp(ctx) };
  },

  // Composite: its steps are logged and replayed on their own, with the ids derived here.
  async "database.ensureOwned"(ctx, input) {
    const store = dbs(ctx.tx);
    const { workspaceId: ws, owner: key, plan } = input;
    const person = personBehind(ctx.actor);
    if (!person) throw new LydieError("forbidden", "A plugin's database belongs to a person");
    const idOf = (part: string) => ownedId(ws, person, key, part);
    const derived = idOf("database");
    const all = (await store.list(ws)).filter((d) => !d.deletedAt);
    const candidates = all.filter((d) => d.id === derived || sameOwner(d.config.owner, key));
    const spaces = await ctx.tx.docs.spaces?.(candidates.map((d) => d.id));
    const spaceOf = ({ id }: Database) => spaces?.get(id) ?? {};
    const marked = ownedBy(person, key, candidates, spaceOf);
    // An app from before owners rewrites the settings without the marker: the derived id still
    // says whose it is.
    const unmarked = candidates.find((d) => d.id === derived && !d.config.owner);
    if (unmarked && isPersonsOwn(person, unmarked, spaceOf(unmarked))) marked.push(unmarked);
    let found: Database | undefined;
    let trashed: Database | undefined;
    for (const database of marked) {
      const doc = await ctx.tx.docs.get(database.id);
      if (!doc || doc.workspaceId !== ws) continue;
      if (!doc.deletedAt) {
        found = database;
        break;
      }
      trashed ??= database;
    }
    if (!found && trashed) {
      const [properties, views] = await Promise.all([
        store.properties(trashed.id),
        store.views(trashed.id),
      ]);
      return { state: "trashed" as const, definition: { database: trashed, properties, views } };
    }

    const id = found?.id ?? ((await ctx.tx.docs.get(derived)) ? ctx.ids.uuid() : derived);
    if (!found) {
      const fresh = id === derived;
      await ctx.exec("database.create", {
        workspaceId: ws,
        id,
        title: plan.title,
        teamspaceId: null,
        viewType: plan.viewType,
        ...(fresh ? { titlePropertyId: idOf("title"), viewId: idOf("view") } : {}),
      });
    }

    const roles: DatabaseOwner["roles"] = { ...found?.config.owner?.roles };
    const live = await store.properties(id);
    for (const planned of plan.properties) {
      const bound = roles[planned.role];
      if (bound && live.some((p) => p.id === bound)) continue;
      const wanted = idOf(`role:${planned.role}`);
      const earlier = await store.property(wanted);
      if (earlier?.databaseId === id && earlier.type === planned.type) {
        const keyFree = !live.some((p) => p.id !== earlier.id && p.key === earlier.key);
        if (!earlier.deletedAt || keyFree) {
          if (earlier.deletedAt) await ctx.exec("database.restoreProperty", { id: wanted });
          roles[planned.role] = wanted;
          continue;
        }
      }
      const propertyId = earlier ? ctx.ids.uuid() : wanted;
      const keyTaken = planned.key !== undefined && live.some((p) => p.key === planned.key);
      const added = (await ctx.exec("database.addProperty", {
        databaseId: id,
        id: propertyId,
        name: planned.name,
        type: planned.type,
        ...(planned.key !== undefined && !keyTaken ? { key: planned.key } : {}),
        ...(planned.config ? { config: planned.config } : {}),
      })) as DatabaseProperty;
      live.push(added);
      roles[planned.role] = propertyId;
    }

    const owner: DatabaseOwner = {
      ...key,
      roles,
      hidden: found?.config.owner?.hidden ?? true,
    };
    if (JSON.stringify(owner) !== JSON.stringify(found?.config.owner)) {
      await ctx.exec("database.setOwner", { id, owner });
    }
    return {
      state: found ? ("found" as const) : ("created" as const),
      definition: await definitionOf(ctx.tx, id),
    };
  },

  async "database.setDefinition"(ctx, input) {
    const before = await definitionOf(ctx.tx, input.id);
    const { database } = before;
    const ws = database.workspaceId;
    const store = dbs(ctx.tx);
    const all = await store.properties(database.id, { includeDeleted: true });
    const titles = input.definition.properties.filter((p) => p.type === "title");
    if (titles.length !== 1)
      throw new LydieError("invalid_input", "A definition needs exactly one title property");
    const keys = (ps: readonly PropertyInput[]) => {
      const seen = new Set<string>();
      for (const p of ps) {
        const ns = isStoredType(p.type)
          ? `note.${p.key}`
          : FILE_KEYS[p.type]
            ? `file.${p.type}`
            : `formula.${p.key}`;
        if (seen.has(ns)) throw new LydieError("invalid_input", `Two properties use ${ns}`);
        seen.add(ns);
      }
    };
    const { restore } = input;
    if (!restore) keys(input.definition.properties);
    const views = await store.views(database.id, { includeDeleted: true });
    for (const { id } of input.definition.properties)
      if (!all.some((x) => x.id === id) && (await store.property(id)))
        throw new LydieError("invalid_input", `${id} belongs to another database`);
    for (const { id } of input.definition.views)
      if (!views.some((x) => x.id === id) && (await store.view(id)))
        throw new LydieError("invalid_input", `${id} belongs to another database`);
    for (const p of before.properties) {
      const next = input.definition.properties.find((x) => x.id === p.id);
      if (!next) refuseBound(ctx, database, p, "be deleted");
      else if (next.type !== p.type) refuseBound(ctx, database, p, "change type");
    }

    // Properties: update, restore or create in the given order; delete the rest.
    const relink = await watchRelations(ctx, [database.id]);
    const propKeys = sortKeysFor(input.definition.properties, before.properties);
    const wanted = new Set(input.definition.properties.map((p) => p.id));
    const normalised: PropertyInput[] = [];
    for (const [i, p] of input.definition.properties.entries()) {
      const existing = all.find((x) => x.id === p.id);
      const config = restore
        ? withKeptNames(p.config, existing?.config)
        : await normaliseConfigLoose(ctx, database.id, p, existing);
      normalised.push({ ...p, config });
      const fields = {
        name: p.name,
        type: p.type,
        key: restore ? p.key : (FILE_KEYS[p.type] ?? p.key),
        config,
        sortKey: restore?.sortKeys[p.id] ?? propKeys[i]!,
      };
      if (existing) {
        if (saysMore(existing, fields))
          await store.updateProperty(p.id, { ...fields, deletedAt: null, ...stamp(ctx) });
      } else {
        await store.insertProperty({
          id: p.id,
          workspaceId: ws,
          databaseId: database.id,
          ...fields,
          createdAt: ctx.now,
          deletedAt: null,
          createdBy: ctx.actorRef,
          ...stamp(ctx),
        });
      }
    }
    for (const p of before.properties) {
      if (!wanted.has(p.id))
        await store.updateProperty(p.id, { deletedAt: ctx.now, ...stamp(ctx) });
    }

    const viewKeys = sortKeysFor(input.definition.views, before.views);
    const wantedViews = new Set(input.definition.views.map((v) => v.id));
    for (const [i, v] of input.definition.views.entries()) {
      const existing = views.find((x) => x.id === v.id);
      const sortKey = restore?.sortKeys[v.id] ?? viewKeys[i]!;
      const fields = { name: v.name, type: v.type, config: v.config, sortKey };
      if (existing) {
        if (saysMore(existing, fields))
          await store.updateView(v.id, { ...fields, deletedAt: null, ...stamp(ctx) });
      } else {
        await store.insertView({
          id: v.id,
          workspaceId: ws,
          databaseId: database.id,
          ...fields,
          createdAt: ctx.now,
          deletedAt: null,
          createdBy: ctx.actorRef,
          ...stamp(ctx),
        });
      }
    }
    for (const v of before.views) {
      if (!wantedViews.has(v.id))
        await store.updateView(v.id, { deletedAt: ctx.now, ...stamp(ctx) });
    }
    const back = { deletedAt: ctx.now, ...stamp(ctx) };
    for (const { id, ...fields } of restore?.trashed.properties ?? []) {
      const sortKey = restore?.sortKeys[id] ?? all.find((x) => x.id === id)?.sortKey;
      if (sortKey) await store.updateProperty(id, { ...fields, sortKey, ...back });
    }
    for (const { id, ...fields } of restore?.trashed.views ?? []) {
      const sortKey = restore?.sortKeys[id] ?? views.find((x) => x.id === id)?.sortKey;
      if (sortKey) await store.updateView(id, { ...fields, sortKey, ...back });
    }
    if (!isSame(database.config, input.definition.config))
      await store.update(database.id, { config: input.definition.config, ...stamp(ctx) });
    const live = restore ? [] : await store.properties(database.id);
    for (const p of live) {
      if (p.type !== "relation") continue;
      const was = before.properties.find((x) => x.id === p.id);
      if (!was || was.type !== "relation" || pairs(was.config, p.config))
        await adoptRelation(ctx, p);
    }
    await relink();
    // Option ids minted while normalising must replay identically.
    ctx.pin({ definition: { ...input.definition, properties: normalised } });

    // What the definition takes out of the trash goes back there as it was.
    const trashed = {
      properties: all.filter((p) => p.deletedAt && wanted.has(p.id)),
      views: views.filter((v) => v.deletedAt && wantedViews.has(v.id)),
    };
    const kept = [...before.properties, ...before.views, ...trashed.properties, ...trashed.views];
    ctx.inverse("database.setDefinition", {
      id: database.id,
      definition: { config: database.config, ...partsOf(before) },
      restore: {
        sortKeys: Object.fromEntries(kept.map(({ id, sortKey }) => [id, sortKey])),
        trashed: partsOf(trashed),
      },
    });
    if (!restore) {
      for (const p of await store.properties(database.id)) {
        const was = all.find((x) => x.id === p.id);
        if (!was || !OPTION_TYPES.includes(p.type)) continue;
        // The rows may be from a copy of the folder that has the new names already: a name an option has
        // now means that one.
        const names = new Set(p.config.options?.map((o) => o.name));
        const renames = new Map(
          [...renamesIn(was.config, p.config)].filter(([name]) => !names.has(name)),
        );
        if (renames.size > 0) await replaceOptions(ctx, p, renames);
      }
    }
    changed(ctx, ws, database.id, "database");
    return definitionOf(ctx.tx, database.id);
  },

  async "database.get"(ctx, input) {
    return definitionOf(ctx.tx, input.id);
  },

  async "database.list"(ctx, input) {
    const out = [];
    for (const database of await dbs(ctx.tx).list(input.workspaceId)) {
      if (database.deletedAt) continue;
      const doc = await ctx.tx.docs.get(database.id);
      if (!doc || doc.deletedAt) continue;
      out.push({ ...database, title: doc.title, parentId: doc.parentId });
    }
    return { databases: out };
  },

  async "database.query"(ctx, input) {
    const def = await definitionOf(ctx.tx, input.databaseId);
    // A saved view narrows the answer only for who names it.
    const saved = input.viewId ? resolveView(def.views, input.viewId) : undefined;
    const patch = resolveViewConfig(input.view?.config, def.properties);
    const config = ViewConfig.parse({ ...saved?.config, ...patch });
    const window = resolveWindow(input.window, def.properties);
    const timeZone = input.timeZone ?? ctx.timeZone;
    const day = input.today ?? today(ctx.now ? new Date(ctx.now) : new Date(), timeZone);
    const result = await queryView(ctx, def, config, window, day, timeZone);
    return { ...result, hasMore: hasMore(result, window) };
  },

  async "database.addProperty"(ctx, input) {
    const { database, doc } = await requireDatabase(ctx.tx, input.databaseId);
    const store = dbs(ctx.tx);
    const all = await store.properties(database.id);
    if (input.type === "title")
      throw new LydieError("invalid_input", "A database has exactly one title property");
    const id = input.id ?? ctx.ids.uuid();
    await requireFreeProperty(ctx, id);
    const taken = takenKeys(all, input.type);
    if (input.key) checkUniqueIdKey(input.type, input.key);
    else if (input.type === "uniqueId") taken.add("id");
    let key = FILE_KEYS[input.type] ?? input.key ?? uniqueKey(input.name, taken);
    if (input.key && taken.has(input.key))
      throw new LydieError("conflict", `Another property uses the key "${input.key}"`);
    if (FILE_KEYS[input.type]) key = FILE_KEYS[input.type]!;
    let config = await normaliseConfig(ctx, database.id, input.type, input.config, { id });
    const { sortKey } = await placeWithRoom(ctx, "properties", all, input);
    const base = {
      workspaceId: doc.workspaceId,
      createdAt: ctx.now,
      deletedAt: null,
      createdBy: ctx.actorRef,
      ...stamp(ctx),
    };

    let reverse: DatabaseProperty | null = null;
    const relation = config.relation;
    if (input.type === "relation" && relation?.twoWay) {
      const reverseId = relation.reversePropertyId ?? ctx.ids.uuid();
      await requireFreeProperty(ctx, reverseId);
      config = { ...config, relation: { ...relation, reversePropertyId: reverseId } };
      const target = await requireDatabase(ctx.tx, relation.databaseId, database.workspaceId);
      // A self-relation's other side lives in this database, after the new property.
      const targetProps =
        target.database.id === database.id
          ? [...all, { id, key, type: "relation" as const, sortKey }].sort((a, b) =>
              a.sortKey < b.sortKey ? -1 : 1,
            )
          : await store.properties(relation.databaseId);
      const name = input.reverseName ?? doc.title;
      reverse = {
        id: reverseId,
        databaseId: relation.databaseId,
        name,
        type: "relation",
        key: uniqueKey(name, takenKeys(targetProps as DatabaseProperty[], "relation")),
        config: {
          relation: { databaseId: database.id, twoWay: true, reversePropertyId: id, limit: "many" },
        },
        sortKey: placeAmong(targetProps, {}),
        ...base,
        workspaceId: target.doc.workspaceId,
      };
    }
    const property: DatabaseProperty = {
      id,
      databaseId: database.id,
      name: input.name,
      type: input.type,
      key,
      config,
      sortKey,
      ...base,
    };
    const relink = await watchRelations(ctx, [database.id, relation?.databaseId]);
    await store.insertProperty(property);
    ctx.inverse("database.deleteProperty", { id });
    if (reverse) {
      await store.insertProperty(reverse);
      ctx.inverse("database.deleteProperty", { id: reverse.id });
      changed(ctx, reverse.workspaceId, reverse.databaseId, "properties");
    }
    // Existing rows get numbers; undo (recorded later, so run first) takes them away again.
    if (input.type === "uniqueId") await numberRows(ctx, property, true);
    // Values already under the key (frontmatter written elsewhere) become the relation's.
    if (input.type === "relation") await adoptRelation(ctx, property);
    await relink();
    ctx.pin({ id, key, config, sortKey });
    changed(ctx, doc.workspaceId, database.id, "properties");
    return property;
  },

  async "database.renameProperty"(ctx, input) {
    const p = await requireProperty(ctx.tx, input.id);
    if (p.name === input.name) return p;
    await dbs(ctx.tx).updateProperty(p.id, { name: input.name, ...stamp(ctx) });
    ctx.inverse("database.renameProperty", { id: p.id, name: p.name });
    changed(ctx, p.workspaceId, p.databaseId, "properties");
    return { ...p, name: input.name, ...stamp(ctx) };
  },

  async "database.updateProperty"(ctx, input) {
    const p = await requireProperty(ctx.tx, input.id);
    await (input.exact ? anyDatabase : requireDatabase)(ctx.tx, p.databaseId);
    const store = dbs(ctx.tx);
    // A config without the button (change_database_schema cannot set one) keeps its actions.
    const given =
      input.config && p.type === "button" && !input.config.button && p.config.button
        ? { ...input.config, button: p.config.button }
        : input.config;
    let config = !given
      ? p.config
      : input.exact
        ? withKeptNames(given as PropertyConfig, p.config)
        : await normaliseConfig(ctx, p.databaseId, p.type, given, p);
    // With the ids it gave new options, and what a button names.
    if (given && !input.exact) ctx.pin({ config });
    const renames = input.exact ? new Map() : renamesIn(p.config, config);
    if (renames.size > 0) await replaceOptions(ctx, p, renames);
    const was = p.config.relation;
    const aimed = config.relation;
    // Aimed at another collection, a two-way relation gets its other side there. The one it had
    // is of the collection it leaves.
    const leaving =
      !input.exact && was?.twoWay && aimed && aimed.databaseId !== was.databaseId
        ? was.reversePropertyId
        : null;
    if (aimed && leaving && aimed.reversePropertyId === leaving)
      config = { ...config, relation: { ...aimed, reversePropertyId: null } };
    const left = leaving ? await store.property(leaving) : null;
    if (left && !left.deletedAt && left.config.relation?.reversePropertyId === p.id) {
      const alone = { ...left.config.relation, twoWay: false, reversePropertyId: null };
      await store.updateProperty(left.id, {
        config: { ...left.config, relation: alone },
        ...stamp(ctx),
      });
      ctx.inverse("database.updateProperty", { id: left.id, config: left.config, exact: true });
      changed(ctx, left.workspaceId, left.databaseId, "properties");
    }
    // Turning a relation two-way creates the other side.
    const relation = config.relation;
    const relink = await watchRelations(ctx, [relation && p.databaseId, relation?.databaseId]);
    if (
      !input.exact &&
      relation?.twoWay &&
      (!was?.twoWay || was.databaseId !== relation.databaseId)
    ) {
      const existing = relation.reversePropertyId
        ? await store.property(relation.reversePropertyId)
        : null;
      if (!existing) {
        const reverseId = relation.reversePropertyId ?? ctx.ids.uuid();
        const target = await requireDatabase(ctx.tx, relation.databaseId, p.workspaceId);
        const { doc } = await requireDatabase(ctx.tx, p.databaseId);
        const targetProps = await store.properties(relation.databaseId);
        await store.insertProperty({
          id: reverseId,
          workspaceId: target.doc.workspaceId,
          databaseId: relation.databaseId,
          name: doc.title,
          type: "relation",
          key: uniqueKey(doc.title, takenKeys(targetProps, "relation")),
          config: {
            relation: {
              databaseId: p.databaseId,
              twoWay: true,
              reversePropertyId: p.id,
              limit: "many",
            },
          },
          sortKey: placeAmong(targetProps, {}),
          createdAt: ctx.now,
          deletedAt: null,
          createdBy: ctx.actorRef,
          ...stamp(ctx),
        });
        ctx.inverse("database.deleteProperty", { id: reverseId });
        config = { ...config, relation: { ...relation, reversePropertyId: reverseId } };
        ctx.pin({ config });
      } else {
        // A relation of the other database that points back here becomes the other side.
        const back = existing.config.relation;
        if (
          existing.deletedAt ||
          existing.type !== "relation" ||
          existing.databaseId !== relation.databaseId ||
          back?.databaseId !== p.databaseId
        ) {
          throw new LydieError(
            "invalid_input",
            "config.relation.reversePropertyId must be a relation of the related database to this one",
          );
        }
        if (!back.twoWay || back.reversePropertyId !== p.id) {
          await store.updateProperty(existing.id, {
            config: {
              ...existing.config,
              relation: { ...back, twoWay: true, reversePropertyId: p.id },
            },
            ...stamp(ctx),
          });
          ctx.inverse("database.updateProperty", {
            id: existing.id,
            config: existing.config,
            exact: true,
          });
          changed(ctx, existing.workspaceId, existing.databaseId, "properties");
        }
      }
    }
    let key = p.key;
    if (input.key !== undefined && input.key !== p.key && isStoredType(p.type)) {
      checkUniqueIdKey(p.type, input.key);
      const others = await store.properties(p.databaseId);
      if (takenKeys(others, p.type, p.id).has(input.key)) {
        throw new LydieError("conflict", `Another property uses the key "${input.key}"`);
      }
      const newKey = input.key;
      key = newKey;
      // The values move with the key, in every row: one exact inverse (updateProperty back to the
      // old key, itself a rewrite) restores them.
      const info: SchemaRewrite = { databaseId: p.databaseId, propertyId: p.id, reason: "key" };
      await rewriting(ctx, info, async () => {
        const { doc } = await anyDatabase(ctx.tx, p.databaseId);
        const rows = await ctx.tx.docs.children(doc.workspaceId, p.databaseId);
        if (rows.some((r) => Object.hasOwn(r.properties, newKey))) {
          throw new LydieError("conflict", `Rows already have values under "${newKey}"`);
        }
        const moved = rows.filter((r) => Object.hasOwn(r.properties, p.key));
        const updates = moved.map((r) => {
          const next = { ...r.properties, [newKey]: ownValue(r.properties, p.key)! };
          delete next[p.key];
          return { id: r.id, patch: { properties: next, ...stamp(ctx) } };
        });
        await ctx.tx.docs.updateMany(updates);
        const ids = updates.map((u) => u.id);
        await renameLinkProperty(ctx, ids, p.key, newKey);
        for (const u of updates)
          ctx.emit(
            "doc.propertiesChanged",
            doc.workspaceId,
            { id: u.id, properties: u.patch.properties },
            rowHint(ctx, [p.key, newKey]),
          );
      });
    } else if (input.key !== undefined && input.key !== p.key && !FILE_KEYS[p.type]) {
      const others = await store.properties(p.databaseId);
      if (takenKeys(others, p.type, p.id).has(input.key)) {
        throw new LydieError("conflict", `Another formula is called "${input.key}"`);
      }
      key = input.key;
    }
    if (key === p.key && JSON.stringify(config) === JSON.stringify(p.config)) return p;
    await store.updateProperty(p.id, { key, config, ...stamp(ctx) });
    ctx.inverse("database.updateProperty", {
      id: p.id,
      ...(key !== p.key ? { key: p.key } : {}),
      config: p.config,
      exact: true,
    });
    const updated = { ...p, key, config, ...stamp(ctx) };
    if (!input.exact && pairs(p.config, config)) await adoptRelation(ctx, updated);
    await relink();
    changed(ctx, p.workspaceId, p.databaseId, "properties");
    return updated;
  },

  async "database.changePropertyType"(ctx, input) {
    const p = await requireProperty(ctx.tx, input.id);
    if (p.type === input.type && !input.config) return { property: p, converted: 0 };
    if (p.type !== input.type)
      refuseBound(ctx, await dbs(ctx.tx).get(p.databaseId), p, "change type");
    // Reads every row (options built from their values) and converts them: one rewrite.
    const info: SchemaRewrite = { databaseId: p.databaseId, propertyId: p.id, reason: "type" };
    return rewriting(ctx, info, () => changePropertyType(ctx, p, input));
  },

  async "database.moveProperty"(ctx, input) {
    const p = await requireProperty(ctx.tx, input.id);
    const all = await dbs(ctx.tx).properties(p.databaseId);
    const { sortKey, back } = await placeWithRoom(ctx, "properties", all, input, p);
    if (sortKey === p.sortKey) return p;
    await dbs(ctx.tx).updateProperty(p.id, { sortKey, ...stamp(ctx) });
    ctx.pin({ sortKey });
    ctx.inverse("database.moveProperty", { id: p.id, sortKey: back });
    changed(ctx, p.workspaceId, p.databaseId, "properties");
    return { ...p, sortKey, ...stamp(ctx) };
  },

  async "database.deleteProperty"(ctx, input) {
    const p = await requireProperty(ctx.tx, input.id, { live: false });
    if (p.deletedAt) return p;
    if (p.type === "title")
      throw new LydieError("invalid_input", "The title property cannot be deleted");
    refuseBound(ctx, await dbs(ctx.tx).get(p.databaseId), p, "be deleted");
    const relink = await watchRelations(ctx, [p.type === "relation" ? p.databaseId : undefined]);
    await dbs(ctx.tx).updateProperty(p.id, { deletedAt: ctx.now, ...stamp(ctx) });
    await relink();
    ctx.inverse("database.restoreProperty", { id: p.id });
    changed(ctx, p.workspaceId, p.databaseId, "properties");
    return { ...p, deletedAt: ctx.now, ...stamp(ctx) };
  },

  async "database.restoreProperty"(ctx, input) {
    const p = await requireProperty(ctx.tx, input.id, { live: false });
    if (!p.deletedAt) return p;
    const live = await dbs(ctx.tx).properties(p.databaseId);
    if (takenKeys(live, p.type).has(p.key) && !FILE_KEYS[p.type]) {
      throw new LydieError("conflict", `Another property now uses the key "${p.key}"`);
    }
    const relink = await watchRelations(ctx, [p.type === "relation" ? p.databaseId : undefined]);
    await dbs(ctx.tx).updateProperty(p.id, { deletedAt: null, ...stamp(ctx) });
    ctx.inverse("database.deleteProperty", { id: p.id });
    const restored = { ...p, deletedAt: null, ...stamp(ctx) };
    // Both sides of a two-way relation are live again: they agree from here.
    if (p.type === "relation" && p.config.relation?.twoWay) await adoptRelation(ctx, restored);
    await relink();
    changed(ctx, p.workspaceId, p.databaseId, "properties");
    return restored;
  },

  async "database.addOption"(ctx, input) {
    const p = await optionProperty(ctx, input.propertyId);
    const options = p.config.options ?? [];
    if (options.some((o) => o.name === input.option.name))
      throw new LydieError("conflict", `Option "${input.option.name}" exists`);
    const option: SelectOption = {
      id: input.option.id ?? ctx.ids.uuid(),
      name: input.option.name,
      color: input.option.color,
      ...(p.type === "status" ? { group: input.option.group ?? "todo" } : {}),
    };
    const next = [...options];
    next.splice(input.index ?? optionIndex(p.type, next, option), 0, option);
    await setOptions(ctx, p, next);
    ctx.pin({ option });
    return { ...p, config: { ...p.config, options: next } };
  },

  async "database.updateOption"(ctx, input) {
    const p = await optionProperty(ctx, input.propertyId);
    const options = p.config.options ?? [];
    const option = options.find((o) => o.id === input.optionId);
    if (!option) throw new LydieError("not_found", `Option ${input.optionId} not found`);
    const name = input.name ?? option.name;
    if (name !== option.name && options.some((o) => o.name === name))
      throw new LydieError("conflict", `Option "${name}" exists`);
    const updated = withFormerNames(
      {
        ...option,
        name,
        color: input.color ?? option.color,
        ...(p.type === "status" && input.group ? { group: input.group } : {}),
      },
      option,
      ctx.madeAt,
    );
    // Nothing to do, and nothing to undo.
    if (JSON.stringify(updated) === JSON.stringify(option)) return { property: p, rewritten: 0 };
    let rewritten = 0;
    if (name !== option.name) {
      rewritten = await replaceOptions(ctx, p, new Map([[option.name, name]]));
    }
    await setOptions(
      ctx,
      p,
      options.map((o) => (o.id === option.id ? updated : o)),
    );
    return {
      property: {
        ...p,
        config: { ...p.config, options: options.map((o) => (o.id === option.id ? updated : o)) },
      },
      rewritten,
    };
  },

  async "database.moveOption"(ctx, input) {
    const p = await optionProperty(ctx, input.propertyId);
    const options = [...(p.config.options ?? [])];
    const from = options.findIndex((o) => o.id === input.optionId);
    if (from === -1) throw new LydieError("not_found", `Option ${input.optionId} not found`);
    const [option] = options.splice(from, 1);
    options.splice(Math.min(input.index, options.length), 0, option!);
    if (options.every((o, i) => o.id === p.config.options?.[i]?.id)) return p;
    await setOptions(ctx, p, options);
    return { ...p, config: { ...p.config, options } };
  },

  async "database.deleteOption"(ctx, input) {
    const p = await optionProperty(ctx, input.propertyId);
    const options = p.config.options ?? [];
    const option = options.find((o) => o.id === input.optionId);
    if (!option) throw new LydieError("not_found", `Option ${input.optionId} not found`);
    const rewritten = await replaceOptions(ctx, p, new Map([[option.name, null]]));
    const next = options.filter((o) => o.id !== option.id);
    await setOptions(ctx, p, next);
    return { property: { ...p, config: { ...p.config, options: next } }, rewritten };
  },

  async "database.createView"(ctx, input) {
    const { database, doc } = await requireDatabase(ctx.tx, input.databaseId);
    const store = dbs(ctx.tx);
    const id = input.id ?? ctx.ids.uuid();
    await requireFreeView(ctx, id);
    const views = await store.views(database.id);
    const { sortKey } = await placeWithRoom(ctx, "views", views, input);
    const properties = await store.properties(database.id);
    const config = completeView(
      input.type,
      resolveViewConfig(input.config, properties, ctx),
      properties,
    );
    const view: DatabaseView = {
      id,
      workspaceId: doc.workspaceId,
      databaseId: database.id,
      name: input.name,
      type: input.type,
      config,
      sortKey,
      createdAt: ctx.now,
      deletedAt: null,
      createdBy: ctx.actorRef,
      ...stamp(ctx),
    };
    await store.insertView(view);
    ctx.pin({ id, sortKey, config });
    ctx.inverse("database.deleteView", { id });
    changed(ctx, doc.workspaceId, database.id, "views");
    return view;
  },

  async "database.renameView"(ctx, input) {
    const v = await requireView(ctx.tx, input.id);
    if (v.name === input.name) return v;
    await dbs(ctx.tx).updateView(v.id, { name: input.name, ...stamp(ctx) });
    ctx.inverse("database.renameView", { id: v.id, name: v.name });
    changed(ctx, v.workspaceId, v.databaseId, "views");
    return { ...v, name: input.name, ...stamp(ctx) };
  },

  async "database.duplicateView"(ctx, input) {
    const v = await requireView(ctx.tx, input.id);
    const store = dbs(ctx.tx);
    const id = input.newId ?? ctx.ids.uuid();
    await requireFreeView(ctx, id);
    const { sortKey } = await placeWithRoom(ctx, "views", await store.views(v.databaseId), {
      afterId: v.id,
      sortKey: input.sortKey,
      siblings: input.siblings,
    });
    const copy: DatabaseView = {
      ...v,
      id,
      name: input.name ?? `${v.name} copy`,
      sortKey,
      createdAt: ctx.now,
      createdBy: ctx.actorRef,
      ...stamp(ctx),
    };
    await store.insertView(copy);
    ctx.pin({ newId: id, sortKey });
    ctx.inverse("database.deleteView", { id });
    changed(ctx, v.workspaceId, v.databaseId, "views");
    return copy;
  },

  async "database.moveView"(ctx, input) {
    const v = await requireView(ctx.tx, input.id);
    const views = await dbs(ctx.tx).views(v.databaseId);
    const { sortKey, back } = await placeWithRoom(ctx, "views", views, input, v);
    if (sortKey === v.sortKey) return v;
    await dbs(ctx.tx).updateView(v.id, { sortKey, ...stamp(ctx) });
    ctx.pin({ sortKey });
    ctx.inverse("database.moveView", { id: v.id, sortKey: back });
    changed(ctx, v.workspaceId, v.databaseId, "views");
    return { ...v, sortKey, ...stamp(ctx) };
  },

  async "database.updateView"(ctx, input) {
    const v = await requireView(ctx.tx, input.id);
    const type = input.type ?? v.type;
    const properties = await dbs(ctx.tx).properties(v.databaseId);
    const patch = resolveViewConfig(input.config, properties, ctx);
    if (patch !== input.config) ctx.pin({ config: patch });
    input = { ...input, config: patch };
    const merged = ViewConfig.parse({ ...v.config, ...input.config });
    let config = merged;
    if (type !== v.type) {
      // Fill in only what the caller left out (an undo passes the whole previous config).
      const completed = completeView(type, merged, await dbs(ctx.tx).properties(v.databaseId));
      if (input.config.groupBy === undefined) config = { ...config, groupBy: completed.groupBy };
      if (input.config.layout === undefined) config = { ...config, layout: completed.layout };
    }
    if (type === v.type && JSON.stringify(config) === JSON.stringify(v.config)) return v;
    await dbs(ctx.tx).updateView(v.id, { type, config, ...stamp(ctx) });
    // What was filled in depends on the properties there. An undo leaves nothing to fill in: it names what
    // it writes, and no more.
    if (config !== merged) ctx.pin({ config });
    ctx.inverse("database.updateView", {
      id: v.id,
      // A change of type fills in these two where they are not given.
      ...(type !== v.type
        ? {
            type: v.type,
            config: {
              ...differing(v.config, config),
              groupBy: v.config.groupBy,
              layout: v.config.layout,
            },
          }
        : { config: differing(v.config, config) }),
    });
    changed(ctx, v.workspaceId, v.databaseId, "views");
    return { ...v, type, config, ...stamp(ctx) };
  },

  async "database.deleteView"(ctx, input) {
    const v = await requireView(ctx.tx, input.id, { live: false });
    if (v.deletedAt) return v;
    const live = await dbs(ctx.tx).views(v.databaseId);
    if (live.length <= 1) throw new LydieError("conflict", "A database keeps at least one view");
    await dbs(ctx.tx).updateView(v.id, { deletedAt: ctx.now, ...stamp(ctx) });
    ctx.inverse("database.restoreView", { id: v.id });
    changed(ctx, v.workspaceId, v.databaseId, "views");
    return { ...v, deletedAt: ctx.now, ...stamp(ctx) };
  },

  async "database.restoreView"(ctx, input) {
    const v = await requireView(ctx.tx, input.id, { live: false });
    if (!v.deletedAt) return v;
    await dbs(ctx.tx).updateView(v.id, { deletedAt: null, ...stamp(ctx) });
    ctx.inverse("database.deleteView", { id: v.id });
    changed(ctx, v.workspaceId, v.databaseId, "views");
    return { ...v, deletedAt: null, ...stamp(ctx) };
  },

  async "database.createRow"(ctx, input) {
    const { database, doc: dbDoc } = await requireDatabase(ctx.tx, input.databaseId);
    const properties = await dbs(ctx.tx).properties(database.id);
    let base: Document["properties"] = {};
    let markdown: string | undefined;
    if (input.templateId) {
      const template = await requireLive(ctx.tx, input.templateId);
      if (template.workspaceId !== database.workspaceId)
        throw new LydieError("not_found", `Document ${template.id} not found`);
      base = { ...template.properties };
      markdown = (await ctx.tx.bodies.get(template.id))?.markdown;
    }
    const values: Record<string, PropertyValue> = {};
    const now = new Date(ctx.now);
    const clock = { me: userOf(ctx), now: now.getTime(), today: today(now, ctx.timeZone) };
    impliedValues(database.config.filter, properties, clock, values);
    const view = input.viewId ? await requireView(ctx.tx, input.viewId) : null;
    if (view) {
      impliedValues(view.config.filter, properties, clock, values);
      groupedValues(
        properties,
        [
          [view.config.groupBy, input.group],
          [view.config.subGroupBy, input.subGroup],
        ],
        values,
      );
    }
    Object.assign(values, input.values);
    // A new row gets the next unique ids (never the template's), unless the caller gave them.
    for (const p of properties) {
      if (p.type !== "uniqueId") continue;
      delete base[p.key];
      if (values[p.id] === undefined || values[p.id] === null)
        values[p.id] = await nextUniqueId(ctx, database.id, p.key);
    }
    // Values go through setValues (checks, new options, two-way relations); the template's raw
    // properties are copied as they are.
    for (const p of properties) if (p.id in values) delete base[p.key];
    const row = (await ctx.exec("doc.create", {
      workspaceId: dbDoc.workspaceId,
      ...(input.id ? { id: input.id } : {}),
      parentId: database.id,
      title: input.title,
      properties: base,
      ...(markdown !== undefined ? { markdown } : {}),
      ...(input.afterId ? { afterId: input.afterId } : {}),
      ...(input.beforeId ? { beforeId: input.beforeId } : {}),
    })) as Document;
    const set = Object.fromEntries(Object.entries(values).filter(([, v]) => v !== null));
    if (Object.keys(set).length > 0) {
      await ctx.exec("database.setValues", { databaseId: database.id, rowIds: [row.id], set });
    }
    return requireDoc(ctx.tx, row.id);
  },

  async "database.listTemplates"(ctx, input) {
    const { database } = await requireDatabase(ctx.tx, input.databaseId);
    const docs = await namedDocs(ctx.tx, database.workspaceId, templatesOf(database.config));
    const templates = templatesOf(database.config).flatMap((id) => {
      const d = docs.get(id);
      return d && !d.deletedAt ? [d] : [];
    });
    return { templates };
  },

  async "database.setValues"(ctx, input) {
    // Undoing (or redoing) a schema rewrite: every row again, as that rewrite.
    if (ctx.rewrite) return rewriting(ctx, ctx.rewrite, () => setValues(ctx, input));
    return setValues(ctx, input);
  },

  async "database.pressButton"(ctx, input) {
    const p = await requireProperty(ctx.tx, input.propertyId);
    if (p.type !== "button") throw new LydieError("invalid_input", `${p.name} is not a button`);
    const row = await requireLive(ctx.tx, input.rowId);
    if (row.parentId !== p.databaseId) {
      throw new LydieError("invalid_input", `${row.id} is not a row of ${p.name}'s database`);
    }
    await requireDatabase(ctx.tx, p.databaseId);
    const properties = await dbs(ctx.tx).properties(p.databaseId);
    const by = { kind: "button" as const, id: p.id, name: p.config.button?.label || p.name };
    if (!ctx.runActions) return { changed: [], created: [] };
    return ctx.runActions(by, { properties, row }, p.config.button?.actions ?? []);
  },

  async "database.moveRow"(ctx, input) {
    const row = await requireLive(ctx.tx, input.rowId);
    if (!row.parentId) throw new LydieError("invalid_input", `${row.id} is not a database row`);
    const { database } = await requireDatabase(ctx.tx, row.parentId);
    if (input.afterId || input.beforeId) {
      await ctx.exec("doc.move", {
        id: row.id,
        parentId: database.id,
        ...(input.afterId ? { afterId: input.afterId } : {}),
        ...(input.beforeId ? { beforeId: input.beforeId } : {}),
      });
    }
    if (input.viewId && (input.group !== undefined || input.subGroup !== undefined)) {
      const view = await requireView(ctx.tx, input.viewId);
      const properties = await dbs(ctx.tx).properties(database.id);
      const moved = groupMoveValues(properties, row.properties, [
        { groupBy: view.config.groupBy, key: input.group, from: input.fromGroup },
        { groupBy: view.config.subGroupBy, key: input.subGroup, from: input.fromSubGroup },
      ]);
      if (!moved) {
        throw new LydieError(
          "invalid_input",
          "Rows cannot be moved between groups of a computed property",
        );
      }
      const { set, unset } = moved;
      if (Object.keys(set).length > 0 || unset.length > 0) {
        await ctx.exec("database.setValues", {
          databaseId: database.id,
          rowIds: [row.id],
          set,
          unset,
        });
      }
    }
    return requireDoc(ctx.tx, row.id);
  },

  async "database.duplicateRows"(ctx, input) {
    const { database } = await requireDatabase(ctx.tx, input.databaseId);
    const properties = await dbs(ctx.tx).properties(database.id);
    const relations = properties.filter((p) => p.type === "relation" && p.config.relation?.twoWay);
    const uniqueIds = properties.filter((p) => p.type === "uniqueId");
    const rows: Document[] = [];
    for (const [i, rowId] of input.rowIds.entries()) {
      const row = await requireLive(ctx.tx, rowId);
      if (row.parentId !== database.id)
        throw new LydieError("invalid_input", `${rowId} is not a row of this database`);
      const body = await ctx.tx.bodies.get(row.id);
      const own = { ...row.properties };
      for (const p of [...relations, ...uniqueIds]) delete own[p.key];
      const copy = (await ctx.exec("doc.create", {
        workspaceId: row.workspaceId,
        ...(input.ids?.[i] ? { id: input.ids[i] } : {}),
        parentId: database.id,
        title: row.title,
        properties: own,
        ...(body ? { markdown: body.markdown } : {}),
        afterId: row.id,
      })) as Document;
      const set: Record<string, PropertyValue> = {};
      for (const p of relations)
        if (Array.isArray(ownValue(row.properties, p.key)))
          set[p.id] = ownValue(row.properties, p.key)!;
      for (const p of uniqueIds) set[p.id] = await nextUniqueId(ctx, database.id, p.key);
      if (Object.keys(set).length > 0) {
        await ctx.exec("database.setValues", { databaseId: database.id, rowIds: [copy.id], set });
      }
      rows.push(await requireDoc(ctx.tx, copy.id));
    }
    return { rows };
  },

  async "database.deleteRows"(ctx, input) {
    const { database } = await requireDatabase(ctx.tx, input.databaseId);
    const deletedIds: string[] = [];
    for (const rowId of input.rowIds) {
      const row = await requireDoc(ctx.tx, rowId);
      if (row.parentId !== database.id)
        throw new LydieError("invalid_input", `${rowId} is not a row of this database`);
      const out = (await ctx.exec("doc.delete", { id: rowId })) as { deletedIds: string[] };
      deletedIds.push(...out.deletedIds);
    }
    return { deletedIds, deletedAt: deletedIds.length > 0 ? ctx.now : null };
  },

  async "database.restoreRows"(ctx, input) {
    const { database } = await requireDatabase(ctx.tx, input.databaseId);
    const restoredIds: string[] = [];
    for (const rowId of input.rowIds) {
      const row = await requireDoc(ctx.tx, rowId);
      if (row.parentId !== database.id)
        throw new LydieError("invalid_input", `${rowId} is not a row of this database`);
      if (!row.deletedAt) continue;
      await ctx.exec("doc.restore", { id: rowId });
      restoredIds.push(rowId);
    }
    return { restoredIds };
  },

  // Agent-level (composite) operations. References are resolved and checked before any write.

  async "database.writeRows"(ctx, input) {
    const def = await definitionOf(ctx.tx, input.databaseId);
    const property = resolver(def.properties, "property");
    const rowId = rowResolver(def.properties, () =>
      ctx.tx.docs.children(def.database.workspaceId, def.database.id),
    );
    const plans = [];
    for (const [index, row] of input.rows.entries()) {
      if (row.delete && !row.id) {
        throw new LydieError("invalid_input", `rows[${index}]: delete needs the row's id`);
      }
      let title = row.title;
      const set: Record<string, PropertyValue> = {};
      for (const [ref, value] of Object.entries(row.values)) {
        const p = property(ref);
        if (p.type === "title") title = String(value ?? "");
        else set[p.id] = value;
      }
      const id = row.id === undefined ? undefined : await rowId(row.id);
      plans.push({ row, id, title, set, unset: row.unset.map((ref) => property(ref).id) });
    }
    const written: { id: string; action: WrittenRow["action"] }[] = [];
    for (const { row, id, title, set, unset } of plans) {
      if (row.delete) {
        await ctx.exec("database.deleteRows", { databaseId: input.databaseId, rowIds: [id] });
        written.push({ id: id!, action: "deleted" });
        continue;
      }
      let docId: string;
      if (id) {
        const doc = await requireLive(ctx.tx, id);
        if (doc.parentId !== input.databaseId) {
          throw new LydieError("invalid_input", `${row.id} is not a row of this database`);
        }
        if (title !== undefined && title !== doc.title) {
          await ctx.exec("doc.rename", { id, title });
        }
        if (Object.keys(set).length > 0 || unset.length > 0) {
          await ctx.exec("database.setValues", {
            databaseId: input.databaseId,
            rowIds: [id],
            set,
            unset,
          });
        }
        docId = id;
      } else {
        const doc = (await ctx.exec("database.createRow", {
          databaseId: input.databaseId,
          ...(title !== undefined ? { title } : {}),
          values: set,
        })) as Document;
        docId = doc.id;
      }
      if (row.markdown !== undefined) {
        await ctx.exec("doc.updateBody", { id: docId, markdown: row.markdown });
      }
      written.push({ id: docId, action: id ? "updated" : "created" });
    }
    const had = new Set(def.properties.flatMap((p) => p.config.options ?? []).map((o) => o.id));
    const addedOptions = (await dbs(ctx.tx).properties(input.databaseId)).flatMap((p) =>
      (p.config.options ?? [])
        .filter((o) => !had.has(o.id))
        .map((o) => ({ propertyId: p.id, property: p.name, option: o.name })),
    );
    const unique = def.properties.find((p) => p.type === "uniqueId");
    const rows: WrittenRow[] = [];
    for (const { id, action } of written) {
      const doc = await requireDoc(ctx.tx, id);
      const n = unique ? ownValue(doc.properties, unique.key) : undefined;
      rows.push({
        id,
        title: doc.title,
        uniqueId: typeof n === "number" ? formatUniqueId(n, unique!.config.prefix) : null,
        action,
      });
    }
    return { rows, ...(addedOptions.length > 0 ? { addedOptions } : {}) };
  },

  async "database.changeSchema"(ctx, input) {
    const def = await definitionOf(ctx.tx, input.databaseId);
    const property = resolver(def.properties, "property");
    const updates = input.update.map((u) => ({ ...u, target: property(u.property) }));
    const removed = input.remove.map((ref) => property(ref));
    for (const p of input.add) {
      await ctx.exec("database.addProperty", {
        databaseId: input.databaseId,
        name: p.name,
        type: p.type,
        ...(p.key ? { key: p.key } : {}),
        ...(p.config ? { config: p.config } : {}),
      });
    }
    for (const u of updates) {
      const id = u.target.id;
      if (u.name !== undefined && u.name !== u.target.name) {
        await ctx.exec("database.renameProperty", { id, name: u.name });
      }
      if (u.type !== undefined && u.type !== u.target.type) {
        await ctx.exec("database.changePropertyType", {
          id,
          type: u.type,
          ...(u.config ? { config: u.config } : {}),
        });
        if (u.key !== undefined) await ctx.exec("database.updateProperty", { id, key: u.key });
      } else if (u.key !== undefined || u.config !== undefined) {
        await ctx.exec("database.updateProperty", {
          id,
          ...(u.key !== undefined ? { key: u.key } : {}),
          ...(u.config !== undefined ? { config: u.config } : {}),
        });
      }
    }
    for (const p of removed) await ctx.exec("database.deleteProperty", { id: p.id });
    const after = await definitionOf(ctx.tx, input.databaseId);
    const renamedOptions = after.properties.flatMap((p) => {
      const was = def.properties.find((x) => x.id === p.id);
      const renames = was ? [...renamesIn(was.config, p.config)] : [];
      return renames.map(([from, to]) => ({ property: p.name, from, to }));
    });
    return { ...outlineOf(after), ...(renamedOptions.length > 0 ? { renamedOptions } : {}) };
  },

  async "database.changeViews"(ctx, input) {
    const def = await definitionOf(ctx.tx, input.databaseId);
    const view = resolver(def.views, "view");
    const updates = input.update.map((u) => ({ ...u, target: view(u.view) }));
    const removed = input.remove.map((ref) => view(ref));
    for (const v of input.add) {
      await ctx.exec("database.createView", {
        databaseId: input.databaseId,
        name: v.name,
        type: v.type,
        ...(v.config ? { config: v.config } : {}),
      });
    }
    for (const u of updates) {
      const id = u.target.id;
      if (u.name !== undefined && u.name !== u.target.name) {
        await ctx.exec("database.renameView", { id, name: u.name });
      }
      if (u.type !== undefined || u.config !== undefined) {
        await ctx.exec("database.updateView", {
          id,
          ...(u.type !== undefined ? { type: u.type } : {}),
          config: u.config ?? {},
        });
      }
    }
    for (const v of removed) await ctx.exec("database.deleteView", { id: v.id });
    return outlineOf(await definitionOf(ctx.tx, input.databaseId));
  },
};

// Whether rows remain after a window: of the whole result, or of the window's group. A date range
// has no count: a full window may have more.
function hasMore(
  result: { total: number; offset: number; rows: unknown[]; groups: ViewGroup[] },
  window: { limit: number; group?: GroupKey; subGroup?: GroupKey; range?: unknown },
): boolean {
  if (window.range) return result.rows.length >= window.limit && window.limit > 0;
  let total = result.total;
  if (window.group !== undefined) {
    total = result.groups
      .filter(
        (g) =>
          g.key === window.group && (window.subGroup === undefined || g.subKey === window.subGroup),
      )
      .reduce((sum, g) => sum + g.count, 0);
  }
  return result.offset + result.rows.length < total;
}

function outlineOf(def: DatabaseDefinition) {
  return {
    id: def.database.id,
    properties: def.properties.map(({ id, name, type, key }) => ({ id, name, type, key })),
    views: def.views.map(({ id, name, type }) => ({ id, name, type })),
  };
}

async function normaliseConfigLoose(
  ctx: MutationContext,
  databaseId: string,
  p: PropertyInput,
  existing?: DatabaseProperty,
): Promise<PropertyConfig> {
  // Definitions from files may point at databases or properties this workspace does not have
  // (yet); keep such relation/rollup settings instead of rejecting the file.
  try {
    return await normaliseConfig(ctx, databaseId, p.type, p.config, existing);
  } catch (error) {
    if (p.type === "relation" || p.type === "rollup" || p.type === "formula") return p.config;
    throw error;
  }
}

async function optionProperty(ctx: MutationContext, id: string): Promise<DatabaseProperty> {
  const p = await requireProperty(ctx.tx, id);
  if (!OPTION_TYPES.includes(p.type))
    throw new LydieError("invalid_input", `${p.name} has no options`);
  return p;
}

// What options are called from now on, by the names they had; null for one that is gone.
type Replaced = ReadonlyMap<string, string | null>;

// What a value naming options is once they are replaced; null when nothing of it is left, the same value
// when it names none of them.
function withoutOptions<T>(value: T, replaced: Replaced): T | string | string[] | null {
  if (typeof value === "string") return replaced.has(value) ? replaced.get(value)! : value;
  if (!Array.isArray(value) || !value.some((v) => replaced.has(v))) return value;
  const next = new Set(
    (value as string[]).flatMap((v) => (replaced.has(v) ? (replaced.get(v) ?? []) : v)),
  );
  return next.size > 0 ? [...next] : null;
}

// Options were renamed, or one was deleted: so it is in the rows and in every setting of the collection
// that names them. Returns how many rows changed.
async function replaceOptions(
  ctx: MutationContext,
  p: DatabaseProperty,
  replaced: Replaced,
): Promise<number> {
  const gone = [...replaced].filter(([, to]) => to === null).map(([from]) => from);
  const renamed = new Map([...replaced].flatMap(([from, to]) => (to === null ? [] : [[from, to]])));
  const rewritten = await rewriteRows(ctx, p, "option", (value) => {
    const next = withoutOptions(value, replaced);
    return next === value ? null : { value: next as PropertyValue };
  });
  const filter = (node: FilterNode | null) =>
    gone.reduce(
      (kept, name) => removeOptionInFilter(kept, p, name),
      renameOptionsInFilter(node, p.id, renamed),
    );
  await replaceInLayouts(ctx, p, replaced);
  await replaceInRules(ctx, p, replaced, filter);
  await rewriteViewSettings(ctx, p, {
    filter,
    view: (config) =>
      gone.reduce(
        (kept, name) => removeOptionInView(kept, p, name),
        renameOptionsInView(config, p.id, renamed),
      ),
  });
  return rewritten;
}

// Page layouts name the options of the property picking them: a renamed option keeps its pages'
// layout. A layout keeps the last option it names, also a deleted one: with none it would become the
// layout of every page that no other matches.
async function replaceInLayouts(ctx: MutationContext, p: DatabaseProperty, replaced: Replaced) {
  const database = await dbs(ctx.tx).get(p.databaseId);
  const layouts = database?.config.pageLayouts;
  if (!database || layouts?.by !== p.id) return;
  const pageLayouts = {
    ...layouts,
    layouts: layouts.layouts.map((l) => ({
      ...l,
      match: (withoutOptions(l.match, replaced) as string[] | null) ?? l.match,
    })),
  };
  if (JSON.stringify(pageLayouts) === JSON.stringify(layouts)) return;
  await dbs(ctx.tx).update(database.id, {
    config: { ...database.config, pageLayouts },
    ...stamp(ctx),
  });
  ctx.inverse("database.update", { id: database.id, pageLayouts: layouts, exact: true });
  changed(ctx, database.workspaceId, database.id, "database");
}

// A trigger on a property, with what it waits for rewritten as a filter would be; null when nothing
// of that is left.
function rewriteTrigger(
  trigger: AutomationTrigger,
  p: DatabaseProperty,
  filter: (node: FilterNode | null) => FilterNode | null,
): AutomationTrigger | null {
  if (trigger.type !== "valueChanged" || trigger.propertyId !== p.id || !trigger.to) return trigger;
  const condition: FilterNode = { type: "condition", propertyId: p.id, ...trigger.to };
  const next = filter(condition);
  if (next === condition) return trigger;
  return next?.type === "condition" ? { ...trigger, to: { op: next.op, value: next.value } } : null;
}

// An action after a property's option was renamed or deleted; none when it has nothing left to do.
function replaceInAction(
  action: AutomationAction,
  p: DatabaseProperty,
  replaced: Replaced,
): AutomationAction | [] {
  const { [p.id]: value, ...others } = action.values ?? {};
  if (value === undefined) return action;
  const next = withoutOptions(value, replaced);
  if (next === value) return action;
  if (next !== null) return { ...action, values: { ...action.values, [p.id]: next } };
  return action.type === "addPage" || Object.keys(others).length > 0
    ? { ...action, values: others }
    : [];
}

// Automations and buttons name options too ("when Status changes to Done", "set Status to Done"), also
// those of other collections, whose actions reach these pages. A trigger that waits for a deleted
// option stays as it is, as without its value it would run on every change. Setting one would make
// the option again: that is taken out, and an automation left with nothing to do is off.
async function replaceInRules(
  ctx: MutationContext,
  p: DatabaseProperty,
  replaced: Replaced,
  filter: (node: FilterNode | null) => FilterNode | null,
) {
  const store = dbs(ctx.tx);
  const rewrite = (actions: readonly AutomationAction[]) =>
    actions.flatMap((action) => replaceInAction(action, p, replaced));
  const all = await store.list(p.workspaceId);
  const editable = await ctx.tx.docs.editable?.(all.map((d) => d.id));
  for (const database of all) {
    if (editable && !editable.has(database.id)) continue;
    await whereAllowed(ctx, () =>
      rewriteAutomations(ctx, database, (a) => {
        const trigger = rewriteTrigger(a.trigger, p, filter) ?? a.trigger;
        const actions = rewrite(a.actions);
        return actions.length > 0 ? { ...a, trigger, actions } : { ...a, trigger, enabled: false };
      }),
    );
    for (const other of await store.properties(database.id)) {
      const { button, relation } = other.config;
      const actions = button && rewrite(button.actions);
      // Without a deleted option a relation's limited choices would let more pages in.
      const limit = relation?.filter ?? null;
      const isRename = [...replaced.values()].every((to) => to !== null);
      const kept = isRename && relation?.databaseId === p.databaseId ? filter(limit) : limit;
      // By the button's own list: an action with nothing left to do is gone from the new one.
      const changes = button?.actions.some((action, i) => action !== actions?.[i]) ?? false;
      if (kept === limit && !changes) continue;
      await whereAllowed(ctx, async () => {
        const config = {
          ...other.config,
          ...(button && actions ? { button: { ...button, actions } } : {}),
          ...(relation && kept !== limit ? { relation: { ...relation, filter: kept } } : {}),
        };
        await store.updateProperty(other.id, { config, ...stamp(ctx) });
        ctx.inverse("database.updateProperty", {
          id: other.id,
          config: other.config,
          exact: true,
        });
        changed(ctx, other.workspaceId, other.databaseId, "properties");
      });
    }
  }
}

// Whoever changes an option may not be allowed to change another collection that names it: that one
// keeps the old name, and the change is made.
async function whereAllowed(ctx: MutationContext, write: () => Promise<void>) {
  try {
    await (ctx.tx.savepoint ? ctx.tx.savepoint(write) : write());
  } catch (error) {
    if (!(error instanceof LydieError) || error.code !== "forbidden") throw error;
  }
}

async function rewriteAutomations(
  ctx: MutationContext,
  database: Database | null,
  rewrite: (automation: Automation) => Automation,
) {
  const automations = database?.config.automations;
  if (!database || !automations?.length) return;
  const next = automations.map(rewrite);
  if (JSON.stringify(next) === JSON.stringify(automations)) return;
  await dbs(ctx.tx).update(database.id, {
    config: { ...database.config, automations: next },
    ...stamp(ctx),
  });
  ctx.inverse("database.update", { id: database.id, automations, exact: true });
  changed(ctx, database.workspaceId, database.id, "database");
}

// The collection's filter and its views, after a change to a property or its options. In other
// collections only the limited choices of a relation follow a renamed option (`replaceInRules`).
async function rewriteViewSettings(
  ctx: MutationContext,
  p: DatabaseProperty,
  rewrite: {
    filter: (filter: FilterNode | null) => FilterNode | null;
    view: (config: ViewConfig) => ViewConfig;
  },
) {
  const store = dbs(ctx.tx);
  const database = await store.get(p.databaseId);
  const filter = rewrite.filter(database?.config.filter ?? null);
  if (database && filter !== (database.config.filter ?? null)) {
    await store.update(database.id, { config: { ...database.config, filter }, ...stamp(ctx) });
    ctx.inverse("database.update", {
      id: database.id,
      filter: database.config.filter,
      exact: true,
    });
    changed(ctx, database.workspaceId, database.id, "database");
  }
  let views = false;
  for (const v of await store.views(p.databaseId)) {
    const config = rewrite.view(v.config);
    if (config === v.config) continue;
    await store.updateView(v.id, { config, ...stamp(ctx) });
    ctx.inverse("database.updateView", { id: v.id, config: differing(v.config, config) });
    views = true;
  }
  if (views) changed(ctx, p.workspaceId, p.databaseId, "views");
}

async function setOptions(ctx: MutationContext, p: DatabaseProperty, options: SelectOption[]) {
  const config = { ...p.config, options };
  await dbs(ctx.tx).updateProperty(p.id, { config, ...stamp(ctx) });
  ctx.inverse("database.updateProperty", { id: p.id, config: p.config, exact: true });
  changed(ctx, p.workspaceId, p.databaseId, "options");
}

const today = (now: Date, timeZone: string | undefined) =>
  timeZone ? localTime(now.toISOString(), timeZone).slice(0, 10) : localDay(now);

export async function queryView(
  ctx: QueryContext,
  def: DatabaseDefinition,
  config: ViewConfig,
  window: Parameters<typeof runView>[2],
  today: string,
  timeZone?: string,
) {
  const { database } = def;
  const now = ctx.now ? Date.parse(ctx.now) : Date.now();
  const port = dbs(ctx.tx);
  const query = await viewQueryOf(
    def,
    {
      config,
      window,
      me: userOf(ctx),
      now: new Date(now).toISOString(),
      today,
      ...(timeZone ? { timeZone } : {}),
      aggregates: true,
    },
    {
      byId: async (ids) =>
        (await Promise.all(ids.map((id) => port.property(id)))).filter(
          (p): p is DatabaseProperty => p !== null && !p.deletedAt,
        ),
      ofDatabases: async (ids) => (await Promise.all(ids.map((id) => port.properties(id)))).flat(),
      ...(port.people ? { people: (id: string) => port.people!(id) } : {}),
    },
  );
  if (port.query) return port.query(query);
  const rows = await ctx.tx.docs.children(database.workspaceId, database.id);
  const related = await queryRelated(query, rows, async (ids) =>
    [...(await namedDocs(ctx.tx, database.workspaceId, ids)).values()].filter((d) => !d.deletedAt),
  );
  const vctx: ViewContext = { ...queryContext(query, related), now };
  return runView(rows, { config, database: database.config, aggregates: true }, window, vctx);
}

export { bucketOf };
