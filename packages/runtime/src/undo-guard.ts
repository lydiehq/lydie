import {
  DatabaseConfig,
  LydieError,
  PropertyConfig,
  ViewConfig,
  viewTypeOf,
} from "@lydie/contract";
import type { InverseStep, SchemaRewrite } from "@lydie/contract";

import { automationMarkOf } from "./database/automations.ts";
import { touchesOf, touchesOverlap } from "./history.ts";
import type { DbRead, DbTx, HistoryRow } from "./ports.ts";
import { bodyVersion } from "./text.ts";

// An undo puts back a value it knows to be older. What it overwrites has to be what the change it undoes
// left there: anything else was written since, by someone else, and is not this undo's to take away.

// What documents were written as in this transaction, so that recording it reads nothing again.
export type Written = {
  docs: Map<string, Record<string, unknown>>;
  bodies: Map<string, string>;
};

type Input = Record<string, unknown>;
type Row = Record<string, unknown> | null | undefined;

const pick = (row: Row, keys: readonly string[]) =>
  Object.fromEntries(keys.map((key) => [key, row?.[key]]));

// undefined for a row that is gone: whatever would write it says so.
const from = (row: object | null | undefined, keys: readonly string[]) =>
  row ? pick(row as Input, keys) : undefined;

// The same for the same value, whatever the order of its keys, and with null as good as nothing.
export function plain(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(plain);
  if (!value || typeof value !== "object") return value;
  return Object.fromEntries(
    Object.entries(value)
      .filter(([, item]) => item !== null && item !== undefined)
      .sort(([a], [b]) => (a < b ? -1 : 1))
      .map(([key, item]) => [key, plain(item)]),
  );
}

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
    config: settings(SCHEMAS[kind], config),
  };
}

// By id: how text sorts is the store's.
const parts = (kind: Kind, rows: readonly { id: string }[] = [], keys: readonly string[]) =>
  [...rows].sort((a, b) => (a.id < b.id ? -1 : 1)).map((row) => pick(read(kind, row), keys));

const SETTINGS = ["type", "key", "config"];
const DEFINITION = ["id", "name", "sortKey", ...SETTINGS];

