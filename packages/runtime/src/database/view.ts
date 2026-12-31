// The database view engine in plain JavaScript: filter, sort, group and window a database's rows,
// and compute relation, rollup and formula cells. It defines the semantics; SQL engines such as
// @lydie/store's must give identical results (store/src/database.test.ts checks), and fall back
// to this engine when a view filters, sorts or groups by a formula, or by a rollup `rollupPlan`
// does not compile.
// A rollup may read a formula or rollup of the related collection: it is evaluated there, up to
// MAX_HOPS relations from the view's rows, with a cycle guard (related.ts loads those rows).
//
// Semantics, per property type:
// - Text compares ignore the case and accents of Latin letters (`foldText`, whose table every engine
//   takes), but for eq/neq/in on options, people and pages (`foldsCase`), and lt/lte/gt/gte.
// - What a condition compares with is read as the type of the values (`comparands`); a range takes
//   its bounds in either order.
// - A formula or rollup is compared as what it gave (`resultType`): a number, a day, a checkbox or
//   text; a list has an item that matches, a page in it by its title or id.
// - A condition without the value its operator compares with (still being written) is left out.
// - neq, notContains and notIn are the negation of eq, contains and in: rows without a value match.
// - lt/lte/gt/gte/between never match a missing value. Dates compare by day (the first 10
//   characters; a range compares its start) unless the filter value has a time.
// - Created and updated times are instants: their day is the one in `ctx.timeZone` (`dateText`), in
//   filters by day, groups and calendar ranges alike.
// - Checkboxes are true only when stored as true.
// - A select or status is the name of an option, also where a file has a number.
// - Lists (multiSelect, person, files, relation): contains = has the item; in = has any of them.
// - Sorting: empty values last in both directions; select/status by option order; multiSelect by
//   its options, one after the other; relation by the titles of its live pages, in the order
//   listed (none: empty); person and created/updated by by name (the id of someone unknown); files
//   by item count; text by `foldText`. What one sort ties only by folding ("Emile", "Émile") goes by
//   the text as written, ascending in both directions, before the next sort; then (sortKey, id).
// - A relation holds its live pages, as its cell shows: with none it is empty and in no page's group.
// - Keys of different kinds (a formula's results) order as numbers, then text, then lists; lists
//   compare item by item; text by code point (order.ts, which formulas sort by too).
// - Grouping explodes list values (a row with two tags is in both groups; an item listed twice
//   counts once). Groups are ordered like sorts with "no value" last, then by the key itself; pages
//   and people by the label shown for them; text in a number property after the numbers;
//   select/status show every option (unless hideEmpty); dates group by bucket (default month;
//   weeks start on Monday), and what does not start with a day (`validDay`) has no value.
// - Rollups order values as sorts do, and tell them apart by `equals` (evaluate.ts).
import {
  engineSummarizes,
  foldText,
  ownValue,
  parseExpression,
  parseUniqueId,
  summaryValue,
} from "@lydie/contract";
import type {
  DatabaseConfig,
  DatabaseProperty,
  DateBucket,
  Expr,
  FilterNode,
  FilterScalar,
  FilterType,
  FilterValue,
  GroupBy,
  GroupKey,
  RelatedRow,
  ViewConfig,
  ViewGroup,
  ViewResult,
  ViewRow,
  ViewSummaries,
  ViewWindow,
} from "@lydie/contract";
import {
  completeFilter,
  dateText,
  filterKind,
  filterType,
  parseBooleanText,
  parseDateText,
  parseNumberText,
  resolveScalar,
} from "@lydie/contract/collection";
import type { FilterKind, FilterLookup } from "@lydie/contract/collection";

import {
  DateValue,
  equals,
  EvalError,
  evaluate,
  fileField,
  FileValue,
  isEmptyValue,
  keyOf,
  LinkValue,
  parseDate,
  toJson,
  toText,
  truthy,
} from "./evaluate.ts";
import type { Scope, Value } from "./evaluate.ts";
import { compareKeys, compareText, foldKey } from "./order.ts";
import type { Key } from "./order.ts";

export { resolveScalar };

export type PropertyLike = Pick<DatabaseProperty, "id" | "type" | "key" | "config">;

export type RowDoc = {
  id: string;
  title: string;
  sortKey: string;
  properties: Record<string, unknown>;
  createdAt: string;
  updatedAt: string;
  createdBy?: string | null | undefined;
  updatedBy?: string | null | undefined;
};

export type ViewContext = {
  properties: readonly PropertyLike[];
  // Live documents that relations point at, by id: every hop the view needs (related.ts).
  related: ReadonlyMap<string, RowDoc>;
  // Rollup target properties (they belong to other databases), by id.
  targets: ReadonlyMap<string, PropertyLike>;
  // The properties of other collections, by database id: those a rollup reads a formula or
  // rollup of (that target is evaluated in its own collection, LYD-487), and those whose pages a
  // formula reads as files (`link.asFile().properties`, typed by them). Absent: none.
  schemas?: ReadonlyMap<string, readonly PropertyLike[]>;
  // Names of the workspace's people, by user id. Absent: people go by their id.
  people?: ReadonlyMap<string, string>;
  // Hops from the view's rows to these rows, and the rollups being evaluated on the way (the
  // cycle guard). Absent: the view's own rows.
  depth?: number;
  chain?: ReadonlySet<string>;
  // The signed-in user's id, for { me: true }.
  me: string | null;
  now: number;
  // The user's local date, YYYY-MM-DD.
  today: string;
  // Whose days created and updated times fall on, by IANA name. Absent: UTC.
  timeZone?: string;
};

export const asciiLower = (s: string) => s.replace(/[A-Z]/g, (c) => c.toLowerCase());

const LIST = new Set(["multiSelect", "person", "files", "relation"]);
const DATES = new Set(["date", "createdTime", "updatedTime"]);
export const PEOPLE: ReadonlySet<string> = new Set(["person", "createdBy", "updatedBy"]);

// The stored or column value of a property, normalised to its type's shape.
export function cellValue(row: RowDoc, p: PropertyLike): unknown {
  switch (p.type) {
    case "title":
      return row.title;
    case "createdTime":
      return row.createdAt;
    case "updatedTime":
      return row.updatedAt;
    case "createdBy":
      return row.createdBy ?? null;
    case "updatedBy":
      return row.updatedBy ?? null;
    case "formula":
    case "rollup":
    case "button":
      return null;
  }
  const raw = ownValue(row.properties, p.key);
  if (raw === undefined || raw === null) return null;
  if (LIST.has(p.type)) {
    const items = Array.isArray(raw) ? raw : [raw];
    return items.filter((x) => x !== null && x !== undefined).map(itemText);
  }
  if (p.type === "checkbox") return raw === true;
  // An option is a name, also where a file has it as a number.
  if (p.type === "select" || p.type === "status") return itemText(raw);
  // Values of the wrong shape (hand-edited files) read the way SQLite's `->>` reports them, so
  // both engines agree: booleans as 1/0, lists and objects as JSON text.
  if (typeof raw === "boolean") return raw ? 1 : 0;
  if (typeof raw === "object") return JSON.stringify(raw);
  return raw;
}

