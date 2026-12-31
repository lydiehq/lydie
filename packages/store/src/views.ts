// Database views in SQL. Compiles a view (filter tree, sorts, grouping, window) into one statement
// over `doc_props` (documents with JSONB properties, see derived.ts), with the semantics of
// @lydie/runtime's JavaScript engine (`runView`); parity.test.ts checks they agree.
//
// What runs where:
// - SQL: filters, sorts, grouping (incl. exploding list values), group counts, the window,
//   calendar ranges and the view's summaries (over the view and per group, see `summaryColumns`),
//   for every stored type and the document columns; and filters, sorts and
//   groups by rollups that @lydie/runtime's `rollupPlan` admits (LYD-486): a rollup of a stored
//   property or a document column, with a counting, numeric (sum, average, min, max, range of
//   numbers) or checkbox function, or earliest/latest of a list or a column. Each is one
//   correlated subquery per row (the `ru` CTE, computed once). Grouping takes the integer and
//   text ones only (`canCompileGroup`: SQL cannot spell every fraction as String() does).
// - JavaScript, over the window only: relation titles, rollups and formulas, after one batched
//   read per hop of the related rows (`queryRelated`, never one query per row).
// - JavaScript over all rows (`needsEvaluation`): views that filter, sort or group by a formula,
//   by a rollup of a formula or rollup (LYD-487), by median/showOriginal/showUnique, by the
//   earliest/latest of a stored value or a date range, by a number rollup's text (contains,
//   startsWith, endsWith), or use a raw Bases expression filter. Measured in the bench.
// One known difference: SQLite (3.43+) adds with compensation, so a sum or average of fractions
// can differ from JavaScript's in the last bit, which only matters for an exact comparison.
import { FOLDED_LETTERS, foldText, summaryValue, zoneOffsets } from "@lydie/contract";
import type {
  DatabaseProperty,
  FilterNode,
  FilterValue,
  GroupBy,
  GroupKey,
  ViewResult,
  ViewRow,
  ViewSummaries,
} from "@lydie/contract";
import { completeFilter, isInstantType } from "@lydie/contract/collection";
import {
  arrangeView,
  comparands,
  countKey,
  dayComparands,
  foldsCase,
  groupList,
  needsEvaluation,
  PEOPLE,
  placesIn,
  queryContext,
  queryRelated,
  rollupPlan,
  runView,
  schemaMap,
  TITLE_SEPARATOR,
  toViewRow,
  viewSummaries,
} from "@lydie/runtime";
import type {
  PersonName,
  PropertyLike,
  RollupPlan,
  RowDoc,
  ViewContext,
  ViewQuery,
} from "@lydie/runtime";

import { arrangedView, docVersions } from "./arranged.ts";
import type { DocVersions, KeptViews, Read } from "./arranged.ts";
import { keyPath } from "./rows.ts";

type Row = Record<string, unknown>;

// A piece of SQL and its positional parameters.
type Frag = { s: string; p: unknown[] };
type Part = Frag | string | number | boolean | null;
const isFrag = (x: unknown): x is Frag =>
  typeof x === "object" && x !== null && "s" in x && "p" in x;

// sql`a = ${value}`: values become parameters, fragments are spliced in.
function sql(strings: TemplateStringsArray, ...parts: Part[]): Frag {
  let s = strings[0]!;
  const p: unknown[] = [];
  parts.forEach((part, i) => {
    if (isFrag(part)) {
      s += part.s;
      p.push(...part.p);
    } else {
      s += "?";
      p.push(part);
    }
    s += strings[i + 1]!;
  });
  return { s, p };
}
const raw = (s: string): Frag => ({ s, p: [] });
function join(parts: readonly Frag[], sep: string): Frag {
  return { s: parts.map((x) => x.s).join(sep), p: parts.flatMap((x) => x.p) };
}

const literal = (s: string) => `'${s.replaceAll("'", "''")}'`;
// The commonest first: ltrim() looks through them for every character.
const ASCII = literal(
  [
    ..." etaoinsrhldcumfpgwybvkxjqz",
    ...Array.from({ length: 95 }, (_, i) => String.fromCharCode(32 + i)).filter(
      (c) => !/[ a-z]/.test(c),
    ),
  ].join(""),
);
const FOLD_FROM = literal([...FOLDED_LETTERS.keys()].join(""));
const FOLD_TO = literal([...FOLDED_LETTERS.values()].map((to) => to.padEnd(2)).join(""));

// `foldText` in SQL. ASCII text is only lower()ed. In other text each kind of character past ASCII is
// looked up once, where the rest of the text begins with it: a replace() per letter of the table
// takes four times as long.
export function fold(x: Frag): Frag {
  const c = "substr(rest, 1, 1)";
  const at = `instr(${FOLD_FROM}, ${c})`;
  const to = `CASE ${at} WHEN 0 THEN ${c} ELSE rtrim(substr(${FOLD_TO}, 2 * ${at} - 1, 2)) END`;
  return sql`(CASE WHEN length(CAST(${x} AS BLOB)) > length(${x}) THEN (
    WITH RECURSIVE folding(done, rest) AS (
      SELECT lower(${x}), ltrim(lower(${x}), ${raw(ASCII)})
      UNION ALL
      SELECT replace(done, ${raw(c)}, ${raw(to)}), ltrim(replace(rest, ${raw(c)}, ''), ${raw(ASCII)})
      FROM folding WHERE rest <> '')
    SELECT done FROM folding WHERE rest = '') ELSE lower(${x}) END)`;
}

const LIST = new Set(["multiSelect", "person", "files", "relation"]);
const DATES = new Set(["date", "createdTime", "updatedTime"]);
const COLUMNS: Record<string, string> = {
  title: "d.title",
  createdTime: "d.created_at",
  updatedTime: "d.updated_at",
  createdBy: "d.created_by",
  updatedBy: "d.updated_by",
};

// The scalar value of a property (stored or column), as SQLite reads it.
function value(p: DatabaseProperty): Frag {
  const column = COLUMNS[p.type];
  if (column) return raw(column);
  // An option is a name, also where a file has it as a number (cellValue).
  if (p.type === "select" || p.type === "status") return jsText("d", p.key);
  return sql`(d.props ->> ${keyPath(p.key)})`;
}

// A stored value as the text JavaScript's String() gives it; NULL for none. `->` keeps a number as
// JSON.stringify wrote it, and CAST does not. Booleans are 1/0, lists and objects their JSON.
function jsText(doc: string, key: string): Frag {
  const at = sql`${raw(doc)}.props, ${keyPath(key)}`;
  return sql`(CASE json_type(${at}) WHEN 'text' THEN ${raw(doc)}.props ->> ${keyPath(key)}
    WHEN 'true' THEN '1' WHEN 'false' THEN '0' WHEN 'null' THEN NULL
    ELSE ${raw(doc)}.props -> ${keyPath(key)} END)`;
}

// The items of a list property as json_each rows `alias`, as cellValue has them: a value that is
// no list is one item, also an object, whose values json_each would give. Its `type` is 'null' for
// what is no item; an item's text is `itemText(alias, doc)`.
function listItems(doc: string, key: string, alias: string): Frag {
  const path = keyPath(key);
  const props = raw(`${doc}.props`);
  return sql`json_each(CASE WHEN json_type(${props}, ${path}) IS 'object'
    THEN json_set(${props}, ${path}, json_array(json(${props} -> ${path}))) ELSE ${props} END,
    ${path}) AS ${raw(alias)}`;
}
const itemText = (alias: string, doc: string) =>
  raw(
    `(CASE ${alias}.type WHEN 'text' THEN ${alias}.value WHEN 'true' THEN '1' WHEN 'false' THEN '0' ` +
      `WHEN 'object' THEN ${alias}.value WHEN 'array' THEN ${alias}.value ` +
      `ELSE ${doc}.props -> ${alias}.fullkey END)`,
  );

// The day a date's start is, or NULL when it is none (validDay): date() makes days of "now", a year
// or a time, and moves February 30th into March.
const validDay = (day: Frag) =>
  sql`(SELECT CASE WHEN x GLOB '[0-9][0-9][0-9][0-9]-[0-9][0-9]-[0-9][0-9]' AND date(x) = x
    THEN x END FROM (SELECT ${day} AS x))`;

