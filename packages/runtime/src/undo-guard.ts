import {
  actorRef,
  DatabaseConfig,
  isStoredType,
  LydieError,
  PropertyConfig,
  renameOptionsInView,
  ViewConfig,
  viewTypeOf,
} from "@lydie/contract";
import type { DatabaseProperty, InverseStep, SchemaRewrite } from "@lydie/contract";

import { automationMarkOf } from "./database/automations.ts";
import { touchesOf } from "./history.ts";
import {
  GIVEN,
  hash,
  isNumber,
  isWhole,
  markIn,
  markOf,
  noted,
  own,
  placeOf,
  placesIn,
  placesMarked,
  plain,
  rowsOf,
  WHOLE,
  withoutFormerNames,
} from "./places.ts";
import type { Marked, Notes, Table, Written } from "./places.ts";
import type { DbRead, DbTx, HistoryRow } from "./ports.ts";
import { bodyVersion } from "./text.ts";

// An undo puts back a value it knows to be older. What it overwrites has to be what the change it undoes
// left there: anything else was written since, by someone else, and is not this undo's to take away.

type Input = Record<string, unknown>;
type Row = Record<string, unknown> | null | undefined;

const pick = (row: Row, keys: readonly string[]) =>
  Object.fromEntries(keys.map((key) => [key, own(row, key)]));

// undefined for a row that is gone: whatever would write it says so.
const from = (row: object | null | undefined, keys: readonly string[]) =>
  row ? pick(row as Input, keys) : undefined;

type Settings = { safeParse(value: unknown): { success: boolean; data?: unknown } };

// Settings as every store and version reads them. SQLite's are completed when they are read, Postgres
// gives them as they were stored: without what was added since, and with what is gone. Only what is not
// the default counts, so that one more setting changes no fingerprint.
function settings(schema: Settings, stored: unknown): Input {
  const standard = schema.safeParse({}).data as Input;
  const parsed = schema.safeParse(stored ?? {});
  const read = (parsed.success ? parsed.data : standard) as Input;
  const text = (value: unknown) => JSON.stringify(plain(value));
  return Object.fromEntries(
    Object.entries(read).filter(([key, value]) => text(value) !== text(standard[key])),
  );
}
type Kind = "database" | "property" | "view";
const SCHEMAS: Record<Kind, Settings> = {
  database: DatabaseConfig,
  property: PropertyConfig,
  view: ViewConfig,
};
function read<T extends object>(kind: Kind, row: T | null | undefined): Input | null {
  if (!row) return null;
  const { config, type } = row as Input;
  return {
    ...(row as Input),
    ...(kind === "view" ? { type: viewTypeOf(type) } : {}),
    config: withoutFormerNames(settings(SCHEMAS[kind], config)),
  };
}

// By id: how text sorts is the store's.
const parts = (kind: Kind, rows: readonly { id: string }[] = [], keys: readonly string[]) =>
  [...rows].sort((a, b) => (a.id < b.id ? -1 : 1)).map((row) => pick(read(kind, row), keys));

const SETTINGS = ["type", "key", "config"];
const DEFINITION = ["id", "name", "sortKey", ...SETTINGS];

const partOf = (table: Table, row: object | null | undefined) =>
  pick(read(table === "views" ? "view" : "property", row), DEFINITION);

