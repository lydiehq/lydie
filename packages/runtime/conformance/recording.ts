import type { Actor, ErrorCode, LydieEvent, Scope } from "@lydie/contract";

export type Row = Record<string, unknown>;

// Everything a workspace's store holds that operations change, one list of rows a table. Rows are
// the contract's entities; a column that is null is left out, and the order of rows means nothing.
export const TABLES = [
  "workspaces",
  "documents",
  "bodies",
  "links",
  "blocks",
  "attachments",
  "threads",
  "favorites",
  "databases",
  "properties",
  "views",
  "versions",
  "history",
  "activity",
  "uploads",
] as const;
export type Table = (typeof TABLES)[number];
export type State = Partial<Record<Table, Row[]>>;

export type Call = { operation: string; input: unknown };

// Who runs a step and how, where it is not u1 with every right on the default undo stack.
export type As = {
  actor?: Actor;
  scopes?: readonly Scope[];
  session?: string;
  stack?: string;
  history?: false;
  activity?: false;
  coalesce?: string;
  // An entry of an uploaded log applied again.
  replay?: true;
  // The host putting in order what was just written.
  tidies?: true;
};

export type Action =
  // `excerpts`: a search whose excerpts are compared too, for pages of at most sixteen words.
  | ({ do: "execute"; as?: As; excerpts?: true } & Call)
  | { do: "transaction"; label: string; operations: Call[]; as?: As }
  | { do: "undo" | "redo"; stack?: string }
  | { do: "wait"; ms: number };

export type Changes = Partial<Record<Table, { set?: Row[]; gone?: string[] }>>;

export type Expect = {
  output?: unknown;
  // `message` is absent where the words are not the core's: the validator's, for an input that
  // does not fit the operation's schema, or the store's ("thrown": an error that is no refusal).
  error?: { code: ErrorCode | "thrown"; message?: string };
  // Rows after the step that were not so before it, whole, and the keys of rows that went.
  changes?: Changes;
  events?: LydieEvent[];
  // Labels of what undo and redo would now take, where the step moved either.
  stack?: { undo: string | null; redo: string | null };
  // workspace.export: the zip's text files by path, and the size of the others.
  exported?: Record<string, string | number>;
};

export type Step = Action & { expect: Expect };

export type Recording = {
  name: string;
  about?: string;
  // "local": nothing is queued for upload. "hosted": every change is.
  mode: "local" | "hosted";
  // A file of seeds/, or null for an empty store.
  seed: string | null;
  steps: Step[];
};

export type Seed = { name: string; state: State };

export const START = Date.parse("2027-01-05T09:00:00.000Z");
export const USER: Actor = { type: "user", id: "u1" };

// The nth id minted while a recording plays.
export const mintedId = (n: number, block = "9000") =>
  `00000000-0000-7000-${block}-${String(n).padStart(12, "0")}`;

export function keyOf(table: Table, row: Row): string {
  return table === "blocks" ? `${String(row.docId)}/${String(row.blockId)}` : String(row.id);
}

const withoutNulls = (row: Row): Row =>
  Object.fromEntries(Object.entries(row).filter(([, value]) => value != null));

// Rows as a recording has them: plain JSON, no nulls, ordered by key.
export function canonical(state: State): Required<State> {
  const out = {} as Required<State>;
  for (const table of TABLES) {
    out[table] = (JSON.parse(JSON.stringify(state[table] ?? [])) as Row[])
      .map((row) => settled(withoutNulls(row)) as Row)
      .sort((a, b) => (keyOf(table, a) < keyOf(table, b) ? -1 : 1));
  }
  return out;
}

// Lists of ids that name a subtree: the ports promise no order for them.
const ID_SETS = new Set(["deletedIds", "restoredIds", "purgedIds", "updated"]);

export function settled(value: unknown, key = ""): unknown {
  if (Array.isArray(value)) {
    const list = value.map((item) => settled(item));
    return ID_SETS.has(key) ? list.sort() : list;
  }
  if (!value || typeof value !== "object") return value;
  return Object.fromEntries(
    Object.entries(value).map(([name, item]) => [name, settled(item, name)]),
  );
}

export function sameJson(a: unknown, b: unknown): boolean {
  if (Object.is(a, b)) return true;
  if (typeof a !== "object" || typeof b !== "object" || !a || !b) return false;
  if (Array.isArray(a) !== Array.isArray(b)) return false;
  const [x, y] = [a as Row, b as Row];
  const keys = Object.keys(x);
  return (
    keys.length === Object.keys(y).length &&
    keys.every((key) => Object.hasOwn(y, key) && sameJson(x[key], y[key]))
  );
}

export function changesBetween(before: Required<State>, after: Required<State>): Changes {
  const changes: Changes = {};
  for (const table of TABLES) {
    const old = new Map(before[table].map((row) => [keyOf(table, row), row]));
    const set = after[table].filter((row) => !sameJson(old.get(keyOf(table, row)), row));
    for (const row of after[table]) old.delete(keyOf(table, row));
    const gone = [...old.keys()];
    if (set.length || gone.length)
      changes[table] = { ...(set.length ? { set } : {}), ...(gone.length ? { gone } : {}) };
  }
  return changes;
}

// Where two values first differ, for a failure someone has to read.
export function firstDifference(want: unknown, got: unknown, path = ""): string | null {
  if (sameJson(want, got)) return null;
  const both = [want, got];
  if (both.every((v) => typeof v === "object" && v && !Array.isArray(v))) {
    const [x, y] = both as Row[];
    for (const key of new Set([...Object.keys(x!), ...Object.keys(y!)])) {
      const found = firstDifference(x![key], y![key], `${path}.${key}`);
      if (found) return found;
    }
  }
  if (both.every(Array.isArray)) {
    const [x, y] = both as unknown[][];
    for (let i = 0; i < Math.min(x!.length, y!.length); i++) {
      const found = firstDifference(x![i], y![i], `${path}[${i}]`);
      if (found) return found;
    }
  }
  const brief = (value: unknown) => (JSON.stringify(value) ?? "nothing").slice(0, 400);
  return `${path || "."}: want ${brief(want)}, got ${brief(got)}`;
}