// The items of a list property of `d`, their `value` as text, in a query of their own.
const items = (p: DatabaseProperty) =>
  sql`(SELECT it.key AS key, it.type AS type, ${itemText("it", "d")} AS value
    FROM ${listItems("d", p.key, "it")} WHERE it.type <> 'null')`;
const text = (p: DatabaseProperty): Frag => {
  const column = COLUMNS[p.type];
  return column ? raw(column) : jsText("d", p.key);
};
const digits = (p: DatabaseProperty) => jsText("d", p.key);
const isTrue = (p: DatabaseProperty) => sql`(json_type(d.props, ${keyPath(p.key)}) IS 'true')`;

// The live pages a relation lists, as `r`, with their place in it (`ri.key`).
const pages = (p: PropertyLike) => sql`${listItems("d", p.key, "ri")}
    JOIN doc_props r ON r.id = ri.value AND r.deleted_at IS NULL
      AND r.workspace_id = d.workspace_id`;

function emptiness(p: DatabaseProperty, v: Frag = value(p)): Frag {
  if (p.type === "relation") return sql`(NOT EXISTS (SELECT 1 FROM ${pages(p)}))`;
  if (LIST.has(p.type)) return sql`(NOT EXISTS (SELECT 1 FROM ${items(p)}))`;
  if (p.type === "checkbox") return raw("0");
  return sql`(${v} IS NULL OR ${v} = '')`;
}

// The day of an instant in a zone, as `dateText` has it: SQLite adds a fixed offset only, so the
// zone's changes of offset are written out, newest first. Synced timestamps may have a space for
// the "T".
function instantDay(v: Frag, timeZone: string): Frag {
  const [first, ...changes] = zoneOffsets(timeZone);
  const add = ({ seconds }: { seconds: number }) => `'${seconds < 0 ? "" : "+"}${seconds} seconds'`;
  const cases = [...changes]
    .reverse()
    .map((c) =>
      raw(
        `WHEN replace(${v.s}, 'T', ' ') >= '${c.from!.slice(0, 19).replace("T", " ")}' THEN ${add(c)}`,
      ),
    );
  const offset = cases.length
    ? sql`(CASE ${join(cases, " ")} ELSE ${raw(add(first!))} END)`
    : raw(add(first!));
  return sql`coalesce(date(${v}, ${offset}), NULLIF(substr(${v}, 1, 10), ''))`;
}

// The start of a date, cut to the day unless it is compared with a time.
function startOf(v: Frag, withTime: boolean): Frag {
  const start = sql`substr(${v}, 1, instr(${v} || '/', '/') - 1)`;
  const cut = withTime ? start : sql`substr(${start}, 1, 10)`;
  return sql`(CASE WHEN typeof(${v}) = 'text' AND ${v} <> '' THEN ${cut} END)`;
}

// A date cell's comparable key.
function dateKey(p: DatabaseProperty, withTime: boolean, timeZone: string | undefined): Frag {
  const v = value(p);
  return !withTime && timeZone && isInstantType(p.type)
    ? instantDay(v, timeZone)
    : startOf(v, withTime);
}

// A rollup the view filters, sorts or groups by: its plan (runtime's rollupPlan) and the column of
// the `ru` CTE that holds its value for each row.
type Rollup = { plan: RollupPlan; v: Frag };

type Ctx = Pick<ViewContext, "me" | "now" | "today" | "timeZone"> & {
  rollups?: ReadonlyMap<string, Rollup>;
};

// The value of a rollup for the row `d`, as rollupValue computes it, in one correlated subquery
// over the relation's ids joined to the live documents they name (ids that name no live
// document are skipped; an id listed twice counts twice). A number or NULL, or text or NULL for
// earliest/latest.
function rollupValueSql(plan: RollupPlan): Frag {
  if (plan.source === "none") return raw("NULL");
  const from = pages(plan.relation);
  // As `first` in runtime's view.ts: in the order of a sort, values it ties by their text.
  const pick = (k: Frag, more: Frag) => {
    const dir = raw(fn === "latest" ? " DESC" : "");
    return sql`(SELECT ${k} AS picked FROM ${from} ${more} AND picked IS NOT NULL
      ORDER BY ${fold(raw("picked"))}${dir}, picked${dir} LIMIT 1)`;
  };
  const agg = (e: Frag) => sql`(SELECT ${e} FROM ${from})`;
  const ratio = (k: Frag) =>
    agg(sql`(CASE WHEN count(*) = 0 THEN NULL ELSE CAST(${k} AS REAL) / count(*) END)`);
  const t = plan.target;
  const fn = plan.fn;
  if (plan.source === "count" || !t) return agg(raw("count(*)"));
  const tp = keyPath(t.key);
  if (plan.source === "list") {
    const each = sql`${listItems("r", t.key, "it")} WHERE it.type <> 'null'`;
    const n = sql`(SELECT count(*) FROM ${each})`;
    const overItems = (e: Frag) => sql`(SELECT ${e} FROM ${from} JOIN ${each})`;
    switch (fn) {
      case "countValues":
        return agg(sql`coalesce(sum(${n}), 0)`);
      case "countUnique":
        return overItems(sql`count(DISTINCT ${itemText("it", "r")})`);
      case "countEmpty":
        return agg(sql`count(CASE WHEN ${n} = 0 THEN 1 END)`);
      case "countNotEmpty":
        return agg(sql`count(CASE WHEN ${n} > 0 THEN 1 END)`);
      case "percentEmpty":
        return ratio(sql`count(CASE WHEN ${n} = 0 THEN 1 END)`);
      case "percentNotEmpty":
        return ratio(sql`count(CASE WHEN ${n} > 0 THEN 1 END)`);
      case "earliest":
      case "latest":
        return pick(itemText("it", "r"), sql`JOIN ${each}`);
    }
  } else if (plan.source === "checkbox") {
    // cellValue: no stored value is null (empty, not a value); any other is `=== true`.
    const on = sql`(json_type(r.props, ${tp}) IS 'true')`;
    const set = sql`(coalesce(json_type(r.props, ${tp}), 'null') <> 'null')`;
    switch (fn) {
      case "countValues":
      case "countNotEmpty":
        return agg(sql`count(CASE WHEN ${set} THEN 1 END)`);
      case "countUnique":
        return agg(sql`count(DISTINCT CASE WHEN ${set} THEN ${on} END)`);
      case "countEmpty":
        return agg(sql`count(CASE WHEN NOT ${set} THEN 1 END)`);
      case "percentEmpty":
        return ratio(sql`count(CASE WHEN NOT ${set} THEN 1 END)`);
      case "percentNotEmpty":
        return ratio(sql`count(CASE WHEN ${set} THEN 1 END)`);
      case "checked":
        return agg(sql`count(CASE WHEN ${on} THEN 1 END)`);
      case "unchecked":
        return agg(sql`count(CASE WHEN NOT ${on} THEN 1 END)`);
      case "percentChecked":
        return ratio(sql`count(CASE WHEN ${on} THEN 1 END)`);
      case "percentUnchecked":
        return ratio(sql`count(CASE WHEN NOT ${on} THEN 1 END)`);
    }
  } else {
    // A stored scalar reads like cellValue: `->>` gives booleans as 1/0 and lists or objects as
    // JSON text. A document column is text.
    const column = plan.source === "column" ? COLUMNS[t.type]!.replace("d.", "r.") : null;
    const option = t.type === "select" || t.type === "status";
    const v = column ? raw(column) : option ? jsText("r", t.key) : sql`(r.props ->> ${tp})`;
    const type = sql`json_type(r.props, ${tp})`;
    const numeric =
      column || option ? raw("0") : sql`${type} IN ('integer', 'real', 'true', 'false')`;
    const filled = sql`(${v} IS NOT NULL AND ${v} <> '')`;
    const num = sql`(CASE WHEN ${numeric} THEN ${v} END)`;
    switch (fn) {
      case "countValues":
      case "countNotEmpty":
        return agg(sql`count(CASE WHEN ${filled} THEN 1 END)`);
      case "countUnique":
        return agg(sql`count(DISTINCT NULLIF(${v}, ''))`);
      case "countEmpty":
        return agg(sql`count(CASE WHEN NOT ${filled} THEN 1 END)`);
      case "percentEmpty":
        return ratio(sql`count(CASE WHEN NOT ${filled} THEN 1 END)`);
      case "percentNotEmpty":
        return ratio(sql`count(CASE WHEN ${filled} THEN 1 END)`);
      case "sum":
        return column ? raw("0") : agg(sql`total(${num})`);
      case "average":
        return column ? raw("NULL") : agg(sql`avg(${num})`);
      case "min":
        return column ? raw("NULL") : agg(sql`min(${num})`);
      case "max":
        return column ? raw("NULL") : agg(sql`max(${num})`);
      case "range":
        return column ? raw("NULL") : agg(sql`max(${num}) - min(${num})`);
      case "earliest":
      case "latest":
        return pick(sql`NULLIF(${v}, '')`, raw("WHERE 1"));
    }
  }
  // Functions with no value for this kind of target (sum of a list is 0, its average null).
  switch (fn) {
    case "sum":
    case "checked":
      return raw("0");
    case "unchecked":
      return agg(raw("count(*)"));
    case "percentChecked":
      return ratio(raw("0"));
    case "percentUnchecked":
      return ratio(raw("count(*)"));
    default:
      return raw("NULL");
  }
}