// The present value of all that running `op` would write; undefined: it writes no value over another.
async function present(tx: DbRead, op: string, input: Input): Promise<unknown> {
  const id = input.id as string;
  const doc = async (keys: readonly string[]) => from(await tx.docs.get(id), keys);
  const property = async (keys: readonly string[]) =>
    from(read("property", await tx.databases?.property(id)), keys);
  const view = async (keys: readonly string[]) =>
    from(read("view", await tx.databases?.view(id)), keys);
  switch (op) {
    case "doc.rename":
      return doc(["title"]);
    case "doc.move":
      return doc(["parentId", "sortKey"]);
    case "doc.updateBody":
    case "doc.restoreVersion":
      return bodyVersion((await tx.bodies.get(id))?.markdown ?? "");
    case "doc.setProperties": {
      const page = await doc(["properties"]);
      if (!page) return undefined;
      const keys = [...Object.keys(input.set as Input), ...(input.unset as string[])];
      return pick(page.properties as Row, [...new Set(keys)].sort());
    }
    case "database.setValues":
      return rowValues(tx, input);
    case "database.update": {
      const database = read("database", await tx.databases?.get(id));
      return from(
        database?.config as Row,
        Object.keys(input).filter((key) => key !== "id" && key !== "exact"),
      );
    }
    case "database.setOwner":
      return from(read("database", await tx.databases?.get(id))?.config as Row, ["owner"]);
    case "database.setDefinition": {
      const store = tx.databases;
      return {
        config: read("database", await store?.get(id))?.config,
        properties: parts("property", await store?.properties(id), DEFINITION),
        views: parts("view", await store?.views(id), DEFINITION),
      };
    }
    case "database.renameProperty":
      return property(["name"]);
    case "database.moveProperty":
      return property(["sortKey"]);
    case "database.updateProperty":
    case "database.changePropertyType":
      return property(SETTINGS);
    case "database.renameView":
      return view(["name"]);
    case "database.moveView":
      return view(["sortKey"]);
    case "database.updateView": {
      const found = await view(["type", "config"]);
      if (!found) return undefined;
      return {
        ...("type" in input ? { type: found.type } : {}),
        config: pick(found.config as Row, Object.keys(input.config as Input)),
      };
    }
    case "thread.edit":
      return from(await tx.threads?.get(id), ["body"]);
    case "thread.setAnchor":
      return from(await tx.threads?.get(id), ["anchor"]);
    case "thread.resolve":
      return Boolean((await tx.threads?.get(id))?.resolvedAt);
    case "workspace.rename":
      return pick(await tx.workspaces?.get(input.workspaceId as string), [
        ...["name", "slug"].filter((key) => key in input),
      ]);
    default:
      return undefined;
  }
}

async function rowValues(tx: DbRead, input: Input): Promise<RowValues> {
  type Update = { rowId: string; set?: Input; unset?: string[] };
  const updates = (input.updates as Update[] | undefined) ?? [];
  const properties =
    (await tx.databases?.properties(input.databaseId as string, { includeDeleted: true })) ?? [];
  const keys = new Map(properties.map((p) => [p.id, p.key]));
  const known = new Map<string, unknown>();
  for (const row of await tx.docs.getMany(updates.map((u) => u.rowId)))
    known.set(row.id, row.properties);
  return updates.map(({ rowId, set = {}, unset = [] }) => {
    const ids = [...new Set([...Object.keys(set), ...unset])].sort();
    const values = known.get(rowId) as Row;
    return [rowId, Object.fromEntries(ids.map((id) => [id, own(values, keys.get(id) ?? "")]))];
  });
}

async function fingerprint(
  tx: DbRead,
  op: string,
  input: unknown,
  rewrite?: SchemaRewrite,
): Promise<string | null> {
  let value = await present(tx, op, input as Input);
  if (isNumbering(op, rewrite)) value = withoutNumbers(value as RowValues, rewrite!.propertyId);
  return value === undefined ? null : hash(value);
}

// A new ID property gives the rows numbers in the order they were made. The server has times of its own,
// and rows this device has not seen, and may give others: they come back with the next sync. Any number
// there is one given out; anything else was written by someone.
type RowValues = [string, Input][];
const isNumbering = (op: string, rewrite?: SchemaRewrite) =>
  op === "database.setValues" && rewrite?.reason === "uniqueId";
const withoutNumbers = (rows: RowValues, propertyId: string): RowValues =>
  rows.map(([id, values]) => [
    id,
    isNumber(values[propertyId]) ? { ...values, [propertyId]: "a number" } : values,
  ]);

// Operations whose inverse takes away what did not exist before: nobody else has written there yet.
// (database.create may bring back an earlier schema.)
const MAKES =
  /^(?!database\.create$).*\.(create|createView|reply|addProperty|duplicateView|updateProperty)$/;

