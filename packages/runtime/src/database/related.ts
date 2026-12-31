// What a view reads through relations, hop by hop (LYD-487). A rollup may total a formula or a
// rollup of the related collection, which is evaluated there and may read that collection's own
// relations: rows two or three relations away. Every engine loads those rows the same way, with
// what is planned here: one batched read per hop ("load these ids"), only along the relations the
// view's computed properties actually use, never one query per row.
import { isUuid, refsIn, tryParseExpression } from "@lydie/contract";
import type { Database, DatabaseProperty, Expr } from "@lydie/contract";

import type { PersonName, ViewQuery } from "../ports.ts";
import {
  cellValue,
  FORMULA_LIKE,
  isComputed,
  MAX_HOPS,
  PEOPLE,
  rollupTarget,
  STORED_SKIP,
} from "./view.ts";
import type { PropertyLike, RowDoc, ViewContext } from "./view.ts";

// The relations to follow from a collection's rows, by relation property id, each with what to
// follow from the rows it reaches.
export type RelatedPlan = Map<string, { relation: PropertyLike; next: RelatedPlan }>;

type Lookup = Pick<ViewContext, "targets" | "schemas">;

// The relations evaluating `wanted` (properties of the collection whose schema is `schema`, at
// `depth` hops from the view) reads, added to `out`. `missing` collects collections whose schema
// is needed but not in `lookup.schemas` (resolveSchemas loads them).
function needsOf(
  wanted: readonly PropertyLike[],
  schema: readonly PropertyLike[],
  lookup: Lookup,
  depth: number,
  chain: ReadonlySet<string>,
  out: RelatedPlan,
  missing: Set<string> | undefined,
  formulas = new Set<string>(),
) {
  if (depth >= MAX_HOPS) return;
  const follow = (relation: PropertyLike) => {
    let step = out.get(relation.id);
    if (!step) out.set(relation.id, (step = { relation, next: new Map() }));
    return step;
  };
  for (const p of wanted) {
    if (p.type === "relation") follow(p);
    else if (p.type === "rollup") {
      const config = p.config.rollup;
      if (!config || chain.has(p.id)) continue;
      const relation = schema.find((x) => x.id === config.relationPropertyId);
      if (!relation) continue;
      const step = follow(relation);
      if (config.function === "count") continue;
      const { target, schema: sub } = rollupTarget(relation, config.targetPropertyId, lookup);
      if (target && !isComputed(target.type)) {
        if (target.type === "relation")
          needsOf([target], [], lookup, depth + 1, chain, step.next, missing);
        continue;
      }
      if (!sub) {
        const databaseId = relation.config.relation?.databaseId;
        if (databaseId && !lookup.schemas?.has(databaseId)) missing?.add(databaseId);
        continue;
      }
      if (!target) continue;
      const nextChain = new Set([...chain, p.id]);
      needsOf([target], sub, lookup, depth + 1, nextChain, step.next, missing);
    } else if (p.type === "formula") {
      if (formulas.has(p.id)) continue;
      formulas.add(p.id);
      const e = tryParseExpression(p.config.expression ?? "");
      if (!e) continue;
      // What `rowScope` reads for note.x and formula.x.
      const read = refsIn(e).flatMap((ref) =>
        ref.ns === "note"
          ? schema.filter(
              (x) => x.key === ref.name && !FORMULA_LIKE.has(x.type) && !STORED_SKIP.has(x.type),
            )
          : ref.ns === "formula"
            ? schema.filter((x) => x.key === ref.name && FORMULA_LIKE.has(x.type))
            : [],
      );
      needsOf(read, schema, lookup, depth, chain, out, missing, formulas);
      // Pages opened as files (`note.Tasks.map(value.asFile().properties.Estimate)`): their
      // collection's schema types their properties, and their relations that the formula names
      // are followed, hop by hop.
      if (opensFiles(e)) {
        const names = namesIn(e);
        for (const r of read) {
          if (r.type === "relation") followFiles(r, names, lookup, depth, follow(r), missing);
        }
      }
    }
  }
}

function followFiles(
  relation: PropertyLike,
  names: ReadonlySet<string>,
  lookup: Lookup,
  depth: number,
  step: { next: RelatedPlan },
  missing: Set<string> | undefined,
) {
  const databaseId = relation.config.relation?.databaseId;
  if (!databaseId) return;
  const sub = lookup.schemas?.get(databaseId);
  if (!sub) {
    missing?.add(databaseId);
    return;
  }
  if (depth + 1 >= MAX_HOPS) return;
  for (const q of sub) {
    if (q.type !== "relation" || !names.has(q.key)) continue;
    let next = step.next.get(q.id);
    if (!next) step.next.set(q.id, (next = { relation: q, next: new Map() }));
    followFiles(q, names, lookup, depth + 1, next, missing);
  }
}