// A condition on a rollup, as matchCondition reads a rollup's value (a number or text).
function rollupCondition(
  { plan, v }: Rollup,
  op: string,
  filterValue: FilterValue | undefined,
  ctx: Ctx,
): Frag {
  const not = (inner: Frag) => sql`(NOT coalesce(${inner}, 0))`;
  const text = plan.result === "text";
  const empty = text ? sql`(${v} IS NULL OR ${v} = '')` : sql`(${v} IS NULL)`;
  if (op === "isEmpty") return empty;
  if (op === "isNotEmpty") return sql`(NOT ${empty})`;
  if (op === "neq") return not(rollupCondition({ plan, v }, "eq", filterValue, ctx));
  if (op === "notContains") return not(rollupCondition({ plan, v }, "contains", filterValue, ctx));
  if (op === "notIn") return not(rollupCondition({ plan, v }, "in", filterValue, ctx));
  if (plan.source === "none") return raw("0");
  // As resultType: text is a date where the rollup reads one.
  const type = !text ? "number" : plan.target && DATES.has(plan.target.type) ? "date" : "text";
  const targets = comparands(plan.relation, type, op, filterValue, ctx);
  if (targets.length === 0) return raw("0");
  if (type === "number") return compared(v, op, targets) ?? raw("0");
  if (type === "date") {
    const { withTime, to } = dayComparands(targets);
    const by = compared(startOf(v, withTime), op, to);
    if (by) return by;
  }
  return sql`(${v} IS NOT NULL AND ${textCondition(v, op, targets, true)})`;
}

// A value against what a condition compares with, in order; null for an operator on its text.
function compared(v: Frag, op: string, targets: readonly (string | number | boolean)[]) {
  const [first, second] = targets;
  const cmp = { eq: "=", lt: "<", lte: "<=", gt: ">", gte: ">=" }[op as "eq"];
  if (cmp) return sql`(${v} ${raw(cmp)} ${first!})`;
  if (op === "between") return sql`(${v} >= ${first!} AND ${v} <= ${second!})`;
  return op === "in" ? sql`(${v} IN (${listed(targets)}))` : null;
}

const listed = (values: readonly (string | number | boolean)[]) =>
  join(
    values.map((x) => sql`${x}`),
    ", ",
  );

function rollupSortKey({ plan, v }: Rollup): SortKey {
  if (plan.result === "text") {
    return [sql`(${v} IS NULL OR ${v} = '')`, ...textKey(v)];
  }
  return [sql`(${v} IS NULL)`, v];
}

// A rollup's group key: the integer's text, or the text (canCompileGroup admits no other).
const rollupGroupKey = ({ plan, v }: Rollup): Frag =>
  plan.result === "text" ? sql`NULLIF(${v}, '')` : sql`CAST(${v} AS TEXT)`;

function condition(
  p: DatabaseProperty,
  op: string,
  filterValue: FilterValue | undefined,
  ctx: Ctx,
): Frag {
  const rollup = ctx.rollups?.get(p.id);
  if (rollup) return rollupCondition(rollup, op, filterValue, ctx);
  const not = (inner: Frag) => sql`(NOT coalesce(${inner}, 0))`;
  if (op === "isEmpty") return emptiness(p);
  if (op === "isNotEmpty") return sql`(NOT ${emptiness(p)})`;
  if (op === "neq") return not(condition(p, "eq", filterValue, ctx));
  if (op === "notContains") return not(condition(p, "contains", filterValue, ctx));
  if (op === "notIn") return not(condition(p, "in", filterValue, ctx));
  const targets = comparands(p, p.type, op, filterValue, ctx);
  if (targets.length === 0) return raw("0");

  if (LIST.has(p.type)) {
    const one = op === "contains" || op === "eq";
    if (!one && op !== "in") return raw("0");
    const wanted = one ? targets.slice(0, 1) : targets;
    return sql`(EXISTS (SELECT 1 FROM ${items(p)}
      WHERE CAST(value AS TEXT) IN (${listed(wanted.map(String))})))`;
  }
  if (p.type === "checkbox")
    return op === "eq" ? sql`(${isTrue(p)} = ${targets[0] === true ? 1 : 0})` : raw("0");
  if (DATES.has(p.type)) {
    const { withTime, to } = dayComparands(targets);
    return compared(dateKey(p, withTime, ctx.timeZone), op, to) ?? raw("0");
  }
  if (p.type === "number" || p.type === "uniqueId") {
    const v = value(p);
    const numeric = sql`typeof(${v}) IN ('integer', 'real')`;
    return sql`(${numeric} AND ${compared(v, op, targets) ?? textCondition(digits(p), op, targets, false)})`;
  }
  return textCondition(text(p), op, targets, foldsCase(p.type));
}

// What matchText does with a value's text.
function textCondition(
  s: Frag,
  op: string,
  targets: readonly (string | number | boolean)[],
  folds: boolean,
): Frag {
  const needle = String(targets[0]);
  const folded = foldText(needle);
  // LIMIT keeps SQLite from reading the value out of the JSON at each place `fold` names it.
  const text = sql`(SELECT ${fold(raw("x"))} FROM (SELECT ${s} AS x LIMIT 1))`;
  const same = (texts: readonly string[]) =>
    folds ? sql`(${text} IN (${listed(texts.map(foldText))}))` : sql`(${s} IN (${listed(texts)}))`;
  switch (op) {
    case "eq":
      return same([needle]);
    case "in":
      return same(targets.map(String));
    case "contains":
      return sql`(instr(${text}, ${folded}) > 0)`;
    case "startsWith":
      return sql`(substr(${text}, 1, length(${folded})) = ${folded})`;
    case "endsWith":
      return sql`(${folded} = '' OR substr(${text}, -length(${folded})) = ${folded})`;
    case "lt":
    case "lte":
    case "gt":
    case "gte":
      return sql`(${s} ${raw({ lt: "<", lte: "<=", gt: ">", gte: ">=" }[op])} ${needle})`;
    default:
      return raw("0");
  }
}

function filter(node: FilterNode, properties: readonly DatabaseProperty[], ctx: Ctx): Frag {
  switch (node.type) {
    case "group": {
      const children = node.children.map((c) => filter(c, properties, ctx));
      if (node.combinator === "and")
        return children.length ? sql`(${join(children, " AND ")})` : raw("1");
      if (node.combinator === "or")
        return children.length ? sql`(${join(children, " OR ")})` : raw("1");
      return children.length ? sql`(NOT (${join(children, " OR ")}))` : raw("1");
    }
    case "condition": {
      const p = properties.find((x) => x.id === node.propertyId);
      return p ? sql`coalesce(${condition(p, node.op, node.value, ctx)}, 0)` : raw("1");
    }
    case "expression":
      // Never reached: views with expressions run in JavaScript (needsEvaluation).
      return raw("1");
  }
}