// For the journal, on the first step: what the operation left. `taken`: for each step that takes something
// away or brings it back, what others had written there.
export async function withLeft(
  tx: DbRead,
  operation: string,
  steps: readonly InverseStep[],
  by: string,
  written: Written,
): Promise<InverseStep[]> {
  const [first, ...rest] = steps;
  if (!first) return [];
  const given = new Set<string>();
  for (const { op, input, rewrite } of steps) {
    if (!isNumbering(op, rewrite)) continue;
    const key = (await tx.databases?.property(rewrite!.propertyId))?.key;
    for (const { rowId } of (input as { updates: { rowId: string }[] }).updates)
      given.add(`${rowId} ${key}`);
  }
  // `checkTaken` looks at what the others take away.
  if (steps.some(({ op }) => !(op in TAKEN)))
    for (const table of ["properties", "views"] as const)
      for (const [id, isThere] of written.get(table)?.get("there") ?? []) {
        const row = table === "views" ? tx.databases?.view(id) : tx.databases?.property(id);
        if (isThere) noted(written, table, id, WHOLE, partOf(table, await row));
      }
  const at = placesIn(
    written,
    steps,
    (table, id, field) => table === "cells" && given.has(`${id} ${field}`),
  );
  const taken: (string | null)[] = [];
  for (const { op, input } of steps)
    taken.push(
      op in TAKEN && !MAKES.test(operation) ? hash(await ofOthers(tx, op, input, [by])) : null,
    );
  const columns = await columnsOf(tx, steps, written);
  return [
    {
      ...first,
      left: {
        by,
        at,
        ...(steps.some(({ op }) => op in TAKEN) ? { taken } : {}),
        ...(Object.keys(columns).length > 0 ? { columns } : {}),
      },
    },
    ...rest,
  ];
}

const WHAT: [RegExp, string][] = [
  [/^documents \S+ title$/, "the title was"],
  [/^documents \S+ (parentId|sortKey)$/, "its place was"],
  [/^cells /, "a value was"],
  [/^bodies /, "the text was"],
  [/^workspaces /, "the name was"],
];
const newer = (place: string) =>
  new LydieError(
    "conflict",
    `${WHAT.find(([places]) => places.test(place))?.[1] ?? "it was"} changed again since`,
    { details: { changedSince: true } },
  );

type Steps = readonly InverseStep[];

// Each step with what its change left there, as the first step of each operation's says it.
const recorded = (steps: Steps) =>
  steps.flatMap(({ left }, at) =>
    (left?.taken ?? []).flatMap((value, i) => {
      const step = steps[at + i];
      return step ? [{ step, value, by: left!.by }] : [];
    }),
  );

// Properties the step takes away.
const takesColumn = ({ op, input }: InverseStep, id: string) =>
  op === "database.deleteProperty"
    ? (input as { id: string }).id === id
    : op === "database.setDefinition" &&
      !(input as { definition: { properties: { id: string }[] } }).definition.properties.some(
        (property) => property.id === id,
      );

// What the rows hold under each property an operation made or brought back. Numbers given out are not looked at
// (`isNumbering`), nor is what is worked out.
async function columnsOf(
  tx: DbRead,
  steps: Steps,
  written: Written,
): Promise<Record<string, string | null>> {
  const columns: Record<string, string | null> = {};
  for (const [id, isThere] of written.get("properties")?.get("there") ?? [])
    if (isThere && steps.some((step) => takesColumn(step, id))) {
      const held = await heldIn(tx, id);
      if (held) columns[id] = held.length > 0 ? hash(held) : null;
    }
  return columns;
}

async function heldIn(tx: DbRead, propertyId: string, limit?: number) {
  const property = await tx.databases?.property(propertyId);
  if (!property || !isStoredType(property.type) || property.type === "uniqueId") return null;
  return (await tx.databases!.column?.(property.databaseId, property.key, limit)) ?? null;
}