// Whether an expression opens a page as a file: `.asFile()`, `.linksTo(…)` or `file(…)`.
function opensFiles(e: Expr): boolean {
  let found = false;
  walk(e, (x) => {
    if (x.kind !== "call") return;
    if (x.callee.kind === "ident" && x.callee.name === "file") found = true;
    if (x.callee.kind === "member" && ["asFile", "linksTo"].includes(x.callee.property)) {
      found = true;
    }
  });
  return found;
}

// Every name an expression reads off a value (`.Project`, `["Project"]`), and its strings.
function namesIn(e: Expr): Set<string> {
  const out = new Set<string>();
  walk(e, (x) => {
    if (x.kind === "member") out.add(x.property);
    else if (x.kind === "literal" && typeof x.value === "string") out.add(x.value);
  });
  return out;
}

function walk(e: Expr, visit: (x: Expr) => void) {
  visit(e);
  switch (e.kind) {
    case "member":
      walk(e.object, visit);
      break;
    case "index":
      walk(e.object, visit);
      walk(e.index, visit);
      break;
    case "call":
      walk(e.callee, visit);
      for (const a of e.args) walk(a, visit);
      break;
    case "unary":
      walk(e.arg, visit);
      break;
    case "binary":
      walk(e.left, visit);
      walk(e.right, visit);
      break;
    case "list":
      for (const i of e.items) walk(i, visit);
      break;
    default:
      break;
  }
}

// What a view over `properties` reads through relations: every relation (their cells show the
// related titles), and what its rollups and formulas reach further.
export function planRelated(
  properties: readonly PropertyLike[],
  lookup: Lookup,
  missing?: Set<string>,
): RelatedPlan {
  const out: RelatedPlan = new Map();
  needsOf(properties, properties, lookup, 0, new Set(), out, missing);
  return out;
}

// The schemas of the collections a view's rollups evaluate formulas or rollups in, collection by
// collection, hop by hop (one `load` per hop). `targets`: the rollup targets already resolved.
export async function resolveSchemas<P extends PropertyLike & { databaseId: string }>(
  properties: readonly PropertyLike[],
  targets: readonly PropertyLike[],
  load: (databaseIds: string[]) => Promise<readonly P[]>,
): Promise<P[]> {
  const schemas = new Map<string, P[]>();
  const lookup = { targets: new Map(targets.map((t) => [t.id, t])), schemas };
  for (let hop = 0; hop <= MAX_HOPS; hop++) {
    const missing = new Set<string>();
    planRelated(properties, lookup, missing);
    if (missing.size === 0) break;
    for (const id of missing) schemas.set(id, []);
    for (const p of await load([...missing])) schemas.get(p.databaseId)?.push(p);
  }
  return [...schemas.values()].flat();
}

// The query a view of `database` runs, with its live rollup targets and the schemas they reach
// (`resolveSchemas`). `load` reads live properties: by id, and of whole collections.
export async function viewQueryOf(
  definition: { database: Database; properties: readonly DatabaseProperty[] },
  view: Pick<
    ViewQuery,
    "config" | "window" | "rowId" | "me" | "now" | "today" | "timeZone" | "aggregates"
  >,
  load: {
    byId(ids: string[]): Promise<readonly DatabaseProperty[]>;
    ofDatabases(databaseIds: string[]): Promise<readonly DatabaseProperty[]>;
    people?(workspaceId: string): Promise<readonly PersonName[]>;
  },
): Promise<ViewQuery> {
  const { database, properties } = definition;
  const targetIds = properties.flatMap((p) =>
    p.type === "rollup" && p.config.rollup ? [p.config.rollup.targetPropertyId] : [],
  );
  const targets = targetIds.length > 0 ? [...(await load.byId(targetIds))] : [];
  const { sorts, groupBy, subGroupBy } = view.config;
  const ordering = new Set([...sorts, groupBy, subGroupBy].map((by) => by?.propertyId));
  const named = properties.some((p) => PEOPLE.has(p.type) && ordering.has(p.id));
  const people = named ? await load.people?.(database.workspaceId) : undefined;
  return {
    workspaceId: database.workspaceId,
    databaseId: database.id,
    properties,
    targets,
    schemas: await resolveSchemas(properties, targets, load.ofDatabases),
    databaseFilter: view.rowId ? null : database.config.filter,
    templateIds: view.rowId ? [] : database.config.templateIds,
    ...(people ? { people } : {}),
    ...view,
    ...(view.rowId ? { config: { ...view.config, filter: null, limit: null } } : {}),
  };
}