function optionCase(p: DatabaseProperty, v: Frag): Frag {
  const options = p.config.options ?? [];
  if (options.length === 0) return raw("0");
  return sql`(CASE ${v} ${join(
    options.map((o, i) => sql`WHEN ${o.name} THEN ${raw(String(i))}`),
    " ",
  )} ELSE ${raw(String(options.length))} END)`;
}

// The places of a list's options, one after the other in a width of their own, so that their text
// orders as the list of them does; NULL with none.
function optionPlaces(p: DatabaseProperty): Frag {
  const width = String(p.config.options?.length ?? 0).length;
  return sql`(SELECT group_concat(t, '') FROM (
    SELECT printf(${`%0${width}d`}, ${optionCase(p, raw("i.value"))}) AS t
    FROM ${items(p)} AS i ORDER BY i.key))`;
}

// Sorts whose SortKey depends on one value of the row (sortValue): the view stores that
// value once per row and derives the rest while ordering (no JSON reads in the sort).
const scalarSort = (p: DatabaseProperty) => p.type !== "files" && p.type !== "checkbox";

// The titles of a relation's live pages in the order listed, as runView's sorts join them; NULL with
// none. An ordered subquery, not `group_concat(… ORDER BY …)`: a phone's SQLite may predate it.
const relationTitles = (p: DatabaseProperty) =>
  sql`(SELECT group_concat(t, ${TITLE_SEPARATOR}) FROM (SELECT r.title AS t
    FROM ${pages(p)} ORDER BY ri.key))`;

// The same of a person property's names, an unknown person's id among them.
const personNames = (p: DatabaseProperty, known: boolean) =>
  sql`(SELECT group_concat(t, ${TITLE_SEPARATOR}) FROM (
    SELECT ${raw(known ? "coalesce(n.name, i.value)" : "i.value")} AS t
    FROM ${items(p)} AS i ${raw(known ? "LEFT JOIN people n ON n.id = i.value" : "")}
    ORDER BY i.key))`;

// What a sort reads of a row: the one value its SortKey is derived from. `known`: the
// `people` CTE has names, and `alias` is the row's person in it.
function sortValue(p: DatabaseProperty, known: boolean, alias: string): Frag {
  if (p.type === "relation") return relationTitles(p);
  if (p.type === "person") return personNames(p, known);
  if (p.type === "multiSelect") return optionPlaces(p);
  if (known && PEOPLE.has(p.type)) return sql`coalesce(${raw(alias)}.name, ${value(p)})`;
  return p.type === "number" || p.type === "uniqueId" ? value(p) : text(p);
}

// [emptiness, key, as written] of a sort, as runView's sortRank; the last where the key is folded.
type SortKey = [Frag, Frag, Frag?];

// Empty values tie (NULL), as they do in runView.
const textKey = (v: Frag): [Frag, Frag] => [sql`NULLIF(${fold(v)}, '')`, sql`NULLIF(${v}, '')`];

// `v`: the value (default: read from the row).
function sortKey(p: DatabaseProperty, v: Frag = value(p)): SortKey {
  if (p.type === "checkbox") return [raw("0"), sql`${isTrue(p)}`];
  if (p.type === "multiSelect") return [sql`(${v} IS NULL)`, v];
  if (p.type === "relation" || p.type === "person") return [sql`(${v} IS NULL)`, ...textKey(v)];
  const empty = emptiness(p, v);
  switch (p.type) {
    case "select":
    case "status":
      return [empty, optionCase(p, v)];
    case "files":
      return [empty, sql`(SELECT count(*) FROM ${items(p)})`];
    case "number":
    case "uniqueId": {
      return [
        sql`(typeof(${v}) NOT IN ('integer', 'real'))`,
        sql`(CASE WHEN typeof(${v}) IN ('integer', 'real') THEN ${v} END)`,
      ];
    }
    default:
      return DATES.has(p.type) ? [empty, sql`NULLIF(${v}, '')`] : [empty, ...textKey(v)];
  }
}

// `tier` and `rank` are functions of the key alone, so the view stores the key once per row and
// derives them while ordering (no JSON reads to order groups). Where the key is an id, `label` is
// what is shown for it, stored too, and the rank is the label's.
type Grouping = {
  key: Frag;
  label: Frag | null;
  tier: (key: Frag) => Frag;
  rank: (key: Frag, label: Frag) => Frag;
  join: Frag | null;
  // Whether `join` can give a page several rows.
  exploded: boolean;
};

// The group key of a row (exploding lists through a join), its tier and rank (runView's groupRank).
function grouping(
  g: GroupBy,
  p: DatabaseProperty,
  alias: string,
  known: boolean,
  ctx: Ctx,
): Grouping {
  const rollup = ctx.rollups?.get(p.id);
  let key: Frag;
  let label: Frag | null = null;
  let joinFrag: Frag | null = null;
  const exploded = !rollup && LIST.has(p.type);
  if (rollup) {
    key = rollupGroupKey(rollup);
  } else if (LIST.has(p.type)) {
    // Each item once and no nulls, as groupKeys: an item joins where it is first listed.
    const a = raw(alias);
    key = itemText(alias, "d");
    joinFrag = sql`LEFT JOIN ${listItems("d", p.key, alias)}
      ON ${a}.type <> 'null' AND (${a}.key = 0
        OR NOT EXISTS (SELECT 1 FROM ${listItems("d", p.key, "x")}
          WHERE x.type <> 'null' AND x.key < ${a}.key AND ${itemText("x", "d")} = ${key}))`;
    if (p.type === "relation") {
      joinFrag = sql`${joinFrag}
        AND EXISTS (SELECT 1 FROM doc_props r WHERE r.id = ${a}.value AND r.deleted_at IS NULL
          AND r.workspace_id = d.workspace_id)
        LEFT JOIN doc_props ${a}n ON ${a}n.id = ${a}.value`;
      label = raw(`${alias}n.title`);
    }
  } else if (p.type === "checkbox") {
    key = sql`(CASE WHEN ${isTrue(p)} THEN 'true' ELSE 'false' END)`;
  } else if (DATES.has(p.type)) {
    const day = validDay(dateKey(p, false, ctx.timeZone));
    const bucket = g.dateBucket ?? "month";
    key =
      bucket === "day"
        ? day
        : bucket === "week"
          ? sql`date(${day}, '-6 days', 'weekday 1')`
          : sql`substr(${day}, 1, ${bucket === "year" ? 4 : 7})`;
  } else {
    key = sql`NULLIF(${text(p)}, '')`;
  }
  if (known && PEOPLE.has(p.type)) {
    joinFrag = sql`${joinFrag ?? raw("")} LEFT JOIN people ${raw(alias)}n ON ${raw(alias)}n.id = ${key}`;
    label = raw(`${alias}n.name`);
  }
  const named = { key, label, join: joinFrag, exploded };
  const order = g.order;
  if (order) {
    const rank = (k: Frag) => {
      const cases = order.map((v, i) => sql`WHEN ${k} IS ${v} THEN ${raw(String(i))}`);
      return cases.length ? sql`(CASE ${join(cases, " ")} END)` : raw("NULL");
    };
    return { ...named, tier: () => raw("0"), rank };
  }
  if (p.type === "select" || p.type === "status" || p.type === "multiSelect") {
    const names = (p.config.options ?? []).map((o) => sql`${o.name}`);
    const listed = (k: Frag) => (names.length ? sql`${k} IN (${join(names, ", ")})` : raw("0"));
    return {
      ...named,
      tier: (k) => sql`(CASE WHEN ${k} IS NULL THEN 2 WHEN ${listed(k)} THEN 0 ELSE 1 END)`,
      rank: (k) => sql`(CASE WHEN ${listed(k)} THEN ${optionCase(p, k)} ELSE ${k} END)`,
    };
  }
  const tier = (k: Frag) => sql`(CASE WHEN ${k} IS NULL THEN 2 ELSE 0 END)`;
  if (p.type === "checkbox") {
    return { ...named, tier: () => raw("0"), rank: (k) => sql`(${k} = 'true')` };
  }
  if (p.type === "number" || p.type === "uniqueId") {
    // As groupRank's keyNumber: text that is no number has a tier of its own.
    const isNumber = (k: Frag) =>
      sql`(CASE WHEN json_valid(${k}) THEN json_type(${k}) IN ('integer', 'real') ELSE 0 END)`;
    return {
      ...named,
      tier: (k) => sql`(CASE WHEN ${k} IS NULL THEN 2 WHEN ${isNumber(k)} THEN 0 ELSE 1 END)`,
      rank: (k) => sql`(CASE WHEN ${isNumber(k)} THEN CAST(${k} AS REAL) ELSE ${fold(k)} END)`,
    };
  }
  return {
    ...named,
    tier,
    rank: (k, l) => fold(label ? sql`coalesce(${l}, ${k})` : k),
  };
}