// Refuses to take a property away from under what was filled in since. One's own values have been undone by then:
// what is left is someone else's, or from another window. Before the first step of the change's inverse, as the
// others may put values back.
async function checkColumns(tx: DbRead, { left }: InverseStep) {
  for (const [id, had] of Object.entries(left?.columns ?? {})) {
    const held = await heldIn(tx, id, had === null ? 1 : undefined);
    if (held && held.length > 0 && hash(held) !== had) throw newer("cells ");
  }
}

// Names options lose when a step puts their property back as it was. Redoing a change that left options out,
// those are not counted: the change itself took them from the rows that had them.
async function namesLost(tx: DbRead, { op, input }: InverseStep, redoes: boolean) {
  type Back = { id: string; config?: PropertyConfig };
  const { definition, ...one } = input as Back & { definition?: { properties: Back[] } };
  const back =
    op === "database.updateProperty"
      ? [one]
      : op === "database.setDefinition"
        ? (definition?.properties ?? [])
        : [];
  const lost: { property: DatabaseProperty; names: Set<string> }[] = [];
  for (const { id, config } of back) {
    const property = config?.options && (await tx.databases?.property(id));
    if (!property || property.deletedAt) continue;
    const kept = new Set(config.options!.map((o) => o.name));
    const ids = new Set(config.options!.map((o) => o.id));
    const gone = (property.config.options ?? []).filter(
      (o) => !kept.has(o.name) && (!redoes || ids.has(o.id)),
    );
    if (gone.length > 0) lost.push({ property, names: new Set(gone.map((o) => o.name)) });
  }
  return lost;
}

// Refuses to take an option, or the name it got, away from what someone else gave it to since. `later`: the
// steps still to come, which put their own rows and views back.
async function checkOptions(tx: DbRead, step: InverseStep, later: Steps, redoes: boolean) {
  const store = tx.databases;
  if (!store) return;
  for (const { property: p, names } of await namesLost(tx, step, redoes)) {
    const rows = new Set<string>();
    const views = new Set<string>();
    for (const { op, input } of later) {
      const { id, updates } = input as { id?: string; updates?: { rowId: string }[] };
      if (op === "database.setValues") for (const { rowId } of updates ?? []) rows.add(rowId);
      if (op === "database.updateView") views.add(id!);
      if (op === "doc.delete") rows.add(id!);
    }
    for (const row of await tx.docs.children(p.workspaceId, p.databaseId))
      if (
        !rows.has(row.id) &&
        [own(row.properties, p.key)].flat().some((v) => names.has(String(v)))
      )
        throw newer("cells ");
    if (step.op === "database.setDefinition") continue;
    const other = new Map([...names].map((name) => [name, ""]));
    for (const view of await store.views(p.databaseId))
      if (!views.has(view.id) && renameOptionsInView(view.config, p.id, other) !== view.config)
        throw newer("views ");
  }
}

// Refuses the step of an undo that would take away, or bring back, what someone else wrote to since.
// Right before it runs: what is inside a page by then is what goes with it.
export async function checkTaken(
  tx: DbTx,
  steps: Steps,
  step: InverseStep,
  actor: string,
  // Steps done since, when this one is not the last: what they wrote to is in use, also by oneself.
  later: readonly { inverse: Steps }[] = [],
  // The journal entry `step` undoes; known for one made since the app started.
  since: string | undefined = madeIn.get(step),
  redoes = false,
): Promise<void> {
  await checkColumns(tx, step);
  await checkOptions(tx, step, steps.slice(steps.indexOf(step) + 1), redoes);
  if (!(step.op in TAKEN)) return;
  const left = recorded(steps).find((known) => known.step === step);
  if (!left) return;
  const { value, by } = left;
  if (later.length > 0) {
    const used = new Set(
      later
        .flatMap(({ inverse }) => touchesOf("", null, inverse))
        .map((touch) => touch.split("|")[0]!),
    );
    const taken = await partsOf(tx, step.op, (step.input as { id: string }).id);
    if (taken.some(({ id }) => used.has(id))) throw newer(step.op);
  }
  const others = await ofOthers(tx, step.op, step.input, [by, actor], since);
  // What was there already counts only as far as it can be told: for one's own change.
  const same = value !== null && (actor !== by || value === hash(others));
  if (others.length > 0 && !same) throw newer(step.op);
}

