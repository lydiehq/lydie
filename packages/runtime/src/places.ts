// What a transaction writes, place by place: a title, a cell, one setting. An undo is checked where it writes: a
// place still has to hold what the change left there.
import type { DbTx } from "./ports.ts";
import { bodyVersion, MARK_LENGTH, markOfText } from "./text.ts";

type Row = Record<string, unknown>;
export type Table =
  | "cells"
  | "databases.config"
  | "views.config"
  | "documents"
  | "bodies"
  | "databases"
  | "properties"
  | "views"
  | "threads"
  | "attachments"
  | "workspaces";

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
export const hash = (value: unknown) => bodyVersion(JSON.stringify(plain(value)) ?? "");
const isSame = (a: unknown, b: unknown) => {
  if (a === b) return true;
  // Also a value that was cleared and one that never was.
  if (!a || !b || typeof a !== "object" || typeof b !== "object") return false;
  return JSON.stringify(plain(a)) === JSON.stringify(plain(b));
};

// People name properties: one may be called as what every object has.
export const own = (row: Row | null | undefined, key: string) =>
  row && Object.hasOwn(row, key) ? row[key] : undefined;

// Fields that hold others: each of theirs is a place of its own.
const NESTED: Partial<Record<Table, { field: string; as: Table }>> = {
  documents: { field: "properties", as: "cells" },
  databases: { field: "config", as: "databases.config" },
  views: { field: "config", as: "views.config" },
};
const NO_VALUE = new Set(["updatedAt", "updatedBy", "resolvedBy"]);
// Parts of a collection come and go with its definition. Whether a page or a comment does is looked at with
// all that is inside it (`checkTaken`).
const PARTS = new Set<Table>(["properties", "views"]);

// All of a property or view, looked at when it goes with a definition: what someone wrote in it goes too.
export const WHOLE = "whole";
// Not a cell of that name.
export const isWhole = (table: Table, field: string) => field === WHOLE && PARTS.has(table);

// Called for each place that gets another value, before it does. A cell's field is its property's key.
export type Wrote = (table: Table, id: string, field: string, was: unknown, now: unknown) => void;

// The names options had are kept for what is written later, and differ with how new an app is: they are
// no value of the property.
export function withoutFormerNames<T>(config: T): T {
  const { options } = (config ?? {}) as { options?: unknown };
  if (!Array.isArray(options) || !options.some((o) => (o as Row | null)?.formerNames))
    return config;
  return {
    ...config,
    options: options.map(({ formerNames: _, ...option }: Row) => option),
  } as T;
}

function eachPlace(table: Table, id: string, was: Row, patch: Row, wrote: Wrote) {
  const nested = NESTED[table];
  const note = (field: string, before: unknown, after: unknown, of = table) => {
    if (!isSame(before, after)) wrote(of, id, field, before, after);
  };
  for (const field in patch) {
    if (NO_VALUE.has(field)) continue;
    const [before, after] = [was[field], patch[field]];
    if (field === "deletedAt") {
      if (!PARTS.has(table)) continue;
      note("there", !before, !after);
      if (!before && after) wrote(table, id, WHOLE, was, undefined);
    } else if (nested?.field === field) {
      const [old, next] = [(before ?? {}) as Row, (after ?? {}) as Row];
      for (const key of new Set([...Object.keys(old), ...Object.keys(next)]))
        note(key, own(old, key), own(next, key), nested.as);
    } else if (table === "properties" && field === "config")
      note(field, withoutFormerNames(before), withoutFormerNames(after));
    else if (field === "resolvedAt") note("resolved", Boolean(before), Boolean(after));
    else note(field, before, after);
  }
}

// Called for each row that is written to, before it is.
export type Touched = (row: `${Table} ${string}`, was: Row, patch: Row) => void;