// The present value of all that running `op` would write; undefined: it writes no value over another.
async function present(tx: DbRead, op: string, input: Input, written?: Written): Promise<unknown> {
  const id = input.id as string;
  const doc = async (keys: readonly string[]) => {
    const noted = written?.docs.get(id);
    return from(noted && keys.every((key) => key in noted) ? noted : await tx.docs.get(id), keys);
  };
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
      return written?.bodies.get(id) ?? bodyVersion((await tx.bodies.get(id))?.markdown ?? "");
    case "doc.setProperties": {
      const page = await doc(["properties"]);
      if (!page) return undefined;
      const keys = [...Object.keys(input.set as Input), ...(input.unset as string[])];
      return pick(page.properties as Row, [...new Set(keys)].sort());
    }
    case "database.setValues":
      return rowValues(tx, input, written);
    case "database.update": {
      const database = read("database", await tx.databases?.get(id));
      return from(
        database?.config as Row,
        Object.keys(input).filter((key) => key !== "id" && key !== "exact"),
      );
    }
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

async function rowValues(tx: DbRead, input: Input, written?: Written): Promise<RowValues> {
  type Update = { rowId: string; set?: Input; unset?: string[] };
  const updates = (input.updates as Update[] | undefined) ?? [];
  const properties =
    (await tx.databases?.properties(input.databaseId as string, { includeDeleted: true })) ?? [];
  const keys = new Map(properties.map((p) => [p.id, p.key]));
  const known = new Map<string, unknown>();
  for (const { rowId } of updates) {
    const noted = written?.docs.get(rowId);
    if (noted && "properties" in noted) known.set(rowId, noted.properties);
  }
  const others = updates.map((u) => u.rowId).filter((rowId) => !known.has(rowId));
  if (others.length > 0)
    for (const row of await tx.docs.getMany(others)) known.set(row.id, row.properties);
  return updates.map(({ rowId, set = {}, unset = [] }) => {
    const ids = [...new Set([...Object.keys(set), ...unset])].sort();
    const values = known.get(rowId) as Row;
    return [rowId, Object.fromEntries(ids.map((id) => [id, values?.[keys.get(id) ?? ""]]))];
  });
}

async function fingerprint(
  tx: DbRead,
  op: string,
  input: unknown,
  written?: Written,
  rewrite?: SchemaRewrite,
): Promise<string | null> {
  let value = await present(tx, op, input as Input, written);
  if (isNumbering(op, rewrite)) value = withoutNumbers(value as RowValues, rewrite!.propertyId);
  return value === undefined ? null : hash(value);
}

// A new ID property gives the rows numbers in the order they were made. The server has times of its own,
// and rows this device has not seen, and may give others: they come back with the next sync. Any number
// there is one given out; anything else was written by someone.
type RowValues = [string, Input][];
const isNumbering = (op: string, rewrite?: SchemaRewrite) =>
  op === "database.setValues" && rewrite?.reason === "uniqueId";
const isNumber = (value: unknown) => typeof value === "number" && Number.isInteger(value);
const withoutNumbers = (rows: RowValues, propertyId: string): RowValues =>
  rows.map(([id, values]) => [
    id,
    isNumber(values[propertyId]) ? { ...values, [propertyId]: "a number" } : values,
  ]);

const hash = (value: unknown) => bodyVersion(JSON.stringify(plain(value)) ?? "");

// Operations whose inverse takes away what did not exist before: nobody else has written there yet.
// (database.create may bring back an earlier schema.)
const MAKES =
  /^(?!database\.create$).*\.(create|createView|reply|addProperty|duplicateView|updateProperty)$/;

// For the journal: what an operation left that its inverse overwrites. On the first step, for all of
// them, since each may change what the next one finds.
export async function withLeft(
  tx: DbRead,
  operation: string,
  steps: readonly InverseStep[],
  by: string,
  written: Written,
): Promise<InverseStep[]> {
  const [first, ...rest] = steps;
  if (!first) return [];
  const values: (string | null)[] = [];
  for (const { op, input, rewrite } of steps)
    values.push(
      op in TAKEN && !MAKES.test(operation)
        ? hash(await ofOthers(tx, op, input, [by]))
        : await fingerprint(tx, op, input, written, rewrite),
    );
  return [{ ...first, left: { by, values } }, ...rest];
}

const WHAT: Record<string, string> = {
  "doc.rename": "the title was",
  "doc.move": "its place was",
  "doc.updateBody": "the text was",
  "doc.restoreVersion": "the text was",
  "doc.setProperties": "a property was",
  "database.setValues": "a value was",
  "workspace.rename": "the name was",
};
const newer = (op: string) =>
  new LydieError("conflict", `${WHAT[op] ?? "it was"} changed again since`, {
    details: { changedSince: true },
  });

type Steps = readonly InverseStep[];

// Each step with what its change left there, as the first step of each operation's says it.
const recorded = (steps: Steps) =>
  steps.flatMap(({ left }, at) =>
    (left?.values ?? []).flatMap((value, i) => {
      const step = steps[at + i];
      return step ? [{ step, value, by: left!.by }] : [];
    }),
  );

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
): Promise<void> {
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
type Table = "documents" | "databases" | "properties" | "views" | "attachments" | "threads";
type Signed = { id: string; updatedBy?: string | null; updatedAt?: string };
export type Authors = Map<string, Map<string, { at: string; coveredIn: string }>>;
const AUTHORS_MAX = 20_000;
const authorsIn = new WeakMap<DbRead, Authors>();
// Which operation an inverse undoes: a step can be of several, with someone else's write between them.
export const madeIn = new WeakMap<InverseStep, string>();

export function rememberAuthors(tx: DbTx, authors: Authors, operationId: () => string): void {
  authorsIn.set(tx, authors);
  // Who had signed the rows this transaction has seen. What an operation writes to it has read before.
  const seen = new Map<string, Omit<Signed, "id">>();
  const see = (table: Table, row: Signed) => void seen.set(`${table} ${row.id}`, row);
  const noting =
    <A extends unknown[], R extends Signed | null | readonly Signed[]>(
      table: Table,
      read: (...args: A) => Promise<R>,
    ) =>
    async (...args: A): Promise<R> => {
      const found = await read(...args);
      for (const row of [found].flat() as (Signed | null)[]) if (row) see(table, row);
      return found;
    };
  async function signed(
    table: Table,
    writes: readonly { id: string; patch: Omit<Signed, "id"> }[],
    read: (ids: readonly string[]) => Promise<readonly (Signed | null)[]>,
  ) {
    const signing = writes.filter(({ patch }) => patch.updatedBy);
    const unseen = signing.map(({ id }) => id).filter((id) => !seen.has(`${table} ${id}`));
    if (unseen.length > 0) for (const row of await read(unseen)) if (row) see(table, row);
    for (const { id, patch } of signing) {
      const key = `${table} ${id}`;
      const { updatedBy, updatedAt = "" } = seen.get(key) ?? {};
      seen.set(key, patch);
      if (!updatedBy || updatedBy === patch.updatedBy) continue;
      const others: NonNullable<ReturnType<Authors["get"]>> = authors.get(key) ?? new Map();
      others.set(updatedBy, { at: updatedAt, coveredIn: operationId() });
      authors.set(key, others);
      if (authors.size > AUTHORS_MAX) authors.delete(authors.keys().next().value!);
    }
  }
  const { docs, databases, attachments, threads } = tx;
  tx.docs = {
    ...docs,
    get: noting("documents", docs.get),
    getMany: noting("documents", docs.getMany),
    children: noting("documents", docs.children),
    descendants: noting("documents", docs.descendants),
    async update(id, patch) {
      await signed("documents", [{ id, patch }], docs.getMany);
      return docs.update(id, patch);
    },
    async updateMany(updates) {
      await signed("documents", updates, docs.getMany);
      return docs.updateMany(updates);
    },
  };
  if (databases)
    tx.databases = {
      ...databases,
      get: noting("databases", databases.get),
      properties: noting("properties", databases.properties),
      property: noting("properties", databases.property),
      views: noting("views", databases.views),
      view: noting("views", databases.view),
      async update(id, patch) {
        await signed("databases", [{ id, patch }], async () => [await databases.get(id)]);
        return databases.update(id, patch);
      },
      async updateProperty(id, patch) {
        await signed("properties", [{ id, patch }], async () => [await databases.property(id)]);
        return databases.updateProperty(id, patch);
      },
      async updateView(id, patch) {
        await signed("views", [{ id, patch }], async () => [await databases.view(id)]);
        return databases.updateView(id, patch);
      },
    };
  if (attachments)
    tx.attachments = {
      ...attachments,
      get: noting("attachments", attachments.get),
      async update(id, patch) {
        await signed("attachments", [{ id, patch }], async () => [await attachments.get(id)]);
        return attachments.update(id, patch);
      },
    };
  if (threads)
    tx.threads = {
      ...threads,
      get: noting("threads", threads.get),
      list: noting("threads", threads.list),
      async update(id, patch) {
        await signed("threads", [{ id, patch }], async () => [await threads.get(id)]);
        return threads.update(id, patch);
      },
    };
}

// Refuses an undo that would overwrite another value than its change left. Pages also before the first
// step runs, since one may change more than its own (a relation brought back fills in both ends).
// Returns the steps that were looked at. A value an earlier step writes too is there only once that has
// run, and a definition holds all of its parts, so a schema is looked at in its turn (`checkRest`).
export async function checkValues(tx: DbTx, steps: Steps): Promise<Set<InverseStep>> {
  const seen = new Set<InverseStep>();
  const written: string[] = [];
  // Properties an operation before this one gives another key: until then theirs may be the values of
  // another property.
  const changed = new Set<string>();
  let before = new Set<string>();
  for (const { step, value } of recorded(steps)) {
    if (step.left) before = new Set(changed);
    if (step.op in TAKEN || (/^database\./.test(step.op) && step.op !== "database.setValues")) {
      const { id, key } = step.input as { id: string; key?: string };
      if (key !== undefined || step.op === "database.setDefinition") changed.add(id);
      continue;
    }
    const touches = touchesOf(step.op, step.input, [step]);
    const isLater = step.op === "database.setValues" && writes(step.input as Input, before);
    if (!isLater && !touchesOverlap(written, touches)) {
      seen.add(step);
      await checkValue(tx, step, value);
    }
    written.push(...touches);
  }
  return seen;
}

// A definition is known by its collection's id, and may change any property of it.
const writes = (input: Input, ids: ReadonlySet<string>) =>
  ids.has(input.databaseId as string) ||
  ((input.updates as { set?: Input; unset?: string[] }[] | undefined) ?? []).some(
    ({ set = {}, unset = [] }) => [...Object.keys(set), ...unset].some((id) => ids.has(id)),
  );

// The rest, as each operation's inverse begins at `steps[at]`: what all its steps overwrite.
export async function checkRest(
  tx: DbTx,
  steps: Steps,
  at: number,
  seen: ReadonlySet<InverseStep>,
): Promise<void> {
  const left = steps[at]?.left;
  if (!left) return;
  for (const { step, value } of recorded(steps.slice(at, at + left.values.length)))
    if (!seen.has(step)) await checkValue(tx, step, value);
}

async function checkValue(tx: DbTx, step: InverseStep, value: string | null) {
  if (step.op in TAKEN || value === null) return;
  const now = await asWritten(tx, step);
  if (now === null || now === value) return;
  const tidied = tidiedIn.get(tx);
  // It may have been put in order more than once.
  for (let left: string | undefined = value, i = 0; left !== undefined && i < 5; i++) {
    left = tidied?.get(placeOf(step.op, step.input, left));
    if (left === now) return;
  }
  throw newer(step.op);
}

// What the host made of a value just written (`ExecuteOptions.tidies`), by the value it was. Kept while
// the app runs: the undo stacks live no longer.
export type Tidied = Map<string, string>;
const TIDIED_MAX = 1000;
const tidiedIn = new WeakMap<DbTx, Tidied>();
export const knowTidied = (tx: DbTx, tidied: Tidied) => void tidiedIn.set(tx, tidied);

const placeOf = (op: string, input: unknown, value: string) =>
  `${op} ${String((input as Input).id)} ${value}`;

// Before such an operation runs; what it returns is called after it.
export async function tidying(tx: DbTx, op: string, input: unknown): Promise<() => Promise<void>> {
  const was = await fingerprint(tx, op, input);
  return async () => {
    const now = await fingerprint(tx, op, input);
    const tidied = tidiedIn.get(tx);
    if (!tidied || was === null || now === null || was === now) return;
    if (tidied.size >= TIDIED_MAX) tidied.delete(tidied.keys().next().value!);
    tidied.set(placeOf(op, input, was), now);
  };
}

// Rows the caller cannot see were written by a rewrite, and are read by one.
function asWritten(tx: DbTx, { op, input, rewrite }: InverseStep): Promise<string | null> {
  const read = () => fingerprint(tx, op, input, undefined, rewrite);
  return rewrite && tx.databases?.rewrite ? tx.databases.rewrite(rewrite, read) : read();
}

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
  const databaseParts = async () => {
    const database = await store?.get(id);
    if (!store || !database || database.deletedAt) return [];
    return [
      ...written("databases", [database]),
      ...written("properties", await store.properties(id)),
      ...written("views", await store.views(id)),
    ];
  };
  switch (op) {
    case "doc.delete": {
      const doc = await tx.docs.get(id);
      if (!doc || doc.deletedAt) return [];
      return [
        ...written("documents", [doc, ...(await tx.docs.descendants(id))]),
        ...written("threads", await tx.threads?.list(id)),
        ...(await databaseParts()),
      ];
    }
    case "doc.restore":
      return written("documents", [await tx.docs.get(id)]);
    case "database.delete":
      return databaseParts();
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

export async function checkFound(tx: DbRead, op: string, rawInput: unknown, input: unknown) {
  const mark = (rawInput as Input | null)?.[UNDO_KEY] as { found?: unknown } | null | undefined;
  if (typeof mark?.found !== "string") return;
  const now = await foundBy(tx, op, input);
  if (now !== null && now !== mark.found) throw newer(op);
}