const itemText = (x: unknown) =>
  typeof x === "boolean"
    ? x
      ? "1"
      : "0"
    : typeof x === "object"
      ? JSON.stringify(x)
      : String(x as string | number);

const empty = (v: unknown) =>
  v === null || v === undefined || v === "" || (Array.isArray(v) && v.length === 0);

export function scalarsOf(value: FilterValue | undefined): FilterScalar[] {
  if (value === undefined || value === null) return [];
  return Array.isArray(value) ? value : [value];
}

// The comparable form of a date cell: its start, cut to the day unless `withTime`.
export function dateKey(v: unknown, withTime: boolean): string | null {
  if (typeof v !== "string" || v === "") return null;
  const start = v.split("/")[0]!;
  return withTime ? start : start.slice(0, 10);
}

const hasTime = (v: unknown) => typeof v === "string" && v.length > 10;

export type Computed = Map<string, Value>;

// How far rollups reach: a rollup of a rollup of a rollup reads rows three relations away. Past
// that (and on a cycle) a rollup is null and a relation reads as empty.
export const MAX_HOPS = 3;

export const isComputed = (type: string) => type === "formula" || type === "rollup";

function relatedOf(row: RowDoc, p: PropertyLike, ctx: ViewContext): RowDoc[] {
  if ((ctx.depth ?? 0) >= MAX_HOPS) return [];
  const ids = cellValue(row, p);
  if (!Array.isArray(ids)) return [];
  return ids.flatMap((id) => {
    const doc = ctx.related.get(id as string);
    return doc ? [doc] : [];
  });
}

// A rollup's target and the schema of the collection it belongs to (the relation's), as every
// engine resolves them.
export function rollupTarget(
  relation: PropertyLike,
  targetId: string,
  ctx: Pick<ViewContext, "targets" | "schemas">,
): { target: PropertyLike | undefined; schema: readonly PropertyLike[] | undefined } {
  const databaseId = relation.config.relation?.databaseId;
  const schema = databaseId ? ctx.schemas?.get(databaseId) : undefined;
  return { target: schema?.find((x) => x.id === targetId) ?? ctx.targets.get(targetId), schema };
}

export function rollupValue(row: RowDoc, p: PropertyLike, ctx: ViewContext): Value {
  const config = p.config.rollup;
  if (!config) return null;
  const depth = ctx.depth ?? 0;
  if (depth >= MAX_HOPS || ctx.chain?.has(p.id)) return null;
  const relation = ctx.properties.find((x) => x.id === config.relationPropertyId);
  if (!relation) return null;
  const docs = relatedOf(row, relation, ctx);
  if (config.function === "count") return docs.length;
  const { target, schema } = rollupTarget(relation, config.targetPropertyId, ctx);
  if (!target) return null;
  if (isComputed(target.type) && !schema) return null;
  // The related collection's own properties, and its own relations one hop further.
  const sub: ViewContext = {
    ...ctx,
    properties: schema ?? [],
    depth: depth + 1,
    chain: new Set([...(ctx.chain ?? []), p.id]),
  };
  const values = docs.map((d): Value => {
    if (target.type === "relation") return linksOf(d, target, sub);
    if (!isComputed(target.type)) return cellValue(d, target) as Value;
    const v = target.type === "rollup" ? rollupValue(d, target, sub) : formulaValue(d, target, sub);
    return typeof v === "number" && !Number.isFinite(v) ? null : v;
  });
  const flat = values.flatMap((v) => (Array.isArray(v) ? v : empty(v) ? [] : [v]));
  const numbers = flat.filter((v): v is number => typeof v === "number");
  const n = docs.length;
  const ratio = (k: number) => (n === 0 ? null : k / n);
  // What min, max and range measure: numbers, or dates where there are none.
  const dated = DATES.has(target.type);
  const measured = dated ? [] : numbers;
  const dates = dated ? flat : flat.filter((v) => v instanceof DateValue);
  switch (config.function) {
    case "showOriginal":
      return flat;
    case "showUnique":
      return distinct(flat);
    case "countValues":
      return flat.length;
    case "countUnique":
      return distinct(flat).length;
    case "countEmpty":
      return values.filter(empty).length;
    case "countNotEmpty":
      return values.filter((v) => !empty(v)).length;
    case "percentEmpty":
      return ratio(values.filter(empty).length);
    case "percentNotEmpty":
      return ratio(values.filter((v) => !empty(v)).length);
    case "sum":
      return numbers.reduce((a, b) => a + b, 0);
    case "average":
      return numbers.length ? numbers.reduce((a, b) => a + b, 0) / numbers.length : null;
    case "median": {
      if (!numbers.length) return null;
      const s = [...numbers].sort((a, b) => a - b);
      const m = s.length >> 1;
      return s.length % 2 ? s[m]! : (s[m - 1]! + s[m]!) / 2;
    }
    case "min":
      return measured.length ? Math.min(...measured) : first(dates);
    case "max":
      return measured.length ? Math.max(...measured) : first(dates, -1);
    case "range": {
      if (measured.length) return Math.max(...measured) - Math.min(...measured);
      const days = dates.flatMap((v) => parseDate(toText(v))?.ms ?? []);
      return days.length ? Math.round((Math.max(...days) - Math.min(...days)) / 86_400_000) : null;
    }
    case "earliest":
      return first(flat);
    case "latest":
      return first(flat, -1);
    case "checked":
      return values.filter((v) => v === true).length;
    case "unchecked":
      return values.filter((v) => v !== true).length;
    case "percentChecked":
      return ratio(values.filter((v) => v === true).length);
    case "percentUnchecked":
      return ratio(values.filter((v) => v !== true).length);
  }
}

function distinct(values: readonly Value[]): Value[] {
  const seen = new Set<Value>();
  const objects: Value[] = [];
  return values.filter((v) => {
    const held =
      typeof v === "object" && v !== null ? objects.some((o) => equals(o, v)) : seen.has(v);
    if (!held) {
      if (typeof v === "object" && v !== null) objects.push(v);
      else seen.add(v);
    }
    return !held;
  });
}

// The value a sort puts first (last with -1); of values it ties ("Foo", "foo"), by their text.
function first(values: readonly Value[], direction: 1 | -1 = 1): Value {
  let best: { v: Value; key: Key } | null = null;
  for (const v of values) {
    if (v === null) continue;
    const key = foldKey(keyOf(v));
    const c = best
      ? compareKeys(key, best.key) || compareText(toText(v), toText(best.v))
      : -direction;
    if (c * direction < 0) best = { v, key };
  }
  return best?.v ?? null;
}