// Who else had signed a row when it was written over, and in which operation: a row names only its last
// writer, so a write of one's own hides what someone else wrote before it. Kept while the app runs, as the
// undo stacks are.
export type Signed = { updatedBy?: string | null; updatedAt?: string };
export type Authors = Map<string, Map<string, { at: string; coveredIn: string }>>;
const AUTHORS_MAX = 20_000;
export const authorsIn = new WeakMap<DbRead, Authors>();
// Which operation an inverse undoes: a step can be of several, with someone else's write between them.
export const madeIn = new WeakMap<InverseStep, string>();

export function createAuthors(): {
  // Before a row that `was` is signed by someone in an operation.
  signed(row: string, was: Signed, by: unknown, operationId: string): void;
  covered: Authors;
} {
  const covered: Authors = new Map();
  return {
    covered,
    signed(row, { updatedBy, updatedAt = "" }, by, operationId) {
      if (!by || !updatedBy || updatedBy === by) return;
      const others = covered.get(row) ?? new Map<string, { at: string; coveredIn: string }>();
      covered.set(row, others.set(updatedBy, { at: updatedAt, coveredIn: operationId }));
      if (covered.size > AUTHORS_MAX) covered.delete(covered.keys().next().value!);
    },
  };
}

// What the host made of a value just written (`ExecuteOptions.tidies`), by the place and the value it was, and in
// which operation. Kept while the app runs: the undo stacks live no longer.
export type Tidied = Map<string, { now: string; in: string }[]>;
const TIDIED_MAX = 1000;

// Places that hold what one's own change had left there once, and someone else has put back: an undo found
// nothing to do, or was refused. The undos after it must not take that for one's own. Until one writes there.
export type Theirs = Set<string>;
const THEIRS_MAX = 10_000;
function addTheirs(theirs: Theirs, places: Iterable<string>) {
  for (const place of places) theirs.add(place);
  for (const place of theirs) {
    if (theirs.size <= THEIRS_MAX) break;
    theirs.delete(place);
  }
}
const nameOf = ({ table, id, field }: Marked) => `${table} ${id} ${field}`;

type Left = {
  left: NonNullable<InverseStep["left"]>;
  rows: Map<string, number>;
  // The operation that left it; undefined: from before the app started.
  since: string | undefined;
};
function leftsOf(steps: Steps, since?: string): Left[] {
  const firsts = steps.flatMap(({ left }, i) => (left ? [i] : []));
  return firsts.map((first, i) => ({
    left: steps[first]!.left!,
    rows: rowsOf(steps.slice(first, firsts[i + 1])),
    since: since ?? madeIn.get(steps[first]!),
  }));
}