// The ports, saying what goes through them. `forget`: after a savepoint that was rolled back.
export type Notes = {
  forget(): void;
  // What a place holds, by its field as `shortOf` has it; undefined: its row has not been read.
  holds(table: Table, id: string, field: string): { value: unknown } | undefined;
};
export function noteWrites(tx: DbTx, wrote: Wrote, touched: Touched): Notes {
  const seen = new Map<string, Row>();
  const see = (table: Table, row: Row) => void seen.set(`${table} ${String(row.id)}`, row);
  const noting =
    <A extends unknown[], R>(table: Table, read: (...args: A) => Promise<R>) =>
    async (...args: A): Promise<R> => {
      const found = await read(...args);
      for (const row of [found].flat() as (Row | null)[]) if (row) see(table, row);
      return found;
    };
  async function note(
    table: Table,
    writes: readonly { id: string; patch: object }[],
    read: (ids: readonly string[]) => Promise<readonly (object | null)[]>,
  ) {
    const unseen = writes.map(({ id }) => id).filter((id) => !seen.has(`${table} ${id}`));
    if (unseen.length > 0) for (const row of await read(unseen)) if (row) see(table, row as Row);
    for (const { id, patch } of writes) {
      const was = seen.get(`${table} ${id}`);
      if (!was) continue;
      touched(`${table} ${id}`, was, patch as Row);
      eachPlace(table, id, was, patch as Row, wrote);
      seen.set(`${table} ${id}`, { ...was, ...patch });
    }
  }
  const { docs, bodies, databases, threads, attachments, workspaces } = tx;
  tx.docs = {
    ...docs,
    get: noting("documents", docs.get),
    getMany: noting("documents", docs.getMany),
    children: noting("documents", docs.children),
    descendants: noting("documents", docs.descendants),
    async insert(doc) {
      await docs.insert(doc);
      see("documents", doc);
    },
    async update(id, patch) {
      await note("documents", [{ id, patch }], docs.getMany);
      return docs.update(id, patch);
    },
    async updateMany(updates) {
      await note("documents", updates, docs.getMany);
      return docs.updateMany(updates);
    },
  };
  tx.bodies = {
    ...bodies,
    async get(id) {
      const body = await bodies.get(id);
      seen.set(`bodies ${id}`, { text: body?.version ?? bodyVersion("") });
      return body;
    },
    async put(id, workspaceId, body, updatedAt, options) {
      if (!options?.fresh) {
        const known = seen.get(`bodies ${id}`) ?? {
          text: (await bodies.get(id))?.version ?? bodyVersion(""),
        };
        const was = String(known.text);
        if (was !== body.version) wrote("bodies", id, "text", was, body.version);
      }
      seen.set(`bodies ${id}`, { text: body.version });
      return bodies.put(id, workspaceId, body, updatedAt, options);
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
        await note("databases", [{ id, patch }], async () => [await databases.get(id)]);
        return databases.update(id, patch);
      },
      async updateProperty(id, patch) {
        await note("properties", [{ id, patch }], async () => [await databases.property(id)]);
        return databases.updateProperty(id, patch);
      },
      async insertProperty(property) {
        await databases.insertProperty(property);
        see("properties", property);
        wrote("properties", property.id, "there", false, true);
      },
      async insertView(view) {
        await databases.insertView(view);
        see("views", view);
        wrote("views", view.id, "there", false, true);
      },
      async updateView(id, patch) {
        await note("views", [{ id, patch }], async () => [await databases.view(id)]);
        return databases.updateView(id, patch);
      },
    };
  if (threads)
    tx.threads = {
      ...threads,
      get: noting("threads", threads.get),
      list: noting("threads", threads.list),
      async update(id, patch) {
        await note("threads", [{ id, patch }], async () => [await threads.get(id)]);
        return threads.update(id, patch);
      },
    };
  if (attachments)
    tx.attachments = {
      ...attachments,
      get: noting("attachments", attachments.get),
      async update(id, patch) {
        await note("attachments", [{ id, patch }], async () => [await attachments.get(id)]);
        return attachments.update(id, patch);
      },
    };
  if (workspaces)
    tx.workspaces = {
      ...workspaces,
      get: noting("workspaces", workspaces.get),
      async update(id, patch) {
        await note("workspaces", [{ id, patch }], async () => [await workspaces.get(id)]);
        return workspaces.update(id, patch);
      },
    };
  const of = Object.entries(NESTED).map(
    ([table, { field, as }]) => [as, { table, field }] as const,
  );
  const nested = new Map<Table, { table: string; field: string }>(of);
  return {
    forget: () => seen.clear(),
    holds(table, id, field) {
      const inside = nested.get(table);
      const row = seen.get(`${inside?.table ?? table} ${id}`);
      if (!row) return undefined;
      if (inside) {
        const values = (row[inside.field] ?? {}) as Row;
        const key = Object.keys(values).find((name) => shortOf(name) === field);
        return { value: key === undefined ? undefined : values[key] };
      }
      if (field === "there") return { value: !row.deletedAt };
      if (field === "resolved") return { value: Boolean(row.resolvedAt) };
      const value = row[field];
      return {
        value: table === "properties" && field === "config" ? withoutFormerNames(value) : value,
      };
    },
  };
}

// What an operation wrote: the value it left, by table, field and row.
export type Written = Map<Table, Map<string, Map<string, unknown>>>;

export function noted(written: Written, table: Table, id: string, field: string, now: unknown) {
  let fields = written.get(table);
  if (!fields) written.set(table, (fields = new Map()));
  let rows = fields.get(field);
  if (!rows) fields.set(field, (rows = new Map()));
  rows.set(id, now);
}