export function schemaMap(
  properties: readonly (PropertyLike & { databaseId: string })[],
): Map<string, PropertyLike[]> {
  const out = new Map<string, PropertyLike[]>();
  for (const p of properties) {
    const list = out.get(p.databaseId);
    if (list) list.push(p);
    else out.set(p.databaseId, [p]);
  }
  return out;
}

const idsOf = (row: RowDoc, relation: PropertyLike): string[] => {
  const v = cellValue(row, relation);
  return Array.isArray(v) ? (v as string[]) : [];
};

// The live documents `plan` reaches from `rows`: one `load` (live documents among these ids, in
// any order) per hop.
export async function loadRelated(
  rows: readonly RowDoc[],
  plan: RelatedPlan,
  load: (ids: string[]) => Promise<readonly RowDoc[]>,
): Promise<Map<string, RowDoc>> {
  const related = new Map<string, RowDoc>();
  const tried = new Set<string>();
  let frontier: { rows: readonly RowDoc[]; plan: RelatedPlan }[] = [{ rows, plan }];
  while (frontier.length > 0) {
    const ids = new Set<string>();
    for (const f of frontier) {
      for (const step of f.plan.values()) {
        for (const row of f.rows) {
          for (const id of idsOf(row, step.relation)) if (!tried.has(id)) ids.add(id);
        }
      }
    }
    if (ids.size > 0) {
      for (const id of ids) tried.add(id);
      for (const d of await load([...ids])) related.set(d.id, d);
    }
    // Rows reached through the same step share its plan: group by it.
    const next = new Map<RelatedPlan, Map<string, RowDoc>>();
    for (const f of frontier) {
      for (const step of f.plan.values()) {
        if (step.next.size === 0) continue;
        let reached = next.get(step.next);
        if (!reached) next.set(step.next, (reached = new Map()));
        for (const row of f.rows) {
          for (const id of idsOf(row, step.relation)) {
            const d = related.get(id);
            if (d) reached.set(d.id, d);
          }
        }
      }
    }
    frontier = [...next].map(([p, reached]) => ({ plan: p, rows: [...reached.values()] }));
  }
  return related;
}

// The evaluation context of a native view query, given the related documents.
export function queryContext(q: ViewQuery, related: ReadonlyMap<string, RowDoc>): ViewContext {
  return {
    properties: q.properties,
    related,
    targets: new Map(q.targets.map((t) => [t.id, t])),
    schemas: schemaMap(q.schemas ?? []),
    ...(q.people ? { people: new Map(q.people.map(({ id, name }) => [id, name])) } : {}),
    me: q.me,
    now: Date.parse(q.now),
    today: q.today,
    ...(q.timeZone ? { timeZone: q.timeZone } : {}),
  };
}

// The related documents a native view query needs for `rows` (the window, or every row when the
// view runs in JavaScript), and those an explicit order of groups names, through the engine's `load`.
export async function queryRelated(
  q: ViewQuery,
  rows: readonly RowDoc[],
  loadPages: (ids: string[]) => Promise<readonly RowDoc[]>,
): Promise<Map<string, RowDoc>> {
  // A file may have any text where a relation's pages go: no store is asked for a page of that name.
  const load = async (ids: readonly string[]) => {
    const pages = ids.filter(isUuid);
    return pages.length > 0 ? loadPages(pages) : [];
  };
  const lookup = {
    targets: new Map(q.targets.map((t) => [t.id, t])),
    schemas: schemaMap(q.schemas ?? []),
  };
  const related = await loadRelated(rows, planRelated(q.properties, lookup), load);
  const listed = [q.config.groupBy, q.config.subGroupBy].flatMap((g) =>
    g?.order && q.properties.some((p) => p.id === g.propertyId && p.type === "relation")
      ? g.order.filter((id): id is string => id !== null && !related.has(id))
      : [],
  );
  if (listed.length > 0) for (const d of await load([...new Set(listed)])) related.set(d.id, d);
  return related;
}