// What a summary reads of a page's value, as summaryValue reads the stored JSON value or the
// document's column: whether it is empty, its number, whether it is `true`, a key that is equal
// exactly when JSON.stringify is (texts, numbers, booleans and JSON as different SQLite types),
// and a date's start (`date`: before a "/" at or after the 11th character). `read` takes the
// value out of the page once, into the view's rows (`f`): its JSON type, scalar and JSON text of a
// list or object, as columns `t<i>`, `v<i>`, `j<i>` that the parts read from the rows as `d`.
type SummaryParts = {
  read: Frag[];
  empty: Frag;
  num: Frag;
  on: Frag;
  key: Frag;
  date: Frag;
  text: Frag;
};

function summaryParts(p: PropertyLike, i: number): SummaryParts {
  const t = raw(`d.t${i}`);
  const v = raw(`d.v${i}`);
  const j = raw(`d.j${i}`);
  if (p.type === "button") {
    const none = raw("NULL");
    return {
      read: [],
      empty: raw("1"),
      num: none,
      on: raw("0"),
      key: none,
      date: none,
      text: none,
    };
  }
  if (p.type === "relation") {
    const none = raw("NULL");
    return {
      read: [
        sql`(SELECT json_group_array(id) FROM (SELECT r.id AS id FROM ${pages(p)} ORDER BY ri.key))
          AS j${raw(String(i))}`,
      ],
      empty: sql`(${j} IS '[]')`,
      num: none,
      on: raw("0"),
      key: sql`NULLIF(${j}, '[]')`,
      date: none,
      text: none,
    };
  }
  const column = COLUMNS[p.type];
  if (column) {
    return {
      read: [sql`${raw(column)} AS v${raw(String(i))}`],
      empty: sql`(${v} IS NULL OR ${v} = '')`,
      num: raw("NULL"),
      on: raw("0"),
      key: sql`NULLIF(${v}, '')`,
      date: sql`NULLIF(${v}, '')`,
      text: v,
    };
  }
  const path = keyPath(p.key);
  const n = raw(String(i));
  const real = sql`CAST(${v} AS REAL)`;
  const tail = sql`instr(substr(${v}, 11), '/')`;
  return {
    read: [
      sql`json_type(d.props, ${path}) AS t${n}`,
      sql`(d.props ->> ${path}) AS v${n}`,
      sql`(CASE WHEN json_type(d.props, ${path}) IN ('array', 'object')
        THEN (d.props -> ${path}) END) AS j${n}`,
    ],
    empty: sql`(${t} IS NULL OR ${t} = 'null' OR (${t} = 'text' AND ${v} = '') OR ${j} IS '[]')`,
    num: sql`(CASE WHEN ${t} IN ('integer', 'real') THEN ${real} END)`,
    on: sql`(${t} IS 'true')`,
    key: sql`(CASE ${t} WHEN 'text' THEN NULLIF(${v}, '') WHEN 'integer' THEN ${real}
      WHEN 'real' THEN ${real} WHEN 'true' THEN x'01' WHEN 'false' THEN x'00'
      ELSE CAST('J' || NULLIF(${j}, '[]') AS BLOB) END)`,
    date:
      p.type === "date"
        ? sql`(CASE WHEN ${t} = 'text' AND ${v} <> '' THEN
            (CASE WHEN ${tail} > 0 THEN substr(${v}, 1, 9 + ${tail}) ELSE ${v} END) END)`
        : raw("NULL"),
    text: sql`(CASE WHEN ${t} = 'text' THEN ${v} END)`,
  };
}

// The SQL columns of one summary over a set of pages, and how to read its value back. The
// median is a window of its own (`median`), read for the group. Earliest and latest compare text
// by bytes, which only orders as JavaScript's sort does for ASCII; a column with other text there
// is left to the reader (undefined).
type SummaryColumn = {
  cols: (median: (i: number) => Frag) => Frag[];
  read: (values: readonly unknown[]) => ViewSummaries[string] | undefined;
  median?: number;
};

function summaryColumn(x: SummaryParts, name: string, index: number): SummaryColumn | null {
  const count = (cond: Frag) => sql`count(CASE WHEN ${cond} THEN 1 END)`;
  const num = (v: unknown) => (v === null || v === undefined ? null : Number(v));
  const one = (e: Frag): SummaryColumn => ({ cols: () => [e], read: ([v]) => num(v) });
  switch (name) {
    case "Count":
      return one(raw("count(*)"));
    case "Filled":
      return one(count(sql`NOT ${x.empty}`));
    case "Empty":
      return one(count(x.empty));
    case "Unique":
      return one(sql`count(DISTINCT ${x.key})`);
    case "Sum":
      return one(sql`total(${x.num})`);
    case "Average":
      return one(sql`avg(${x.num})`);
    case "Median":
      return { cols: (median) => [median(index)], read: ([v]) => num(v), median: index };
    case "Min":
      return one(sql`min(${x.num})`);
    case "Max":
      return one(sql`max(${x.num})`);
    case "Range":
      return one(sql`max(${x.num}) - min(${x.num})`);
    case "Checked":
      return one(count(x.on));
    case "Unchecked":
      return one(sql`count(*) - ${count(x.on)}`);
    case "PercentChecked":
      return one(sql`CAST(${count(x.on)} AS REAL) / count(*)`);
    case "Earliest":
    case "Latest": {
      const ascii = sql`max(CASE WHEN ${x.date} IS NOT NULL
        AND length(${x.text}) <> length(CAST(${x.text} AS BLOB)) THEN 1 ELSE 0 END)`;
      const pick = name === "Earliest" ? sql`min(${x.date})` : sql`max(${x.date})`;
      return {
        cols: () => [pick, ascii],
        read: ([v, other]) => (Number(other) ? undefined : ((v as string | null) ?? null)),
      };
    }
    default:
      return null;
  }
}

// The median of a summary's numbers per group `g` of `pages` (alias d): the middle one, or the
// mean of the two middle ones, as summaryValue takes them.
function median(num: Frag, pages: Frag, g: Frag): Frag {
  return sql`SELECT g, CASE WHEN c % 2 = 1 THEN max(x) ELSE (min(x) + max(x)) / 2.0 END AS m
    FROM (SELECT g, x, row_number() OVER (PARTITION BY g ORDER BY x) AS rn,
        count(*) OVER (PARTITION BY g) AS c
      FROM (SELECT ${g} AS g, ${num} AS x FROM ${pages} d) WHERE x IS NOT NULL)
    WHERE rn IN ((c + 1) / 2, (c + 2) / 2) GROUP BY g`;
}

// The view's summaries in SQL, over the view's rows (`source`), which carry the values they read
// (`reads`, added to `f`). Kind 2 is one row over the whole view (each page once, also when it
// has no pages), kind 3 one per group with pages when the view is grouped but not sub-grouped.
type Aggregates = {
  reads: Frag[];
  ctes: (source: string, exploded: boolean) => Frag[];
  width: number;
  whole: (source: string, exploded: boolean) => Frag;
  groups: ((source: string) => Frag) | null;
  read: (r: Row) => ViewSummaries;
};