// The same in the journal, where most of it is said already: an inverse names its rows. By table and field one
// mark that all of them have, or one for each in their order. A row it does not name has fields of its own, under
// "<table> <id>".
export type Places = Record<string, Record<string, string>>;

const NONE = " ".repeat(MARK_LENGTH);
// A number given out by the system, for which any other number is as good.
const GIVEN = "a number ";
const markOf = (value: unknown) => markOfText(JSON.stringify(plain(value)) ?? "");
const isNumber = (value: unknown) => typeof value === "number" && Number.isInteger(value);

// A long name is known by its mark, as a value is, or the names would be most of what a wide row keeps.
const shortNames = new Map<string, string>();
function shortOf(field: string): string {
  if (field.length <= MARK_LENGTH) return field;
  let short = shortNames.get(field);
  if (!short) {
    if (shortNames.size >= 1000) shortNames.clear();
    shortNames.set(field, (short = markOfText(field)));
  }
  return short;
}

type Steps = readonly { input?: unknown }[];

// The rows an inverse names, and where each stands: its steps stay together and in order wherever they are kept.
export function rowsOf(steps: Steps): Map<string, number> {
  const rows = new Map<string, number>();
  const add = (id: unknown) => {
    if (typeof id === "string" && !rows.has(id)) rows.set(id, rows.size);
  };
  for (const { input } of steps) {
    const { id, workspaceId, updates } = (input ?? {}) as Row;
    add(id ?? workspaceId);
    if (Array.isArray(updates)) for (const update of updates) add((update as Row).rowId);
  }
  return rows;
}

export function placesIn(
  written: Written,
  steps: Steps,
  isGiven: (table: Table, id: string, field: string) => boolean,
): Places {
  const rows = rowsOf(steps);
  const places: Places = {};
  for (const [table, fields] of written) {
    // Entries, as a property may be called "__proto__".
    const marks: [string, string][] = [];
    const elsewhere = new Map<string, [string, string][]>();
    for (const [name, values] of fields) {
      const field = shortOf(name);
      const column = new Array<string>(rows.size).fill(NONE);
      let [known, count, isOne] = [undefined as string | undefined, 0, true];
      // A fill has one value over and over.
      let last: { value: unknown; mark: string } | undefined;
      for (const [id, value] of values) {
        if (!last || last.value !== value) last = { value, mark: markOf(value) };
        const mark = isNumber(value) && isGiven(table, id, name) ? GIVEN : last.mark;
        const at = rows.get(id);
        if (at === undefined) {
          elsewhere.set(id, [...(elsewhere.get(id) ?? []), [field, mark]]);
          continue;
        }
        column[at] = mark;
        count++;
        known ??= mark;
        isOne &&= known === mark;
      }
      if (count > 0) marks.push([field, isOne && count === rows.size ? known! : column.join("")]);
    }
    if (marks.length > 0) places[table] = Object.fromEntries(marks);
    for (const [id, own] of elsewhere) places[`${table} ${id}`] = Object.fromEntries(own);
  }
  return places;
}

export const placeOf = (table: Table, id: string, field: string) =>
  `${table} ${id} ${shortOf(field)}`;

// Every place there is a mark of, with its field as `shortOf` has it.
export type Marked = { table: Table; id: string; field: string; mark: string };
export function* placesMarked(
  places: Places,
  rows: ReadonlyMap<string, number>,
): Generator<Marked> {
  for (const [name, marks] of Object.entries(places)) {
    const [table, own] = name.split(" ") as [Table, string | undefined];
    for (const [field, marked] of Object.entries(marks))
      if (own !== undefined) yield { table, id: own, field, mark: marked };
      else
        for (const [id, at] of rows) {
          const mark =
            marked.length === MARK_LENGTH
              ? marked
              : marked.slice(at * MARK_LENGTH, (at + 1) * MARK_LENGTH);
          if (mark !== NONE) yield { table, id, field, mark };
        }
  }
}

// The mark of a place; undefined: it was not written.
export function markIn(
  places: Places,
  rows: ReadonlyMap<string, number>,
  table: Table,
  id: string,
  name: string,
): string | undefined {
  const field = shortOf(name);
  const at = rows.get(id);
  const marks = places[at === undefined ? `${table} ${id}` : table];
  if (!marks || !Object.hasOwn(marks, field)) return undefined;
  if (at === undefined) return marks[field];
  const column = marks[field]!;
  if (column.length === MARK_LENGTH) return column;
  const mark = column.slice(at * MARK_LENGTH, (at + 1) * MARK_LENGTH);
  return mark === NONE ? undefined : mark;
}

export { GIVEN, isNumber, markOf };
