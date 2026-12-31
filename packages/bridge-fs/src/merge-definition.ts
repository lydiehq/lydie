// Three-way merge of a database's definition: what a .base file says now, and what the database
// says now, from what both said last. Properties, views and the like are told apart by id.
import { propertyRefString } from "@lydie/contract";
import type { DefinitionInput } from "@lydie/contract";

type Obj = Record<string, unknown>;

// Values that mean something only as a whole: half of each side would be a third thing.
const WHOLE = new Set(["filter", "groupBy", "subGroupBy", "source", "relation", "rollup", "cover"]);

const isObj = (v: unknown): v is Obj => typeof v === "object" && v !== null && !Array.isArray(v);

function same(a: unknown, b: unknown): boolean {
  if (a === b) return true;
  if (Array.isArray(a) && Array.isArray(b))
    return a.length === b.length && a.every((x, i) => same(x, b[i]));
  if (!isObj(a) || !isObj(b)) return false;
  return [...new Set([...Object.keys(a), ...Object.keys(b)])].every((k) => same(a[k], b[k]));
}

const idOf = (v: unknown) => {
  const id = isObj(v) ? (v.id ?? v.propertyId) : undefined;
  return typeof id === "string" ? id : null;
};

// A list's items by id; null for a list that is only a list.
function byId(list: unknown): Map<string, unknown> | null {
  if (!Array.isArray(list)) return null;
  const out = new Map(list.map((v) => [idOf(v), v] as const));
  return out.has(null) || out.size !== list.length ? null : (out as Map<string, unknown>);
}

// The same setting changed on both sides: the file's stays. Something one side deleted and the
// other changed stays too, as changed.
function merge(base: unknown, ours: unknown, theirs: unknown, key = ""): unknown {
  if (same(theirs, base) || same(ours, theirs)) return ours;
  if (same(ours, base)) return theirs;
  if (theirs === undefined) return ours;
  if (ours === undefined || WHOLE.has(key)) return theirs;
  const [a, b, c] = [byId(base ?? []), byId(ours), byId(theirs)];
  if (a && b && c) return mergeLists(a, b, c);
  if (!isObj(ours) || !isObj(theirs)) return theirs;
  const was = isObj(base) ? base : {};
  // Another type has another config.
  if ("type" in was && "config" in was) {
    if (theirs.type !== was.type) return theirs;
    if (ours.type !== was.type) return ours;
  }
  const out: Obj = {};
  for (const k of new Set([...Object.keys(ours), ...Object.keys(theirs)])) {
    const value = merge(was[k], ours[k], theirs[k], k);
    if (value !== undefined) out[k] = value;
  }
  return out;
}

function mergeLists(
  base: Map<string, unknown>,
  ours: Map<string, unknown>,
  theirs: Map<string, unknown>,
): unknown[] {
  // The order of the side that changed it, the file's when both did.
  const common = (from: Map<string, unknown>, other: Map<string, unknown>) =>
    [...from.keys()].filter((id) => other.has(id));
  const reordered = !same(common(theirs, base), common(base, theirs));
  const [first, second] = reordered ? [theirs, ours] : [ours, theirs];
  const order = [...first.keys()];
  let after = -1;
  for (const id of second.keys()) {
    const at = order.indexOf(id);
    if (at === -1) order.splice(++after, 0, id);
    else after = at;
  }
  return order
    .map((id) => merge(base.get(id), ours.get(id), theirs.get(id)))
    .filter((v) => v !== undefined);
}

export function mergeDefinitions(
  base: DefinitionInput,
  ours: DefinitionInput,
  theirs: DefinitionInput,
): DefinitionInput {
  // A property both sides added under one name is one property.
  let read = JSON.stringify(theirs);
  for (const p of theirs.properties) {
    if (ours.properties.some((o) => o.id === p.id)) continue;
    const twin = ours.properties.find((o) => propertyRefString(o) === propertyRefString(p));
    if (twin) read = read.replaceAll(p.id, twin.id);
  }
  return merge(base, ours, JSON.parse(read)) as DefinitionInput;
}