function aggregates(q: ViewQuery, grouped: boolean, nulls: string): Aggregates | null {
  if (!q.aggregates) return null;
  const parts = new Map<string, SummaryParts>();
  const columns: {
    id: string;
    parts: SummaryParts;
    column: SummaryColumn;
    at: number;
    width: number;
  }[] = [];
  let width = 0;
  let medians = 0;
  for (const { property, name } of viewSummaries(q.config, q.properties)) {
    let x = parts.get(property.id);
    if (!x) parts.set(property.id, (x = summaryParts(property, parts.size)));
    const column = summaryColumn(x, name, name === "Median" ? medians++ : -1);
    if (!column) continue;
    const n = column.cols(() => raw("NULL")).length;
    columns.push({ id: property.id, parts: x, column, at: width, width: n });
    width += n;
  }
  if (columns.length === 0) return null;
  const list = (medianOf: (i: number) => Frag) =>
    join(
      columns.flatMap(({ column, at }) =>
        column.cols(medianOf).map((e, i) => sql`${e} AS a${raw(String(at + i))}`),
      ),
      ", ",
    );
  // A page in several groups (list values) is in the view once.
  const pages = (source: string, exploded: boolean) =>
    raw(exploded ? `(SELECT * FROM ${source} GROUP BY id)` : source);
  return {
    reads: [...parts.values()].flatMap((x) => x.read),
    ctes: (source, exploded) =>
      columns.flatMap(({ parts: x, column }) => {
        if (column.median === undefined) return [];
        const i = raw(String(column.median));
        return [
          sql`mw${i} AS (${median(x.num, pages(source, exploded), raw("NULL"))})`,
          ...(grouped ? [sql`mg${i} AS (${median(x.num, raw(source), raw("d.g"))})`] : []),
        ];
      }),
    width,
    whole: (source, exploded) =>
      sql`SELECT 2, NULL, NULL, NULL, ${raw(nulls)}, ${list(
        (i) => sql`(SELECT m FROM ${raw(`mw${i}`)})`,
      )} FROM ${pages(source, exploded)} d`,
    groups: grouped
      ? (source) =>
          sql`SELECT 3, d.g, NULL, NULL, ${raw(nulls)}, ${list(
            (i) => sql`(SELECT m FROM ${raw(`mg${i}`)} mg WHERE mg.g IS d.g)`,
          )} FROM ${raw(source)} d GROUP BY d.g`
      : null,
    read: (r) => {
      const out: ViewSummaries = {};
      for (const { id, column, at, width: n } of columns) {
        const value = column.read(Array.from({ length: n }, (_, i) => r[`a${at + i}`]));
        if (value !== undefined) out[id] = value;
      }
      return out;
    },
  };
}

export type CompiledView = {
  sql: string;
  params: unknown[];
  summaries?: (row: Row) => ViewSummaries;
};

// The statement: kind 0 rows are (group, subGroup, count) for every group, kind 1 rows the window.
// The properties a view filters, sorts or groups by.
function usedIn(q: ViewQuery): Set<string> {
  const { filter, sorts, groupBy, subGroupBy } = q.config;
  const used = new Set([...sorts, groupBy, subGroupBy].flatMap((by) => by?.propertyId ?? []));
  const visit = (n: FilterNode | null | undefined) => {
    if (n?.type === "group") n.children.forEach(visit);
    else if (n?.type === "condition") used.add(n.propertyId);
  };
  visit(q.databaseFilter);
  visit(filter);
  return used;
}

// The rollups a view filters, sorts or groups by, each with its `ru` column. Callers check
// `needsEvaluation` first, so every one has a plan.
function viewRollups(q: ViewQuery): Map<string, Rollup> {
  const lookup = {
    properties: q.properties,
    targets: new Map(q.targets.map((t) => [t.id, t])),
    schemas: schemaMap(q.schemas ?? []),
  };
  const used = usedIn(q);
  const out = new Map<string, Rollup>();
  for (const p of q.properties) {
    if (p.type !== "rollup" || !used.has(p.id)) continue;
    const plan = rollupPlan(p, lookup);
    if (plan) out.set(p.id, { plan, v: raw(`ru.ru${out.size}`) });
  }
  return out;
}