const parsed = new Map<string, Expr | null>();
function parseCached(source: string): Expr | null {
  let e = parsed.get(source);
  if (e === undefined) {
    try {
      e = parseExpression(source);
    } catch {
      e = null;
    }
    if (parsed.size > 2000) parsed.clear();
    parsed.set(source, e);
  }
  return e;
}

// Types a formula reads as `note.x` (stored) or as `formula.x` (computed or columns).
export const STORED_SKIP: ReadonlySet<string> = new Set(["title", "createdTime", "updatedTime"]);
export const FORMULA_LIKE: ReadonlySet<string> = new Set([
  "formula",
  "rollup",
  "createdBy",
  "updatedBy",
]);

// A stored property's value as a formula reads it: dates as dates, relations as links to the
// related pages that are loaded (each can be opened as a file, one hop further).
function noteValue(row: RowDoc, p: PropertyLike, ctx: ViewContext): Value {
  const v = cellValue(row, p);
  if (p.type === "date") return typeof v === "string" ? parseDate(v) : null;
  if (p.type === "relation") return linksOf(row, p, ctx);
  return (v ?? null) as Value;
}

function linksOf(row: RowDoc, relation: PropertyLike, ctx: ViewContext): LinkValue[] {
  const docs = relatedOf(row, relation, ctx);
  if (docs.length === 0) return [];
  const databaseId = relation.config.relation?.databaseId;
  const schema = databaseId ? ctx.schemas?.get(databaseId) : undefined;
  let sub: ViewContext | undefined;
  return docs.map(
    (d) =>
      new LinkValue(d.id, d.title, () =>
        pageFile(
          d,
          schema,
          (sub ??= { ...ctx, properties: schema ?? [], depth: (ctx.depth ?? 0) + 1 }),
        ),
      ),
  );
}

// A page as Bases' file type, in `ctx` (where it is a row): its properties typed by `schema`
// when known, as stored otherwise; its links are its relations.
export function pageFile(
  row: RowDoc,
  schema: readonly PropertyLike[] | undefined,
  ctx: ViewContext,
): FileValue {
  let properties: Record<string, Value> | undefined;
  const byKey = () => {
    const out = new Map<string, PropertyLike>();
    for (const p of schema ?? []) {
      if (!FORMULA_LIKE.has(p.type) && !STORED_SKIP.has(p.type)) out.set(p.key, p);
    }
    return out;
  };
  return new FileValue({
    id: row.id,
    name: row.title,
    ctime: row.createdAt || null,
    mtime: row.updatedAt || null,
    properties() {
      if (properties) return properties;
      const keys = byKey();
      properties = {};
      for (const [key, raw] of Object.entries(row.properties)) {
        if (raw === undefined) continue;
        const p = keys.get(key);
        properties[key] = p ? noteValue(row, p, ctx) : (raw as Value);
      }
      return properties;
    },
    tags() {
      const tags = row.properties.tags;
      return Array.isArray(tags) ? (tags as Value[]) : typeof tags === "string" ? [tags] : [];
    },
    links() {
      return (schema ?? [])
        .filter((p) => p.type === "relation")
        .flatMap((p) => linksOf(row, p, ctx));
    },
  });
}

// A Bases scope over one row: note properties typed by the schema, file.*, formula.*.
export function rowScope(row: RowDoc, ctx: ViewContext): Scope {
  const byKey = new Map<string, PropertyLike>();
  const formulas = new Map<string, PropertyLike>();
  for (const p of ctx.properties) {
    if (FORMULA_LIKE.has(p.type)) formulas.set(p.key, p);
    else if (!STORED_SKIP.has(p.type)) byKey.set(p.key, p);
  }
  const computing = new Set<string>();
  let self: FileValue | undefined;
  const me = () => (self ??= pageFile(row, ctx.properties, ctx));
  const scope: Scope = {
    now: ctx.now,
    today: ctx.today,
    note(name) {
      const p = byKey.get(name);
      if (!p) return (ownValue(row.properties, name) ?? null) as Value;
      return noteValue(row, p, ctx);
    },
    file(name) {
      return fileField(me(), name);
    },
    self: me,
    // A loaded page by id or title (`file("Atlas")`); its properties as stored.
    fileOf(name) {
      if ((ctx.depth ?? 0) >= MAX_HOPS) return null;
      const sub = { ...ctx, properties: [], depth: (ctx.depth ?? 0) + 1 };
      const byId = ctx.related.get(name);
      if (byId) return pageFile(byId, undefined, sub);
      const lower = name.toLowerCase();
      for (const d of ctx.related.values()) {
        if (d.title.toLowerCase() === lower) return pageFile(d, undefined, sub);
      }
      return null;
    },
    formula(name) {
      const p = formulas.get(name);
      if (!p) return null;
      if (p.type === "createdBy") return row.createdBy ?? null;
      if (p.type === "updatedBy") return row.updatedBy ?? null;
      if (p.type === "button") return null;
      if (p.type === "rollup") return rollupValue(row, p, ctx);
      if (computing.has(name)) throw new EvalError(`Formula "${name}" refers to itself`);
      const e = parseCached(p.config.expression ?? "");
      if (!e) return null;
      computing.add(name);
      try {
        return evaluate(e, scope);
      } finally {
        computing.delete(name);
      }
    },
  };
  return scope;
}

export function formulaValue(
  row: RowDoc,
  p: PropertyLike,
  ctx: ViewContext,
  scope = rowScope(row, ctx),
): Value {
  try {
    return scope.formula(p.key);
  } catch {
    return null;
  }
}

// Relation targets with titles, rollup and formula results for one row (JSON-safe).
export function computeCells(row: RowDoc, ctx: ViewContext): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  let scope: Scope | undefined;
  for (const p of ctx.properties) {
    if (p.type === "relation") {
      out[p.id] = relatedOf(row, p, ctx).map((d): RelatedRow => ({ id: d.id, title: d.title }));
    } else if (p.type === "rollup") {
      out[p.id] = toJson(rollupValue(row, p, ctx));
    } else if (p.type === "formula") {
      out[p.id] = toJson(formulaValue(row, p, ctx, (scope ??= rowScope(row, ctx))));
    }
  }
  return out;
}

// The value a sort or group reads: stored/column values as they are, computed ones
// evaluated (as plain JSON).
function readValue(row: RowDoc, p: PropertyLike, ctx: ViewContext): unknown {
  return isComputed(p.type) ? toJson(computedValue(row, p, ctx)) : cellValue(row, p);
}

const computedValue = (row: RowDoc, p: PropertyLike, ctx: ViewContext): Value =>
  p.type === "rollup" ? rollupValue(row, p, ctx) : formulaValue(row, p, ctx);