// Looks at each place an undo writes, right before it is written, and refuses one that does not hold what the
// change left there, or that the change did not write.
export function createGuard(tidied: Tidied, theirs: Theirs, isOwn: boolean, holds: Notes["holds"]) {
  // What is undone, operation by operation, and which one it is at.
  let lefts: Left[] = [];
  let at = 0;
  let step: InverseStep | undefined;
  let tidying: [string, { now: string; in: string }][] = [];
  // Its places that need no other look: after a first write they hold what the undo itself put there.
  let looked = new Set<string>();
  // Of operations whose turn comes: one before them may fill in what is theirs, as a relation brought back
  // fills in both ends. By operation.
  let ahead = new Map<number, Set<string>>();
  // Of operations undone by now, what they had written and their undo did not have to: someone else had put
  // the older value there already, and it is theirs.
  let taken = new Set<string>();
  const isLeft = (known: string, place: string, was: unknown, since = "") => {
    if (known === GIVEN && isNumber(was)) return true;
    // It may have been put in order more than once. What it was before is not what is left there: someone who
    // wrote that again means it.
    let [value, at] = [known, since];
    for (let i = 0; i < 5; i++) {
      const next = tidied.get(`${place} ${value}`)?.find((each) => each.in > at);
      if (!next) break;
      [value, at] = [next.now, next.in];
    }
    return value === markOf(was);
  };
  // Those the operation undone last had written, that its undo did not have to write, and that hold something
  // else by now. One that holds what was left there went to the trash with its page.
  const passOver = () => {
    const last = lefts[at];
    if (!last?.left.at) return;
    for (const marked of placesMarked(last.left.at, last.rows)) {
      const place = nameOf(marked);
      if (looked.has(place) || marked.field === WHOLE) continue;
      const held = holds(marked.table, marked.id, marked.field);
      if (held && !isLeft(marked.mark, place, held.value, last.since)) taken.add(place);
    }
  };
  // Of all that is undone in this transaction, and what is one's own again.
  let found = new Set<string>();
  let rewritten: string[] = [];
  const knownAt = (i: number, table: Table, id: string, field: string) => {
    const { left, rows } = lefts[i]!;
    return left.at && markIn(left.at, rows, table, id, field);
  };
  return {
    // The inverse that is about to run; none: nothing is undone any more.
    begin(steps: Steps, since?: string) {
      passOver();
      for (const place of taken) found.add(place);
      lefts = leftsOf(steps, since);
      at = 0;
      looked = new Set();
      ahead = new Map();
      taken = new Set();
    },
    // Before each of its steps.
    expect(next: InverseStep) {
      const { left } = next;
      step = next;
      if (!left || left === lefts[at]?.left) return;
      do {
        passOver();
        looked = ahead.get(++at) ?? new Set();
      } while (at < lefts.length && lefts[at]!.left !== left);
    },
    wrote(table: Table, id: string, field: string, was: unknown) {
      if (lefts.length === 0) {
        if (isOwn && theirs.size > 0) rewritten.push(placeOf(table, id, field));
        return;
      }
      // From before places were noted.
      if (!lefts[at]?.left.at) return;
      if (isWhole(table, field)) {
        if (step && step.op in TAKEN) return void looked.add(placeOf(table, id, field));
        was = partOf(table, was as object);
        // Also one thing about it that someone else has put back.
        for (const place of [...taken, ...theirs])
          if (place.startsWith(`${table} ${id} `)) throw newer(place);
      }
      const place = placeOf(table, id, field);
      if (looked.has(place)) return;
      looked.add(place);
      let known = knownAt(at, table, id, field);
      let { since } = lefts[at]!;
      for (let i = at + 1; known === undefined && i < lefts.length; i++) {
        known = knownAt(i, table, id, field);
        ({ since } = lefts[i]!);
        if (known !== undefined) ahead.set(i, (ahead.get(i) ?? new Set()).add(place));
      }
      const refuse = () => {
        found.add(place);
        throw newer(place);
      };
      if (taken.has(place) || theirs.has(place)) refuse();
      // Where a page goes that comes back to a place that is gone: nobody could move it in the trash.
      const isBack = step?.op === "doc.restore" && id === (step.input as { id: string }).id;
      if (known === undefined && isBack && (field === "parentId" || field === "sortKey")) return;
      if (known === undefined || !isLeft(known, place, was, since)) refuse();
    },
    tidied(
      table: Table,
      id: string,
      field: string,
      was: unknown,
      now: unknown,
      operationId: string,
    ) {
      const key = `${placeOf(table, id, field)} ${markOf(was)}`;
      tidying.push([key, { now: markOf(now), in: operationId }]);
    },
    // The undo was refused, and is off the stack.
    refused() {
      passOver();
      addTheirs(theirs, [...found, ...taken]);
    },
    committed() {
      for (const place of rewritten) theirs.delete(place);
      addTheirs(theirs, found);
      [found, rewritten] = [new Set(), []];
      for (const [key, to] of tidying) {
        const known = tidied.get(key) ?? [];
        if (known.length === 0 && tidied.size >= TIDIED_MAX)
          tidied.delete(tidied.keys().next().value!);
        tidied.set(key, [...known.slice(-20), to]);
      }
      tidying = [];
    },
  };
}
export type Guard = ReturnType<typeof createGuard>;
export const guardIn = new WeakMap<DbTx, Guard>();

