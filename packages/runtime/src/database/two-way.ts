import { ownValue } from "@lydie/contract";
import type { DatabaseProperty, Document, PropertyValue } from "@lydie/contract";

export type TwoWaySide = Pick<DatabaseProperty, "id" | "key" | "databaseId" | "config">;
type Values = Readonly<Record<string, unknown>>;
export type TwoWayRow = Pick<Document, "id" | "parentId" | "deletedAt"> & { properties: Values };

const listOf = (v: unknown): string[] =>
  Array.isArray(v) ? v.map(String) : typeof v === "string" ? [v] : [];

type Side = { p: TwoWaySide; rows: Map<string, string[]>; own: Map<string, string[]> };

// The values that make both ends of a pair hold the same edges. `rows`: the live rows of both
// databases, in the order implied links are added. `changed`: rows whose values came from an edit
// made elsewhere (a file), with the values they had before it: a link such a row dropped is dropped
// from the other end too, unless that end changed as well and still lists it. Everything else is a
// union: a link held by either end is held by both. A limit-one end keeps the link it holds (with
// none, the first one implied) and the other links it would get are removed from their rows.
// Returns the new values of the rows that change (null: none left).
export function reconcileTwoWay(
  pair: { forward: TwoWaySide; reverse: TwoWaySide },
  rows: readonly TwoWayRow[],
  changed: ReadonlyMap<string, Values> = new Map(),
): Map<string, Record<string, PropertyValue>> {
  const sideOf = (p: TwoWaySide): Side => {
    const lists = new Map<string, string[]>();
    for (const row of rows) {
      if (row.deletedAt || row.parentId !== p.databaseId) continue;
      lists.set(row.id, listOf(ownValue(row.properties, p.key)));
    }
    return { p, rows: lists, own: new Map() };
  };
  const a = sideOf(pair.forward);
  const b = pair.reverse.id === pair.forward.id ? a : sideOf(pair.reverse);
  const original = new Map<Side, Map<string, string[]>>(
    [a, b].map((s) => [s, new Map([...s.rows].map(([id, l]) => [id, [...l]]))]),
  );

  for (const [from, to] of [
    [a, b],
    [b, a],
  ] as const) {
    for (const [id, before] of changed) {
      const now = from.rows.get(id);
      if (!now) continue;
      for (const other of listOf(ownValue(before, from.p.key))) {
        if (now.includes(other)) continue;
        const list = to.rows.get(other);
        if (!list?.includes(id)) continue;
        if (changed.has(other)) continue;
        to.rows.set(
          other,
          list.filter((x) => x !== id),
        );
      }
    }
  }
  for (const s of [a, b]) for (const [id, l] of s.rows) s.own.set(id, [...l]);

  for (const [from, to] of [
    [a, b],
    [b, a],
  ] as const) {
    for (const [id, list] of from.rows) {
      for (const other of list) {
        const theirs = to.rows.get(other);
        if (theirs && !theirs.includes(id)) theirs.push(id);
      }
    }
  }

  for (const [s, other] of [
    [a, b],
    [b, a],
  ] as const) {
    if (s.p.config.relation?.limit !== "one") continue;
    for (const [id, list] of s.rows) {
      if (list.length <= 1) continue;
      const own = s.own.get(id) ?? [];
      const keep = own.length > 0 ? own : list.slice(0, 1);
      for (const dropped of list.filter((x) => !keep.includes(x))) {
        const theirs = other.rows.get(dropped);
        if (theirs)
          other.rows.set(
            dropped,
            theirs.filter((x) => x !== id),
          );
      }
      s.rows.set(id, [...keep]);
    }
  }

  const out = new Map<string, Record<string, PropertyValue>>();
  for (const s of a === b ? [a] : [a, b]) {
    const before = original.get(s)!;
    for (const [id, list] of s.rows) {
      if (JSON.stringify(list) === JSON.stringify(before.get(id))) continue;
      const values = out.get(id) ?? {};
      values[s.p.key] = list.length > 0 ? list : null;
      out.set(id, values);
    }
  }
  return out;
}