// A filter value as the number a cell is compared with, written as it may be typed into one ("50%").
// Unique ids may be written as the property shows them ("LYD-12"). NaN matches nothing.
export function filterNumber(p: PropertyLike, x: unknown): number {
  if (typeof x === "number") return x;
  if (p.type === "uniqueId") {
    return typeof x === "string" ? (parseUniqueId(x, p.config.prefix) ?? Number.NaN) : Number.NaN;
  }
  return typeof x === "string" ? (parseNumberText(x) ?? Number.NaN) : Number(x);
}

// Text someone wrote, unlike the names of options and the ids of people and pages.
const FREE_TEXT = new Set<FilterType>(["title", "text", "url", "email", "phone"]);
export const foldsCase = (type: FilterType) => FREE_TEXT.has(type);

const ORDERS = new Set(["lt", "lte", "gt", "gte", "between"]);
const COMPARES = new Set(["eq", "in", ...ORDERS]);

type Comparand = string | number | boolean;

// What a condition compares values of `type` with, for every engine: "me" and relative dates
// resolved, text read as the type writes it, the lower bound of a range first. What the type cannot
// read is left out, and a range needs both ends: with none left, nothing matches.
export function comparands(
  p: PropertyLike,
  type: FilterType,
  op: string,
  value: FilterValue | undefined,
  ctx: Pick<ViewContext, "me" | "now" | "today">,
): Comparand[] {
  const read = COMPARES.has(op) ? readerOf(p, filterKind(type)) : (x: Comparand) => x;
  const found = scalarsOf(value).flatMap((s) => {
    const scalar = resolveScalar(s, ctx);
    return scalar === null ? [] : (read(scalar) ?? []);
  });
  if (op !== "between") return found;
  const [a, b] = found;
  if (a === undefined || b === undefined) return [];
  return a <= b ? [a, b] : [b, a];
}

function readerOf(p: PropertyLike, kind: FilterKind): (x: Comparand) => Comparand | null {
  switch (kind) {
    case "number":
      return (x) => {
        const n = filterNumber(p, x);
        return Number.isNaN(n) ? null : n;
      };
    case "checkbox":
      return (x) => parseBooleanText(String(x));
    case "date":
      // ISO as it is, also the start of a date ("2026").
      return (x) => (/^\d{4}(-|$)/.test(String(x)) ? String(x) : parseDateText(String(x)));
    default:
      return (x) => x;
  }
}

// Dates compare by day unless the value they are compared with has a time.
export function dayComparands(targets: readonly Comparand[]): { withTime: boolean; to: string[] } {
  const withTime = hasTime(targets[0]);
  return { withTime, to: targets.map((x) => (withTime ? String(x) : String(x).slice(0, 10))) };
}

function compares<T extends string | number>(v: T, op: string, targets: readonly T[]): boolean {
  const first = targets[0]!;
  switch (op) {
    case "eq":
      return v === first;
    case "lt":
      return v < first;
    case "lte":
      return v <= first;
    case "gt":
      return v > first;
    case "gte":
      return v >= first;
    case "between":
      return v >= first && v <= targets[1]!;
    case "in":
      return targets.includes(v);
    default:
      return false;
  }
}

function matchText(s: string, op: string, targets: readonly Comparand[], folds: boolean): boolean {
  const first = String(targets[0]);
  const folded = foldText(s);
  const same = (t: Comparand) => (folds ? folded === foldText(String(t)) : s === String(t));
  switch (op) {
    case "eq":
      return same(first);
    case "in":
      return targets.some(same);
    case "contains":
      return folded.includes(foldText(first));
    case "startsWith":
      return folded.startsWith(foldText(first));
    case "endsWith":
      return folded.endsWith(foldText(first));
    default:
      return op !== "between" && compares(s, op, [first]);
  }
}

// Views whose computed properties were typed, by property id.
const filterTypes = new WeakMap<ViewContext, Map<string, FilterType>>();

function typeOf(p: PropertyLike, ctx: ViewContext): FilterType {
  let types = filterTypes.get(ctx);
  if (!types) filterTypes.set(ctx, (types = new Map()));
  let type = types.get(p.id);
  if (type === undefined) types.set(p.id, (type = filterType(p, lookupIn(ctx.properties, ctx))));
  return type;
}

function lookupIn(properties: readonly PropertyLike[], ctx: ViewContext): FilterLookup {
  return {
    properties,
    target(rollup) {
      const config = rollup.config.rollup;
      const relation = properties.find((x) => x.id === config?.relationPropertyId);
      if (!config || !relation) return null;
      const { target, schema } = rollupTarget(relation, config.targetPropertyId, ctx);
      return target ? { property: target, lookup: lookupIn(schema ?? [], ctx) } : null;
    },
  };
}

// What a formula or rollup gave for a row says how it is compared. Only a date a rollup read from
// storage is text that has to be told apart by the property.
function resultType(v: Value, p: PropertyLike, ctx: ViewContext): FilterType {
  if (Array.isArray(v)) return "list";
  if (typeof v === "number") return "number";
  if (typeof v === "boolean") return "checkbox";
  if (v instanceof DateValue) return "date";
  return typeof v === "string" && typeOf(p, ctx) === "date" ? "date" : "text";
}

// An item of a result: a page goes by its title, and is still found by its id.
function matchItem(x: unknown, op: string, targets: readonly Comparand[]): boolean {
  if (isLink(x)) {
    const byId = op === "eq" || op === "contains" || op === "in";
    return (byId && targets.includes(x.id)) || matchText(x.title, op, targets, true);
  }
  const s = typeof x === "object" && x !== null ? JSON.stringify(x) : String(x);
  return matchText(s, op, targets, true);
}

export function matchCondition(
  row: RowDoc,
  p: PropertyLike,
  op: string,
  value: FilterValue | undefined,
  ctx: ViewContext,
): boolean {
  if (op === "neq") return !matchCondition(row, p, "eq", value, ctx);
  if (op === "notContains") return !matchCondition(row, p, "contains", value, ctx);
  if (op === "notIn") return !matchCondition(row, p, "in", value, ctx);
  const computed = isComputed(p.type);
  const result = !computed
    ? null
    : p.type === "rollup"
      ? rollupValue(row, p, ctx)
      : formulaValue(row, p, ctx);
  const v = computed ? toJson(result) : cellValue(row, p);
  if (op === "isEmpty" || op === "isNotEmpty") {
    // A checkbox is on or off, also where nobody has touched it.
    const isEmpty =
      p.type !== "checkbox" && empty(p.type === "relation" ? relatedOf(row, p, ctx) : v);
    return isEmpty === (op === "isEmpty");
  }
  const type = computed ? resultType(result, p, ctx) : p.type;
  const targets = comparands(p, type, op, value, ctx);
  if (targets.length === 0) return false;

  if (LIST.has(type)) {
    const items = (v ?? []) as string[];
    if (op === "contains" || op === "eq") return items.includes(String(targets[0]));
    return op === "in" && targets.some((t) => items.includes(String(t)));
  }
  if (type === "checkbox" && !computed) return op === "eq" && (v === true) === targets[0];
  if (DATES.has(type) && (!computed || COMPARES.has(op))) {
    const { withTime, to } = dayComparands(targets);
    const k = dateKey(withTime ? v : dateText(p.type, v, ctx.timeZone), withTime);
    return k !== null && compares(k, op, to);
  }
  if (v === null || v === undefined) return false;
  if (type === "number" || type === "uniqueId") {
    // A number property only matches numbers (a hand-written "12" in a file does not).
    if (typeof v !== "number") return false;
    if (COMPARES.has(op)) return compares(v, op, targets as number[]);
  }
  if (type === "list")
    return !ORDERS.has(op) && (v as unknown[]).some((x) => matchItem(x, op, targets));
  return computed ? matchItem(v, op, targets) : matchText(String(v), op, targets, foldsCase(type));
}