// Taking away what was made, or bringing back what was trashed, overwrites no value: what counts is
// what others wrote there. `true`: among what is in the trash.
const TAKEN: Record<string, boolean> = {
  "doc.delete": false,
  "doc.restore": true,
  "database.delete": false,
  "database.restore": true,
  "database.deleteProperty": false,
  "database.restoreProperty": true,
  "database.deleteView": false,
  "database.restoreView": true,
  "attachment.delete": false,
  "attachment.restore": true,
  "thread.delete": false,
  "thread.restore": true,
};

// Whether undoing it puts something in the trash. What a rule made of a change does not count: whoever made the
// change cannot know.
export const takesAway = ({ input, inverse }: Pick<HistoryRow, "input" | "inverse">) =>
  !automationMarkOf(input)?.by && (inverse ?? []).some(({ op }) => TAKEN[op] === false);

type Part = { id: string; updatedBy?: string | null; updatedAt: string; deletedAt: string | null };

async function partsOf(tx: DbRead, op: string, id: string): Promise<(Part & { table: Table })[]> {
  const store = tx.databases;
  const written = (table: Table, rows: readonly (Part | null | undefined)[] = []) =>
    rows.flatMap((row) => (row ? [{ ...row, table }] : []));
  const partsOfDatabase = async (at = id) => {
    const database = await store?.get(at);
    if (!store || !database || database.deletedAt) return [];
    return [
      ...written("databases", [database]),
      ...written("properties", await store.properties(at)),
      ...written("views", await store.views(at)),
    ];
  };
  switch (op) {
    case "doc.delete": {
      const doc = await tx.docs.get(id);
      if (!doc || doc.deletedAt) return [];
      const docs = [doc, ...(await tx.docs.descendants(id))];
      const parts = written("documents", docs);
      for (const { id: documentId, workspaceId, deletedAt } of docs) {
        if (deletedAt) continue;
        const files = await tx.attachments?.list(workspaceId, { documentId });
        parts.push(
          ...written("attachments", files),
          ...written("threads", await tx.threads?.list(documentId)),
          ...(await partsOfDatabase(documentId)),
        );
      }
      return parts;
    }
    case "doc.restore":
      return written("documents", [await tx.docs.get(id)]);
    case "database.delete":
      return partsOfDatabase();
    case "database.restore":
      return written("databases", [await store?.get(id)]);
    case "database.deleteProperty":
    case "database.restoreProperty":
      return written("properties", [await store?.property(id)]);
    case "database.deleteView":
    case "database.restoreView":
      return written("views", [await store?.view(id)]);
    case "attachment.delete":
    case "attachment.restore":
      return written("attachments", [await tx.attachments?.get(id)]);
    default: {
      const thread = await tx.threads?.get(id);
      if (!thread || op === "thread.restore") return written("threads", [thread]);
      const all = await tx.threads!.list(thread.documentId);
      return written("threads", [thread, ...all.filter((t) => t.parentId === id)]);
    }
  }
}

// The rows a step of an undo writes to.
async function rowsWritten(tx: DbRead, { op, input }: InverseStep): Promise<Signed[]> {
  const { id, updates } = input as { id: string; updates?: { rowId: string }[] };
  const store = tx.databases;
  const found = async (): Promise<(Signed | null | undefined)[]> => {
    if (op in TAKEN) return partsOf(tx, op, id);
    if (op === "database.setValues")
      return tx.docs.getMany((updates ?? []).map(({ rowId }) => rowId));
    if (op === "database.setDefinition") return partsOf(tx, "database.delete", id);
    if (/^database\..*Property/.test(op)) return [await store?.property(id)];
    if (/^database\..*View$/.test(op)) return [await store?.view(id)];
    if (op.startsWith("database.")) return [await store?.get(id)];
    if (op.startsWith("thread.")) return [await tx.threads?.get(id)];
    if (op.startsWith("doc.")) return [await tx.docs.get(id)];
    return [];
  };
  return (await found()).flatMap((row) => row ?? []);
}