// `part`: the window's pages, or every place of the view in order, as one row of JSON (kind 4).
export function compileView(q: ViewQuery, part: "window" | "order" = "window"): CompiledView {
  const rollups = viewRollups(q);
  const ctx: Ctx = {
    me: q.me,
    now: Date.parse(q.now),
    today: q.today,
    ...(q.timeZone ? { timeZone: q.timeZone } : {}),
    rollups,
  };
  const c = q.config;
  const prop = (id: string | undefined) => q.properties.find((p) => p.id === id);
  const gp = c.groupBy ? prop(c.groupBy.propertyId) : undefined;
  const sgp = c.subGroupBy ? prop(c.subGroupBy.propertyId) : undefined;
  const known = !!q.people?.length;
  const g = gp && c.groupBy ? grouping(c.groupBy, gp, "gj", known, ctx) : null;
  const sg = sgp && c.subGroupBy ? grouping(c.subGroupBy, sgp, "sgj", known, ctx) : null;
  const sorts = c.sorts.flatMap((s, i) => {
    const p = prop(s.propertyId);
    if (!p) return [];
    const rollup = rollups.get(p.id);
    const alias = `sn${i}`;
    // A rollup's value is one column already: ordering derives [emptiness, key] from it.
    const key = rollup
      ? (v: Frag = rollup.v) => rollupSortKey({ plan: rollup.plan, v })
      : (v?: Frag) => sortKey(p, v);
    return [
      {
        value: rollup ? rollup.v : sortValue(p, known, alias),
        join:
          known && PEOPLE.has(p.type) && p.type !== "person"
            ? sql`LEFT JOIN people ${raw(alias)} ON ${raw(alias)}.id = ${value(p)}`
            : null,
        key,
        scalar: !!rollup || scalarSort(p),
        desc: s.direction === "desc",
      },
    ];
  });

  const where: Frag[] = [sql`d.parent_id = ${q.databaseId}`, raw("d.deleted_at IS NULL")];
  if (q.rowId) where.push(sql`d.id = ${q.rowId}`);
  for (const f of [q.databaseFilter, c.filter]) {
    const complete = f && completeFilter(f);
    if (complete) where.push(filter(complete, q.properties, ctx));
  }
  if (q.templateIds?.length) {
    where.push(sql`d.id NOT IN (SELECT value FROM json_each(${JSON.stringify(q.templateIds)}))`);
  }

  const nulls =
    "NULL AS id, NULL AS title, NULL AS sort_key, NULL AS props, NULL AS created_at, " +
    "NULL AS updated_at, NULL AS created_by, NULL AS updated_by";
  const agg = aggregates(q, !!g && !sg, `NULL, NULL, ${nulls}`);
  // f holds what ordering needs, each JSON value read once: the group keys (tiers and ranks are
  // derived from them) and per sort either the raw value (scalar sorts) or [emptiness, key]; and
  // the values the summaries read.
  const cols: Frag[] = [
    raw("d.id AS id"),
    raw("d.sort_key AS sort_key"),
    g ? sql`${g.key} AS g` : raw("NULL AS g"),
    sg ? sql`${sg.key} AS sg` : raw("NULL AS sg"),
    ...(g?.label ? [sql`${g.label} AS gn`] : []),
    ...(sg?.label ? [sql`${sg.label} AS sgn`] : []),
    ...sorts.map((s, i) => {
      const n = raw(String(i));
      if (s.scalar) return sql`${s.value} AS s${n}`;
      const [empty, key] = s.key();
      return sql`${empty} AS e${n}, ${key} AS k${n}`;
    }),
    ...(agg?.reads ?? []),
  ];
  const joins = [g?.join, sg?.join, ...sorts.map((s) => s.join)].filter((j): j is Frag => !!j);
  // Rollups are computed once per row of the database, in `ru` (materialized, so SQLite does not
  // copy the correlated subqueries into every place that reads them), then joined by id.
  const from = rollups.size ? raw("ru CROSS JOIN doc_props d ON d.id = ru.id") : raw("doc_props d");
  let inner = sql`SELECT ${join(cols, ", ")} FROM ${from} ${join(joins, " ")} WHERE ${join(where, " AND ")}`;
  // An explicit group order hides the groups it does not list.
  const hidden: Frag[] = [];
  if (g && c.groupBy?.order) hidden.push(sql`${g.rank(raw("g"), raw("NULL"))} IS NOT NULL`);
  if (sg && c.subGroupBy?.order) hidden.push(sql`${sg.rank(raw("sg"), raw("NULL"))} IS NOT NULL`);
  if (hidden.length) inner = sql`SELECT * FROM (${inner}) WHERE ${join(hidden, " AND ")}`;

  const dir = (gb: GroupBy | null) => (gb && !gb.order && gb.direction === "desc" ? " DESC" : "");
  const order = (a: string): Frag => {
    const col = (name: string) => raw(`${a}.${name}`);
    const parts: Frag[] = [];
    // The key last, as groupCmp: keys of one rank stay apart.
    if (sg) {
      parts.push(
        sg.tier(col("sg")),
        sql`${sg.rank(col("sg"), col("sgn"))}${raw(dir(c.subGroupBy))}`,
        col("sg"),
      );
    }
    if (g) {
      parts.push(
        g.tier(col("g")),
        sql`${g.rank(col("g"), col("gn"))}${raw(dir(c.groupBy))}`,
        col("g"),
      );
    }
    sorts.forEach((s, i) => {
      const desc = raw(s.desc ? " DESC" : "");
      const [empty, key, written] = s.scalar ? s.key(col(`s${i}`)) : [col(`e${i}`), col(`k${i}`)];
      parts.push(empty, sql`${key}${desc}`, ...(written ? [written] : []));
    });
    parts.push(col("sort_key"), col("id"));
    // A constant term orders nothing, and SQLite would read a bare integer as a column number.
    return join(
      parts.filter((x) => !(x.p.length === 0 && /^\(?-?\d+\)?( DESC)?$/.test(x.s.trim()))),
      ", ",
    );
  };

  const ctes = [sql`f AS MATERIALIZED (${inner})`];
  if (rollups.size) {
    const values = [...rollups.values()].map(
      (r, i) => sql`${rollupValueSql(r.plan)} AS ru${raw(String(i))}`,
    );
    ctes.unshift(
      sql`ru AS MATERIALIZED (SELECT d.id AS id, ${join(values, ", ")} FROM doc_props d
        WHERE d.parent_id = ${q.databaseId} AND d.deleted_at IS NULL)`,
    );
  }
  if (known) {
    const names = JSON.stringify(q.people!.map(({ id, name }) => [id, name]));
    ctes.unshift(
      sql`people AS MATERIALIZED (SELECT value ->> 0 AS id, value ->> 1 AS name FROM json_each(${names}))`,
    );
  }
  let source = "f";
  if (c.limit !== null) {
    ctes.push(sql`o AS MATERIALIZED (SELECT * FROM f ORDER BY ${order("f")} LIMIT ${c.limit})`);
    source = "o";
  }

  const windowWhere: Frag[] = [];
  const w = q.window;
  if (w.group !== undefined) windowWhere.push(sql`${raw(source)}.g IS ${w.group}`);
  if (w.subGroup !== undefined) windowWhere.push(sql`${raw(source)}.sg IS ${w.subGroup}`);
  if (w.range) {
    const rp = prop(w.range.propertyId ?? c.layout.calendarPropertyId);
    if (!rp) windowWhere.push(raw("0"));
    else if (isInstantType(rp.type)) {
      const day = dateKey(rp, false, q.timeZone);
      windowWhere.push(sql`(${day} >= ${w.range.start} AND ${day} < ${w.range.end})`);
    } else {
      const v = value(rp);
      const slash = sql`instr(${v}, '/')`;
      const start = sql`substr(${v}, 1, 10)`;
      const end = sql`substr(CASE WHEN ${slash} > 0 THEN substr(${v}, ${slash} + 1) ELSE ${v} END, 1, 10)`;
      windowWhere.push(
        sql`(typeof(${v}) = 'text' AND ${v} <> '' AND ${start} < ${w.range.end} AND ${end} >= ${w.range.start})`,
      );
    }
  }
  const exploded = !!g?.exploded || !!sg?.exploded;
  if (agg) ctes.push(...agg.ctes(source, exploded));
  const pad = agg
    ? raw(Array.from({ length: agg.width }, (_, i) => `, NULL AS a${i}`).join(""))
    : raw("");
  // The window sorts ids and keys only; the 100 rows' JSON is read after the LIMIT.
  const needsDoc = !!w.range;
  const isGrouped = raw(g || sg ? "json(p)" : "p");
  const place = raw(g || sg ? "json_array(id, g, sg)" : "id");
  const placed =
    part === "order"
      ? sql`SELECT 4, NULL, NULL, NULL, NULL, NULL,
          (SELECT json_group_array(${isGrouped}) FROM (SELECT ${place} AS p FROM ${raw(source)}
            ORDER BY ${order(source)})), NULL, NULL, NULL, NULL, NULL, NULL, NULL${pad}`
      : null;
  const statement = sql`WITH ${join(ctes, ", ")}
    SELECT 0 AS kind, g, sg, count(*) AS n, ${raw(g?.label ? "max(gn)" : "NULL")} AS gn,
      ${raw(sg?.label ? "max(sgn)" : "NULL")} AS sgn, ${raw(nulls)}${pad} FROM ${raw(source)} GROUP BY g, sg
    ${agg ? sql`UNION ALL ${agg.whole(source, exploded)}` : raw("")}
    ${agg?.groups ? sql`UNION ALL ${agg.groups(source)}` : raw("")}
    UNION ALL ${
      placed ??
      sql`SELECT * FROM (
      SELECT 1, w.g, w.sg, NULL, NULL, NULL, d.id, d.title, d.sort_key, json(d.props),
             d.created_at, d.updated_at, d.created_by, d.updated_by${pad}
      FROM (
        SELECT ${raw(source)}.* FROM ${raw(source)}
        ${needsDoc ? raw(`JOIN doc_props d ON d.id = ${source}.id`) : raw("")}
        ${windowWhere.length ? sql`WHERE ${join(windowWhere, " AND ")}` : raw("")}
        ORDER BY ${order(source)}
        LIMIT ${w.limit} OFFSET ${w.offset}
      ) w
      JOIN doc_props d ON d.id = w.id
      ORDER BY ${order("w")})`
    }`;
  return {
    sql: statement.s,
    params: statement.p,
    ...(agg ? { summaries: agg.read } : {}),
  };
}

const ROW_COLUMNS =
  "id, title, sort_key, json(props) AS props, created_at, updated_at, created_by, updated_by";

function toRowDoc(r: Row): RowDoc {
  return {
    id: String(r.id),
    title: String(r.title),
    sortKey: String(r.sort_key),
    properties: JSON.parse(typeof r.props === "string" ? r.props : "{}") as Record<string, unknown>,
    createdAt: String(r.created_at),
    updatedAt: String(r.updated_at),
    createdBy: (r.created_by as string | null) ?? null,
    updatedBy: (r.updated_by as string | null) ?? null,
  };
}

// Live documents among `ids`, in one query (a hop of `queryRelated`).
async function liveDocs(
  read: Read,
  { workspaceId }: ViewQuery,
  ids: readonly string[],
): Promise<RowDoc[]> {
  const found = await read(
    `SELECT ${ROW_COLUMNS} FROM doc_props
     WHERE id IN (SELECT value FROM json_each(?)) AND deleted_at IS NULL AND workspace_id = ?`,
    [JSON.stringify(ids), workspaceId],
  );
  return found.map(toRowDoc);
}

// The pages the compiled statement itself reads through relations, for every row of the view: the
// titles a filter, a sort or a group goes by, the pages a summary counts and the targets of its rollups.
async function sqlRelated(read: Read, q: ViewQuery): Promise<string[]> {
  const used = usedIn(q);
  const relations = [
    ...q.properties.filter(
      (p) =>
        p.type === "relation" &&
        (used.has(p.id) || (q.aggregates && Object.hasOwn(q.config.summaries, p.id))),
    ),
    ...[...viewRollups(q).values()].flatMap(({ plan }) =>
      plan.source === "none" ? [] : [plan.relation],
    ),
  ];
  const paths = [...new Set(relations.map((p) => keyPath(p.key)))];
  if (paths.length === 0) return [];
  const rows = await read(
    `SELECT DISTINCT CAST(i.value AS TEXT) AS id
     FROM json_each(?) p, doc_props d, json_each(d.props, p.value) i
     WHERE d.parent_id = ? AND d.deleted_at IS NULL AND i.type <> 'null'`,
    [JSON.stringify(paths), q.databaseId],
  );
  return rows.map((r) => String(r.id));
}