export function matchFilter(row: RowDoc, node: FilterNode, ctx: ViewContext): boolean {
  switch (node.type) {
    case "group": {
      if (node.combinator === "and") return node.children.every((c) => matchFilter(row, c, ctx));
      if (node.combinator === "or") {
        return node.children.length === 0 || node.children.some((c) => matchFilter(row, c, ctx));
      }
      return !node.children.some((c) => matchFilter(row, c, ctx));
    }
    case "condition": {
      const p = ctx.properties.find((x) => x.id === node.propertyId);
      // A condition on a deleted property is ignored, as Notion does.
      return p ? matchCondition(row, p, node.op, node.value, ctx) : true;
    }
    case "expression": {
      const e = parseCached(node.expression);
      // A statement Lydie cannot parse is ignored rather than hiding every row.
      if (!e) return true;
      try {
        return truthy(evaluate(e, rowScope(row, ctx)));
      } catch {
        return false;
      }
    }
  }
}

export type Rank = [number, Key];

// Between the titles or names of a sort key: below every character they hold, so the key compares
// title by title.
export const TITLE_SEPARATOR = "\u0001";

const optionIndex = (p: PropertyLike, name: unknown) => {
  const options = p.config.options ?? [];
  const i = options.findIndex((o) => o.name === name);
  return i === -1 ? options.length : i;
};

// [empty, key, as written]: empty values sort last in both directions, and the last tells apart what
// the key folds together.
export type SortRank = [...Rank, Key];

export function sortRank(row: RowDoc, p: PropertyLike, ctx: ViewContext): SortRank {
  const key = sortKey(row, p, ctx);
  if (key === null) return [1, 0, 0];
  return [0, DATES.has(p.type) ? key : foldKey(key), key];
}

function sortKey(row: RowDoc, p: PropertyLike, ctx: ViewContext): Key | null {
  if (isComputed(p.type)) {
    const v = computedValue(row, p, ctx);
    return empty(toJson(v)) ? null : keyOf(v);
  }
  const v = cellValue(row, p);
  if (p.type === "checkbox") return v === true ? 1 : 0;
  if (empty(v)) return null;
  switch (p.type) {
    case "select":
    case "status":
      return optionIndex(p, v);
    case "multiSelect":
      return (v as string[]).map((name) => optionIndex(p, name));
    case "relation": {
      const titles = relatedOf(row, p, ctx).map((d) => d.title);
      return titles.length > 0 ? titles.join(TITLE_SEPARATOR) : null;
    }
    case "person":
      return (v as string[]).map((id) => personName(id, ctx)).join(TITLE_SEPARATOR);
    case "createdBy":
    case "updatedBy":
      return personName(String(v), ctx);
    case "files":
      return (v as unknown[]).length;
    case "number":
    case "uniqueId":
      return typeof v === "number" ? v : null;
    default:
      return String(v);
  }
}

const personName = (id: string, ctx: ViewContext) => ctx.people?.get(id) ?? id;

// The day a date value starts on, or null when it starts with none: "2026", "now", February 30th.
export function validDay(value: string): string | null {
  const day = value.split("/")[0]!.slice(0, 10);
  if (!/^\d{4}-\d{2}-\d{2}$/.test(day)) return null;
  const d = new Date(`${day}T00:00:00Z`);
  // An engine either refuses a day its month does not have or moves it to the next month.
  return !Number.isNaN(d.getTime()) && d.toISOString().startsWith(day) ? day : null;
}