// Entries from before the journal noted what a change left, of which only the rows' last writers can tell
// whether someone else wrote there since. That refuses too much where they wrote something else, and misses
// them where one of `entries`' authors wrote after them on another device. Such entries are pruned with the
// journal, so none is left a month after an update. Asked before anything is undone, which signs the rows.
export async function writtenByOthers(
  tx: DbRead,
  entries: readonly HistoryRow[],
): Promise<ReadonlySet<string>> {
  const own = new Set(entries.map(({ actor }) => actorRef(actor)));
  const others = new Set<string>();
  for (const { id, inverse } of entries) {
    if (!inverse || inverse.some(({ left }) => left?.at)) continue;
    for (const step of inverse)
      if ((await rowsWritten(tx, step)).some((row) => row.updatedBy && !own.has(row.updatedBy)))
        others.add(id);
  }
  return others;
}

// Sync writes a time as the server does: with a space, or more digits than the app's.
function moment(time: string): string {
  const at = new Date(time.replace(" ", "T"));
  return Number.isNaN(at.getTime()) ? time : at.toISOString();
}

// What others were the last to write of what `op` would take away or bring back.
async function ofOthers(
  tx: DbRead,
  op: string,
  input: unknown,
  own: readonly string[],
  // Also those whose names were covered after this operation.
  since?: string,
): Promise<string[]> {
  const parts = await partsOf(tx, op, (input as { id: string }).id);
  return parts
    .filter((part) => Boolean(part.deletedAt) === TAKEN[op])
    .flatMap(({ table, id, updatedBy, updatedAt }) => {
      const covered = since ? (authorsIn.get(tx)?.get(`${table} ${id}`) ?? []) : [];
      const authors = new Map(
        [...covered].flatMap(([author, { at, coveredIn }]) =>
          coveredIn > since! ? [[author, at] as const] : [],
        ),
      );
      if (updatedBy) authors.set(updatedBy, updatedAt);
      return [...authors]
        .filter(([author]) => !own.includes(author))
        .map(([author, at]) => `${id} ${author} ${moment(at)}`);
    })
    .sort();
}

// An undo is uploaded as an ordinary operation. In its input, beside the operation's own fields, it
// says what it found, so that the server refuses one that did not know of a newer change. Text is
// left out: documents merge it. So is what is taken away: the server's times are its own.
export const UNDO_KEY = "undo";
export const isUndone = (rawInput: unknown) => Boolean((rawInput as Input | null)?.[UNDO_KEY]);

export async function foundBy(
  tx: DbRead,
  op: string,
  input: unknown,
  rewrite?: SchemaRewrite,
): Promise<string | null> {
  if (op === "doc.updateBody" || op === "doc.restoreVersion") return null;
  if (isNumbering(op, rewrite)) {
    // Nothing is said of numbers given out: the server cannot tell them from others, and may have others.
    const rows = await rowValues(tx, input as Input);
    if (rows.some(([, values]) => isNumber(values[rewrite!.propertyId]))) return null;
  }
  return fingerprint(tx, op, input);
}

const PLACE: Record<string, string> = {
  "doc.rename": "documents - title",
  "doc.move": "documents - parentId",
  "doc.setProperties": "cells ",
  "database.setValues": "cells ",
  "workspace.rename": "workspaces ",
};
export async function checkFound(tx: DbRead, op: string, rawInput: unknown, input: unknown) {
  const mark = (rawInput as Input | null)?.[UNDO_KEY] as { found?: unknown } | null | undefined;
  if (typeof mark?.found !== "string") return;
  const now = await foundBy(tx, op, input);
  if (now !== null && now !== mark.found) throw newer(PLACE[op] ?? op);
}
