// What changed between two States, found by comparing them. No screen writes a patch by hand.
import { z } from "zod";

export type Json =
  null | boolean | number | string | readonly Json[] | { readonly [key: string]: Json };
type Tree = { readonly [key: string]: Json };

// Said as anything, so that no shell needs a type for it.
export const JsonValue = z.unknown() as unknown as z.ZodType<Json>;

// `path`: field names, and the `id` of an entry of a keyed list.
export const Patch = z
  .discriminatedUnion("op", [
    z.object({
      op: z.literal("set"),
      path: z.array(z.string()),
      value: JsonValue,
    }),
    z.object({
      op: z.literal("list"),
      path: z.array(z.string()),
      ids: z.array(z.string()).describe("Every entry of the list, in its new order."),
      added: z.array(JsonValue).describe("The entries that were not in it before, whole."),
    }),
  ])
  .meta({ id: "ScreenPatch" });
export type Patch = z.infer<typeof Patch>;

const isTree = (value: unknown): value is Tree =>
  typeof value === "object" && value !== null && !Array.isArray(value);

type Entry = Tree & { id: string };

// A list whose entries each have an `id` of their own.
function keyed(value: Json): readonly Entry[] | null {
  if (!Array.isArray(value)) return null;
  const list = value as readonly Json[];
  const ids = new Set<string>();
  for (const entry of list) {
    if (!isTree(entry) || typeof entry.id !== "string") return null;
    ids.add(entry.id);
  }
  return ids.size === list.length ? (list as readonly Entry[]) : null;
}

// Of a tagged union, another case is another thing: it is replaced whole.
const TAGS = ["kind", "type"] as const;
const sameCase = (a: Tree, b: Tree) => TAGS.every((tag) => a[tag] === b[tag]);

function sameKeys(a: Tree, b: Tree): boolean {
  const keys = Object.keys(a);
  return keys.length === Object.keys(b).length && keys.every((key) => Object.hasOwn(b, key));
}

// `next` with every part that says the same as in `before` being that very part, so that telling
// what changed is telling objects apart.
export function shared<T>(before: T, next: T): T {
  return share(before as Json, next as Json) as T;
}

function share(before: Json, next: Json): Json {
  if (Object.is(before, next)) return before;
  if (Array.isArray(before) && Array.isArray(next)) {
    const was = keyed(before);
    const is = was && keyed(next);
    const byId = is && new Map(was.map((entry) => [entry.id, entry]));
    const list = next.map((entry: Json, i): Json => {
      const other = byId ? byId.get((entry as Entry).id) : (before as readonly Json[])[i];
      return other === undefined ? entry : share(other, entry);
    });
    const same = list.length === before.length && list.every((entry, i) => entry === before[i]);
    return same ? before : list;
  }
  if (!isTree(before) || !isTree(next)) return next;
  const entries = Object.entries(next).map(([key, value]): [string, Json] => {
    const other = Object.hasOwn(before, key) ? before[key] : undefined;
    return [key, other === undefined ? value : share(other, value)];
  });
  const same = sameKeys(before, next) && entries.every(([key, value]) => value === before[key]);
  return same ? before : Object.fromEntries(entries);
}

export function diff<T>(before: T, next: T): Patch[] {
  const patches: Patch[] = [];
  const walk = (a: Json, b: Json, path: string[]) => {
    if (Object.is(a, b)) return;
    if (isTree(a) && isTree(b) && sameCase(a, b) && sameKeys(a, b)) {
      for (const key of Object.keys(b)) walk(a[key]!, b[key]!, [...path, key]);
      return;
    }
    const was = keyed(a);
    const is = was && keyed(b);
    // A list that is all new is shorter said whole.
    if (was && is && is.some((entry) => was.some(({ id }) => id === entry.id))) {
      const byId = new Map(was.map((entry) => [entry.id, entry]));
      if (was.length !== is.length || is.some((entry, i) => entry.id !== was[i]!.id))
        patches.push({
          op: "list",
          path,
          ids: is.map((entry) => entry.id),
          added: is.filter((entry) => !byId.has(entry.id)),
        });
      for (const entry of is) {
        const other = byId.get(entry.id);
        if (other) walk(other, entry, [...path, entry.id]);
      }
      return;
    }
    if (JSON.stringify(a) !== JSON.stringify(b)) patches.push({ op: "set", path, value: b });
  };
  walk(before as Json, next as Json, []);
  return patches;
}

export function applyPatches<T>(state: T, patches: readonly Patch[]): T {
  return patches.reduce((now, patch) => at(now, patch.path, patch), state as Json) as T;
}

function at(value: Json, path: readonly string[], patch: Patch): Json {
  const [step, ...rest] = path;
  if (step === undefined) {
    if (patch.op === "set") return patch.value;
    const known = new Map(
      [
        ...(value as unknown as readonly Entry[]),
        ...(patch.added as unknown as readonly Entry[]),
      ].map((entry) => [entry.id, entry]),
    );
    return patch.ids.map((id) => {
      const entry = known.get(id);
      if (!entry) throw new Error(`A patch names ${id}, which the list does not have`);
      return entry;
    });
  }
  if (Array.isArray(value))
    return value.map((entry: Json) =>
      isTree(entry) && entry.id === step ? at(entry, rest, patch) : entry,
    );
  if (!isTree(value) || !Object.hasOwn(value, step))
    throw new Error(`A patch goes to ${step}, which is not there`);
  return { ...value, [step]: at(value[step]!, rest, patch) };
}