function weekStart(day: string): string {
  const d = new Date(`${day}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() - ((d.getUTCDay() + 6) % 7));
  return d.toISOString().slice(0, 10);
}

export function bucketOf(value: string, bucket: DateBucket): string | null {
  const day = validDay(value);
  if (day === null) return null;
  switch (bucket) {
    case "day":
      return day;
    case "week":
      return weekStart(day);
    case "year":
      return day.slice(0, 4);
    default:
      return day.slice(0, 7);
  }
}

// What is shown for a group whose key is an id: a live page's title, a known person's name.
function labelOf(p: PropertyLike, key: string, ctx: Pick<ViewContext, "related" | "people">) {
  if (p.type === "relation") return ctx.related.get(key)?.title;
  return PEOPLE.has(p.type) ? ctx.people?.get(key) : undefined;
}

export type GroupLabels = ReadonlyMap<GroupKey, string>;

// The labels of a view's groups: those `found` with its rows, and of the keys an explicit order
// lists, which may have none.
export function groupLabels(
  g: GroupBy,
  p: PropertyLike,
  found: GroupLabels,
  ctx: Pick<ViewContext, "related" | "people">,
): GroupLabels {
  const labels = new Map(found);
  for (const key of g.order ?? []) {
    const label = key === null || labels.has(key) ? undefined : labelOf(p, key, ctx);
    if (label !== undefined) labels.set(key, label);
  }
  return labels;
}

const isLink = (v: unknown): v is RelatedRow =>
  typeof v === "object" && v !== null && "id" in v && "title" in v;

// The group keys of a row (several for list values; [null] for no value). The labels of keys that
// are ids are added to `labels`.
export function groupKeys(
  row: RowDoc,
  g: GroupBy,
  p: PropertyLike,
  ctx: ViewContext,
  labels?: Map<GroupKey, string>,
): GroupKey[] {
  if (p.type === "relation") {
    const pages = relatedOf(row, p, ctx);
    for (const d of pages) labels?.set(d.id, d.title);
    return pages.length > 0 ? [...new Set(pages.map((d) => d.id))] : [null];
  }
  const value = readValue(row, p, ctx);
  const v = isLink(value) ? [value] : value;
  if (p.type === "checkbox") return [v === true ? "true" : "false"];
  if (empty(v)) return [null];
  if (Array.isArray(v)) {
    const keys = v.map((x) => {
      const key =
        typeof x === "object" && x ? (isLink(x) ? x.id : JSON.stringify(x)) : String(x as string);
      const label = isLink(x) ? x.title : labelOf(p, key, ctx);
      if (label !== undefined) labels?.set(key, label);
      return key;
    });
    return [...new Set(keys)];
  }
  if (DATES.has(p.type)) {
    const date = dateText(p.type, v, ctx.timeZone);
    return [typeof date === "string" ? bucketOf(date, g.dateBucket ?? "month") : null];
  }
  if (typeof v === "number") return [String(v)];
  if (typeof v === "object") return [JSON.stringify(v)];
  const key = String(v as string | boolean);
  const label = labelOf(p, key, ctx);
  if (label !== undefined) labels?.set(key, label);
  return [key];
}

// A group key that is a number as JSON writes it, which is what SQLite's json_valid tells too.
function keyNumber(key: string): number | null {
  try {
    const n: unknown = JSON.parse(key);
    return typeof n === "number" ? n : null;
  } catch {
    return null;
  }
}

// Order of a group key: [tier, key] with tier 0 for values, 1 for select values that are not an
// option and text in a number property, 2 for no value. Returns null for keys an explicit order
// hides.
export function groupRank(
  key: GroupKey,
  g: GroupBy,
  p: PropertyLike,
  labels?: GroupLabels,
): Rank | null {
  if (g.order) {
    const i = g.order.indexOf(key);
    return i === -1 ? null : [0, i];
  }
  if (key === null) return [2, 0];
  if (p.type === "select" || p.type === "status" || p.type === "multiSelect") {
    const i = optionIndex(p, key);
    return i === (p.config.options ?? []).length ? [1, key] : [0, i];
  }
  if (p.type === "checkbox") return [0, key === "true" ? 1 : 0];
  if (p.type === "number" || p.type === "uniqueId") {
    const n = keyNumber(key);
    return n === null ? [1, foldText(key)] : [0, n];
  }
  return [0, foldText(labels?.get(key) ?? key)];
}

type Ranked = { key: GroupKey; rank: Rank };

// Direction applies within a tier; an explicit order is never reversed. Keys of one rank ("Foo",
// "foo") are told apart by the key itself, so each group's rows stay together.
export function groupCmp(a: Ranked, b: Ranked, g: GroupBy | null): number {
  if (a.rank[0] !== b.rank[0]) return a.rank[0] - b.rank[0];
  const c = compareKeys(a.rank[1], b.rank[1]);
  if (c !== 0) return g && !g.order && g.direction === "desc" ? -c : c;
  return a.key === null || b.key === null ? 0 : compareText(a.key, b.key);
}

// Every group to show: those with rows plus, for select/status, the empty options (unless
// hideEmpty) and keys listed in an explicit order, but for pages that are gone.
export function allGroupKeys(
  g: GroupBy,
  p: PropertyLike,
  present: Iterable<GroupKey>,
  labels?: GroupLabels,
): GroupKey[] {
  const keys = new Set<GroupKey>(present);
  if (!g.hideEmpty) {
    if (g.order) {
      const gone = (k: GroupKey) =>
        p.type === "relation" && k !== null && labels !== undefined && !labels.has(k);
      for (const k of g.order) if (!gone(k)) keys.add(k);
    } else if (p.type === "select" || p.type === "status" || p.type === "multiSelect") {
      for (const o of p.config.options ?? []) keys.add(o.name);
    } else if (p.type === "checkbox") {
      keys.add("false");
      keys.add("true");
    }
  }
  return [...keys]
    .map((key) => ({ key, rank: groupRank(key, g, p, labels) }))
    .filter((x): x is Ranked => x.rank !== null)
    .sort((a, b) => groupCmp(a, b, g))
    .map((x) => x.key);
}

// Rows stored before there were templates say nothing of them, and the server gives them as stored.
export const templatesOf = (config: { templateIds?: readonly string[] }): readonly string[] =>
  config.templateIds ?? [];

// `database.templateIds`: row templates, left out of every view (rows, counts, groups) (LYD-209).
// `aggregates`: compute the view's summaries (`config.summaries`) too.
export type ViewSpec = {
  config: ViewConfig;
  database?: (Pick<DatabaseConfig, "filter"> & { templateIds?: readonly string[] }) | null;
  aggregates?: boolean;
};

// A page's value as a summary reads it: what it stores, a relation's live pages, or the document's column.
function summaryInput(row: RowDoc, p: PropertyLike, ctx: ViewContext): unknown {
  switch (p.type) {
    case "relation":
      return relatedOf(row, p, ctx).map((d) => d.id);
    case "title":
      return row.title;
    case "createdTime":
      return row.createdAt;
    case "updatedTime":
      return row.updatedAt;
    case "createdBy":
      return row.createdBy ?? null;
    case "updatedBy":
      return row.updatedBy ?? null;
    case "button":
      return null;
    default:
      return ownValue(row.properties, p.key) ?? null;
  }
}

// The summaries of `config.summaries` an engine computes (`engineSummarizes`), with their property.
export function viewSummaries(
  config: ViewConfig,
  properties: readonly PropertyLike[],
): { property: PropertyLike; name: string }[] {
  return Object.entries(config.summaries).flatMap(([id, name]) => {
    const property = properties.find((p) => p.id === id);
    return property && engineSummarizes(name, property.type) ? [{ property, name }] : [];
  });
}

function summariesOver(
  wanted: readonly { property: PropertyLike; name: string }[],
  rows: readonly RowDoc[],
  ctx: ViewContext,
): ViewSummaries {
  const out: ViewSummaries = {};
  for (const { property, name } of wanted) {
    const value = summaryValue(
      name,
      property.type,
      rows.map((row) => summaryInput(row, property, ctx)),
    );
    if (value !== undefined) out[property.id] = value;
  }
  return out;
}

type Entry = { row: RowDoc; g: GroupKey; sg: GroupKey };

// A view before anyone looks at a part of it: every place in it in order, its groups and its summaries.
export type ArrangedView = Pick<ViewResult, "total" | "groups" | "summaries"> & {
  places: readonly { row: RowDoc; g: GroupKey; sg: GroupKey }[];
};

export function runView(
  rows: readonly RowDoc[],
  spec: ViewSpec,
  window: ViewWindow,
  ctx: ViewContext,
): ViewResult {
  const { places, total, ...whole } = arrangeView(rows, spec, ctx);
  const { config } = spec;
  let selected = placesIn(places, window);
  if (window.range) {
    const id = window.range.propertyId ?? config.layout.calendarPropertyId;
    const rp = ctx.properties.find((p) => p.id === id);
    const { start, end } = window.range;
    selected = rp
      ? selected.filter((e) => {
          const v = dateText(rp.type, cellValue(e.row, rp), ctx.timeZone);
          if (typeof v !== "string" || v === "") return false;
          const [from, to] = v.split("/");
          const s = from!.slice(0, 10);
          const t = (to ?? from!).slice(0, 10);
          return s < end && t >= start;
        })
      : [];
  }
  const page = selected.slice(window.offset, window.offset + window.limit);
  return {
    total,
    offset: window.offset,
    rows: page.map((e) => toViewRow(e.row, e.g, e.sg, ctx)),
    ...whole,
  };
}

// Those of the window's group.
export function placesIn<T extends { g: GroupKey; sg: GroupKey }>(
  places: readonly T[],
  { group, subGroup }: Pick<ViewWindow, "group" | "subGroup">,
): readonly T[] {
  if (group === undefined && subGroup === undefined) return places;
  return places.filter(
    (e) => (group === undefined || e.g === group) && (subGroup === undefined || e.sg === subGroup),
  );
}

export function arrangeView(
  rows: readonly RowDoc[],
  spec: ViewSpec,
  ctx: ViewContext,
): ArrangedView {
  const { config } = spec;
  const prop = (id: string | undefined) => ctx.properties.find((p) => p.id === id);
  const filters = [spec.database?.filter, config.filter].flatMap(
    (f) => (f && completeFilter(f)) || [],
  );
  const templates = new Set(spec.database?.templateIds ?? []);
  let matching = rows.filter(
    (row) => !templates.has(row.id) && filters.every((f) => matchFilter(row, f, ctx)),
  );

  const gp = config.groupBy ? prop(config.groupBy.propertyId) : undefined;
  const sgp = config.subGroupBy ? prop(config.subGroupBy.propertyId) : undefined;
  const sorts = config.sorts.flatMap((s) => {
    const p = prop(s.propertyId);
    return p ? [{ p, desc: s.direction === "desc" }] : [];
  });

  // Sort ranks are computed once per row.
  const ranks = new Map<string, SortRank[]>();
  for (const row of matching)
    ranks.set(
      row.id,
      sorts.map((s) => sortRank(row, s.p, ctx)),
    );
  const byRow = (a: RowDoc, b: RowDoc) => {
    const ra = ranks.get(a.id)!;
    const rb = ranks.get(b.id)!;
    for (let i = 0; i < sorts.length; i++) {
      const x = ra[i]!;
      const y = rb[i]!;
      if (x[0] !== y[0]) return x[0] - y[0];
      const c = compareKeys(x[1], y[1]);
      if (c !== 0) return sorts[i]!.desc ? -c : c;
      const written = compareKeys(x[2], y[2]);
      if (written !== 0) return written;
    }
    return a.sortKey < b.sortKey
      ? -1
      : a.sortKey > b.sortKey
        ? 1
        : a.id < b.id
          ? -1
          : a.id > b.id
            ? 1
            : 0;
  };

  const labels = new Map<GroupKey, string>();
  const subLabels = new Map<GroupKey, string>();
  let entries: (Entry & { gr: Rank; sgr: Rank })[] = [];
  for (const row of matching) {
    const gs = gp && config.groupBy ? groupKeys(row, config.groupBy, gp, ctx, labels) : [null];
    const sgs =
      sgp && config.subGroupBy ? groupKeys(row, config.subGroupBy, sgp, ctx, subLabels) : [null];
    for (const g of gs) {
      const gr = gp && config.groupBy ? groupRank(g, config.groupBy, gp, labels) : ([0, 0] as Rank);
      if (!gr) continue;
      for (const sg of sgs) {
        const sgr =
          sgp && config.subGroupBy
            ? groupRank(sg, config.subGroupBy, sgp, subLabels)
            : ([0, 0] as Rank);
        if (!sgr) continue;
        entries.push({ row, g, sg, gr, sgr });
      }
    }
  }
  entries.sort(
    (a, b) =>
      groupCmp({ key: a.sg, rank: a.sgr }, { key: b.sg, rank: b.sgr }, config.subGroupBy) ||
      groupCmp({ key: a.g, rank: a.gr }, { key: b.g, rank: b.gr }, config.groupBy) ||
      byRow(a.row, b.row),
  );
  if (config.limit !== null) entries = entries.slice(0, config.limit);
  matching = [];

  // Group headers with counts and start positions.
  const counts = new Map<string, number>();
  for (const e of entries)
    counts.set(countKey(e.sg, e.g), (counts.get(countKey(e.sg, e.g)) ?? 0) + 1);
  const groups = groupList(config, gp, sgp, counts, { labels, subLabels, ctx });

  const result: ArrangedView = { total: entries.length, groups, places: entries };
  const wanted = spec.aggregates ? viewSummaries(config, ctx.properties) : [];
  if (wanted.length === 0) return result;
  const pages = new Map(entries.map((e) => [e.row.id, e.row]));
  result.summaries = summariesOver(wanted, [...pages.values()], ctx);
  if (gp && !sgp) {
    result.groups = groups.map((group) => ({
      ...group,
      summaries: summariesOver(
        wanted,
        entries.filter((e) => e.g === group.key).map((e) => e.row),
        ctx,
      ),
    }));
  }
  return result;
}

export const countKey = (sg: GroupKey, g: GroupKey) => JSON.stringify([sg, g]);

// The group headers of a view: every group to show, in order, with its row count and the
// position of its first row. `counts` is keyed by countKey(subGroup, group). `shown`: the labels
// found with the rows; without it groups have none and go by their key.
export function groupList(
  config: ViewConfig,
  gp: PropertyLike | undefined,
  sgp: PropertyLike | undefined,
  counts: ReadonlyMap<string, number>,
  shown?: {
    labels: GroupLabels;
    subLabels: GroupLabels;
    ctx: Pick<ViewContext, "related" | "people">;
  },
): ViewGroup[] {
  const groups: ViewGroup[] = [];
  if (!gp || !config.groupBy) return groups;
  const labels = shown && groupLabels(config.groupBy, gp, shown.labels, shown.ctx);
  const subLabels =
    shown &&
    sgp &&
    config.subGroupBy &&
    groupLabels(config.subGroupBy, sgp, shown.subLabels, shown.ctx);
  const present = [...counts.keys()].map((k) => JSON.parse(k) as [GroupKey, GroupKey]);
  const gKeys = allGroupKeys(
    config.groupBy,
    gp,
    present.map(([, g]) => g),
    labels,
  );
  const sgKeys =
    sgp && config.subGroupBy
      ? allGroupKeys(
          config.subGroupBy,
          sgp,
          present.map(([sg]) => sg),
          subLabels || undefined,
        )
      : [null];
  let start = 0;
  for (const sg of sgKeys) {
    for (const g of gKeys) {
      const count = counts.get(countKey(sg, g)) ?? 0;
      if (count === 0 && config.groupBy.hideEmpty) continue;
      const label = labels?.get(g);
      const subLabel = subLabels ? subLabels.get(sg) : undefined;
      groups.push({
        key: g,
        subKey: sg,
        ...(label === undefined ? {} : { label }),
        ...(subLabel === undefined ? {} : { subLabel }),
        count,
        start,
      });
      start += count;
    }
  }
  return groups;
}

export function toViewRow(
  row: RowDoc,
  group: GroupKey,
  subGroup: GroupKey,
  ctx: ViewContext,
): ViewRow {
  return {
    id: row.id,
    title: row.title,
    sortKey: row.sortKey,
    properties: row.properties,
    createdAt: row.createdAt,
    updatedAt: row.updatedAt,
    createdBy: row.createdBy ?? null,
    updatedBy: row.updatedBy ?? null,
    group,
    subGroup,
    computed: computeCells(row, ctx),
  };
}

// How the SQL engines compute a rollup, or null when only `rollupValue` can. Both SQL engines
// compile from this, so they agree on what they take.
// - source: what the target reads as. "list" (items, all text), "checkbox", "column" (a document
//   column: text, never a number), "scalar" (a stored value: text, number, or a hand-edited
//   boolean that reads as 1/0), "count" (no target: the count of related rows), or "none" (no
//   relation or target: the value is always null).
// - result: "number" (a number or null) or "text" (a string or null).
export type RollupPlan = {
  relation: PropertyLike;
  target: PropertyLike | null;
  fn: NonNullable<PropertyLike["config"]["rollup"]>["function"];
  source: "list" | "checkbox" | "column" | "scalar" | "count" | "none";
  result: "number" | "text";
};

const COLUMN_TYPES = new Set(["title", "createdTime", "updatedTime", "createdBy", "updatedBy"]);
const COUNTS = new Set([
  "count",
  "countValues",
  "countUnique",
  "countEmpty",
  "countNotEmpty",
  "percentEmpty",
  "percentNotEmpty",
  "sum",
  "average",
  "min",
  "max",
  "range",
  "checked",
  "unchecked",
  "percentChecked",
  "percentUnchecked",
]);

export function rollupPlan(
  p: PropertyLike,
  ctx: Pick<ViewContext, "properties" | "targets" | "schemas">,
): RollupPlan | null {
  const config = p.config.rollup;
  if (p.type !== "rollup") return null;
  const none = (fn: RollupPlan["fn"]): RollupPlan => ({
    relation: p,
    target: null,
    fn,
    source: "none",
    result: "number",
  });
  if (!config) return none("count");
  let fn = config.function;
  const relation = ctx.properties.find((x) => x.id === config.relationPropertyId);
  if (!relation) return none(fn);
  // A relation stored in another type of property: rare, and not worth a second compiler.
  if (relation.type !== "relation") return null;
  if (fn === "count") return { relation, target: null, fn, source: "count", result: "number" };
  const { target } = rollupTarget(relation, config.targetPropertyId, ctx);
  if (!target) return { relation, target: null, fn, source: "none", result: "number" };
  // A button has no value; JavaScript reads it as empty.
  if (isComputed(target.type) || target.type === "button") return null;
  // Its values are the live pages, one hop further.
  if (target.type === "relation") return null;
  if (DATES.has(target.type)) {
    if (fn === "min") fn = "earliest";
    else if (fn === "max") fn = "latest";
  }
  const source = LIST.has(target.type)
    ? "list"
    : target.type === "checkbox"
      ? "checkbox"
      : COLUMN_TYPES.has(target.type)
        ? "column"
        : "scalar";
  if (fn === "earliest" || fn === "latest") {
    // Only where every value is text: a stored scalar may hold numbers, which these return as
    // numbers, and checkboxes give booleans.
    return source === "list" || source === "column"
      ? { relation, target, fn, source, result: "text" }
      : null;
  }
  // A range of dates counts days between parsed dates: JavaScript's date parsing only.
  if (fn === "range" && DATES.has(target.type)) return null;
  if (!COUNTS.has(fn)) return null;
  return { relation, target, fn, source, result: "number" };
}

// Operators a compiled rollup condition takes. A number value under contains, startsWith or
// endsWith compares its text, which SQL spells differently ("5.0"): JavaScript only.
const NUMBER_OPS = new Set(["eq", "neq", "lt", "lte", "gt", "gte", "between", "in", "notIn"]);
const TEXT_OPS = new Set([...NUMBER_OPS, "contains", "notContains", "startsWith", "endsWith"]);
const EMPTY_OPS = new Set(["isEmpty", "isNotEmpty"]);

// Grouping spells a number as its key (String(n)). SQL spells integers the same way, but not
// every fraction (SQLite's printf is not correctly rounded at 17 digits): group by integer
// results and text only.
const INTEGERS = new Set([
  "count",
  "countValues",
  "countUnique",
  "countEmpty",
  "countNotEmpty",
  "checked",
  "unchecked",
]);

export function canCompileGroup(plan: RollupPlan): boolean {
  return plan.source === "none" || plan.result === "text" || INTEGERS.has(plan.fn);
}

export function canCompileCondition(plan: RollupPlan, op: string): boolean {
  if (EMPTY_OPS.has(op)) return true;
  if (plan.source === "none") return true;
  return plan.result === "number" ? NUMBER_OPS.has(op) : TEXT_OPS.has(op);
}

// Whether a view filters, sorts or groups by something SQL cannot evaluate: a formula, a rollup
// without a plan (or a condition its plan cannot take), or a raw Bases expression. The SQL
// engines then fall back to `runView` over every row.
export function needsEvaluation(
  spec: ViewSpec,
  properties: readonly PropertyLike[],
  lookup: Pick<ViewContext, "targets" | "schemas"> = { targets: new Map() },
): boolean {
  const ctx = { ...lookup, properties };
  const byId = new Map(properties.map((p) => [p.id, p]));
  const compiles = (id: string, use: "sort" | "group" | { op: string }) => {
    const p = byId.get(id);
    // A button has no value: views are not meant to use one, and SQL never sees it.
    if (p?.type === "button") return false;
    if (!p || !isComputed(p.type)) return true;
    const plan = rollupPlan(p, ctx);
    if (!plan) return false;
    if (use === "sort") return true;
    return use === "group" ? canCompileGroup(plan) : canCompileCondition(plan, use.op);
  };
  const inFilter = (n: FilterNode | null | undefined): boolean => {
    if (!n) return false;
    if (n.type === "group") return n.children.some(inFilter);
    if (n.type === "expression") return true;
    return !compiles(n.propertyId, { op: n.op });
  };
  const c = spec.config;
  return (
    inFilter(spec.database?.filter) ||
    inFilter(c.filter) ||
    c.sorts.some((s) => !compiles(s.propertyId, "sort")) ||
    (!!c.groupBy && !compiles(c.groupBy.propertyId, "group")) ||
    (!!c.subGroupBy && !compiles(c.subGroupBy.propertyId, "group"))
  );
}

export { DateValue, isEmptyValue };