// Hosted: the synced members, named as the apps name them. A folder has none.
export async function peopleOf(read: Read, workspaceId: string): Promise<PersonName[]> {
  const found = await read(
    `SELECT user_id AS id, coalesce(NULLIF(user_name, ''), NULLIF(user_email, '')) AS name
     FROM workspace_members WHERE workspace_id = ? ORDER BY user_id`,
    [workspaceId],
  );
  const names = new Map(found.flatMap((r) => (r.name ? [[String(r.id), String(r.name)]] : [])));
  return [...names].map(([id, name]) => ({ id, name }));
}

type Place = { row: RowDoc; g: GroupKey; sg: GroupKey };
type Load = (ids: string[]) => Promise<RowDoc[]>;
type Whole = Pick<ViewResult, "total" | "groups" | "summaries">;

const rowOf = (q: ViewQuery, { row, g, sg }: Place, ctx: ViewContext): ViewRow =>
  toViewRow(row, q.config.groupBy ? g : null, q.config.subGroupBy ? sg : null, ctx);

// Runs a view: SQL when it can, JavaScript over every row when the view filters, sorts or groups by
// something only JavaScript evaluates. `related` is filled with every page the run looks for through
// a relation, found or not, and its change counter from before it is read: a write in between leaves
// the counter behind. `kept`: views read before, for one whose windows are read one after another.
export async function runViewQuery(
  read: Read,
  q: ViewQuery,
  options: { related?: DocVersions; kept?: KeptViews; mayWait?: boolean } = {},
): Promise<ViewResult> {
  const { related, kept, mayWait = false } = options;
  const loadInto = (into: DocVersions | undefined) => {
    const note = async (ids: readonly string[]) => {
      const fresh = into ? ids.filter((id) => !into.has(id)) : [];
      if (fresh.length === 0) return;
      for (const [id, version] of await docVersions(read, fresh)) into?.set(id, version);
    };
    const load: Load = async (ids) => {
      await note(ids);
      return liveDocs(read, q, ids);
    };
    return { note, load };
  };
  const spec = {
    config: q.config,
    database: { filter: q.databaseFilter, templateIds: q.templateIds ?? [] },
    aggregates: q.aggregates ?? false,
  };
  const lookup = {
    targets: new Map(q.targets.map((t) => [t.id, t])),
    schemas: schemaMap(q.schemas ?? []),
  };
  const isEvaluated = needsEvaluation(spec, q.properties, lookup);
  const everyRow = async (load: Load) => {
    const rows = (
      await read(
        `SELECT ${ROW_COLUMNS} FROM doc_props
         WHERE parent_id = ? AND deleted_at IS NULL${q.rowId ? " AND id = ?" : ""}`,
        [q.databaseId, ...(q.rowId ? [q.rowId] : [])],
      )
    ).map(toRowDoc);
    return { rows, ctx: queryContext(q, await queryRelated(q, rows, load)) };
  };

  const { note, load } = loadInto(related);
  const arranged =
    kept &&
    (await arrangedView(read, q, kept, mayWait, async (into) => {
      const reading = loadInto(into);
      if (isEvaluated) {
        const { rows, ctx } = await everyRow(reading.load);
        const { places, ...whole } = arrangeView(rows, spec, ctx);
        return { ...whole, order: places.map(({ row, g, sg }) => ({ id: row.id, g, sg })) };
      }
      await reading.note(await sqlRelated(read, q));
      const { whole, order } = await readCompiled(read, q, "order", reading.load);
      return { ...whole, order };
    }));
  if (arranged) {
    const { offset, limit } = q.window;
    const window = placesIn(arranged.order, q.window).slice(offset, offset + limit);
    const found = new Map(
      (
        await liveDocs(
          read,
          q,
          window.map(({ id }) => id),
        )
      ).map((d) => [d.id, d]),
    );
    const page = window.flatMap(({ id, g, sg }) => {
      const row = found.get(id);
      return row ? [{ row, g, sg }] : [];
    });
    // One that is gone by now: the view has changed since.
    if (page.length === window.length) {
      for (const [id, version] of arranged.related) related?.set(id, version);
      const pages = page.map(({ row }) => row);
      const ctx = queryContext(q, await queryRelated(q, pages, load));
      const { total, groups, summaries } = arranged;
      const rows = page.map((place) => rowOf(q, place, ctx));
      return { total, offset, rows, groups, ...(summaries ? { summaries } : {}) };
    }
  }

  if (isEvaluated) {
    const { rows, ctx } = await everyRow(load);
    return runView(rows, spec, q.window, ctx);
  }
  if (related) await note(await sqlRelated(read, q));
  const { whole, page, ctx } = await readCompiled(read, q, "window", load);
  const rows = page.map((place) => rowOf(q, place, ctx));
  const { total, ...rest } = whole;
  return { total, offset: q.window.offset, rows, ...rest };
}

async function readCompiled(read: Read, q: ViewQuery, part: "window" | "order", load: Load) {
  const compiled = compileView(q, part);
  const result = await read(compiled.sql, compiled.params);
  const counts = new Map<string, number>();
  const page: Place[] = [];
  let order: { id: string; g: GroupKey; sg: GroupKey }[] = [];
  let total = 0;
  let summaries: ViewSummaries | undefined;
  const groupSummaries = new Map<string, ViewSummaries>();
  const labels = new Map<GroupKey, string>();
  const subLabels = new Map<GroupKey, string>();
  for (const r of result) {
    const g = (r.g ?? null) as GroupKey;
    const sg = (r.sg ?? null) as GroupKey;
    const kind = Number(r.kind);
    if (kind === 0) {
      counts.set(countKey(sg, g), Number(r.n));
      total += Number(r.n);
      if (typeof r.gn === "string") labels.set(g, r.gn);
      if (typeof r.sgn === "string") subLabels.set(sg, r.sgn);
    } else if (kind === 2) summaries = compiled.summaries?.(r);
    else if (kind === 3 && compiled.summaries)
      groupSummaries.set(countKey(null, g), compiled.summaries(r));
    else if (kind === 4) {
      const places = JSON.parse(String(r.id)) as (string | [string, GroupKey, GroupKey])[];
      order = places.map((place) => {
        const [id, of, sub] = typeof place === "string" ? [place, null, null] : place;
        return { id, g: of, sg: sub };
      });
    } else page.push({ row: toRowDoc(r), g, sg });
  }
  const prop = (id: string | undefined) => q.properties.find((p) => p.id === id);
  const gp = q.config.groupBy ? prop(q.config.groupBy.propertyId) : undefined;
  const sgp = q.config.subGroupBy ? prop(q.config.subGroupBy.propertyId) : undefined;
  const pages = page.map((e) => e.row);
  const ctx = queryContext(q, await queryRelated(q, pages, load));
  const groups = groupList(q.config, gp, sgp, counts, { labels, subLabels, ctx });
  const whole: Whole = { total, groups };
  if (summaries) {
    whole.summaries = summaries;
    if (gp && !sgp) {
      // A group without pages has no kind 3 row: its summaries are those of no pages.
      const none = emptySummaries(q);
      whole.groups = groups.map((group) => ({
        ...group,
        summaries: groupSummaries.get(countKey(null, group.key)) ?? none,
      }));
    }
  }
  return { whole, page, order, ctx };
}

function emptySummaries(q: ViewQuery): ViewSummaries {
  const out: ViewSummaries = {};
  for (const { property, name } of viewSummaries(q.config, q.properties)) {
    const value = summaryValue(name, property.type, []);
    if (value !== undefined) out[property.id] = value;
  }
  return out;
}
