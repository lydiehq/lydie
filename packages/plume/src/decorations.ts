import type { Mapping, StepMap } from "prosemirror-transform";

import type { Attrs, Decoration } from "./types";

// What a host sets, in ProseMirror positions. `from === to` is a caret.
export type DecorationSpec = { id: string; type: string; from: number; to: number; attrs?: Attrs };

// On a transaction that puts in again what it did not change, as an undo on a shared page does with all of a list: what
// is drawn over that stays where it is.
export const REREAD = "reread";

// A range cut into blocks: the key and offsets of each piece.
export type Cut = (from: number, to: number) => { key: string; from: number; to: number }[];

type Entry = {
  group: string;
  spec: DecorationSpec;
  from: number;
  to: number;
  // Blocks that hold a piece of it.
  keys: string[];
  dead: boolean;
};

const NO_ATTRS: Attrs = {};
const NONE: Entry[] = [];

// Decorations kept in document positions, mapped through every transaction, and cut into
// the pieces each block holds. Only the entries a change can have moved within their blocks
// are cut again, so a block without a changed decoration keeps its list (and its object).
export class Decorations {
  private groups = new Map<string, Entry[]>();
  private pieces = new Map<string, Map<Entry, Decoration>>();
  private lists = new Map<string, readonly Decoration[]>();
  // Added, dropped, or moved otherwise than the text around, since the last sync.
  private pending = new Set<Entry>();

  get idle() {
    return this.groups.size === 0 && this.pending.size === 0;
  }

  list(key: string): readonly Decoration[] | undefined {
    return this.lists.get(key);
  }

  specs(): Map<string, DecorationSpec[]> {
    const out = new Map<string, DecorationSpec[]>();
    for (const [group, entries] of this.groups) {
      out.set(
        group,
        entries.map((entry) => ({ ...entry.spec, from: entry.from, to: entry.to })),
      );
    }
    return out;
  }

  // Where a group's are now. Not to be changed.
  of(group: string): readonly Readonly<Entry>[] {
    return this.groups.get(group) ?? NONE;
  }

  // One that is in the list where it was, and as it was, stays: a step to the next match changes two.
  set(group: string, specs: readonly DecorationSpec[]) {
    const old = this.groups.get(group) ?? NONE;
    const isUnique = old.length > 0 && new Set(specs.map(({ id }) => id)).size === specs.length;
    const entries: Entry[] = [];
    const fresh: Entry[] = [];
    for (let index = 0; index < specs.length; index++) {
      const spec = specs[index]!;
      const from = Math.min(spec.from, spec.to);
      const to = Math.max(spec.from, spec.to);
      const held = old[index];
      const isKept =
        isUnique &&
        held !== undefined &&
        held.spec.id === spec.id &&
        held.from === from &&
        held.to === to &&
        held.spec.type === spec.type &&
        held.spec.attrs === spec.attrs;
      if (isKept) entries.push(held);
      else {
        if (held) this.drop(held);
        const entry: Entry = { group, spec, from, to, keys: [], dead: false };
        entries.push(entry);
        fresh.push(entry);
      }
    }
    for (let index = specs.length; index < old.length; index++) this.drop(old[index]!);
    if (entries.length) this.groups.set(group, entries);
    else this.groups.delete(group);
    // After those that go: a new one may have the name of one of them.
    for (const entry of fresh) this.pending.add(entry);
  }

  // Text typed at either edge stays outside a range; a caret stays before it.
  map(mapping: Mapping) {
    for (const map of mapping.maps) this.mapThrough(map);
  }

  private mapThrough(mapping: StepMap) {
    // What the change lies between, to move all that is before or after it without asking.
    let first = Infinity;
    let last = -Infinity;
    let moved = 0;
    mapping.forEach((from, to, start, end) => {
      first = Math.min(first, from);
      last = Math.max(last, to);
      moved += end - start - (to - from);
    });
    if (first > last) return;
    for (const [group, entries] of this.groups) {
      let kept: Entry[] | null = null;
      for (let index = 0; index < entries.length; index++) {
        const entry = entries[index]!;
        if (entry.from > last) {
          entry.from += moved;
          entry.to += moved;
        } else if (entry.to < first) {
          // Where it was.
        } else if (entry.from === entry.to) {
          entry.from = entry.to = mapping.map(entry.from, -1);
          // Its line may be put in again as it was, and it is not in it any more.
          this.pending.add(entry);
        } else {
          const from = mapping.map(entry.from, 1);
          const to = mapping.map(entry.to, -1);
          if (from >= to) {
            this.drop(entry);
            kept ??= entries.slice(0, index);
            continue;
          }
          entry.from = from;
          entry.to = to;
          this.pending.add(entry);
        }
        kept?.push(entry);
      }
      if (kept?.length) this.groups.set(group, kept);
      else if (kept) this.groups.delete(group);
    }
  }

  // Cuts again what was added or dropped, what lies in `region` (the part of the document that changed), and what was
  // drawn in the blocks that were there (`was`): a change may have moved that out of them. Returns the keys whose list
  // changed.
  sync(
    region: { from: number; to: number } | null,
    cut: Cut,
    was: Iterable<{ key: string }> = [],
  ): string[] {
    const dirty = new Set<string>();
    const place = (entry: Entry) => {
      for (const key of entry.keys) {
        this.pieces.get(key)?.delete(entry);
        dirty.add(key);
      }
      entry.keys = [];
      if (entry.dead) return;
      const { spec, group } = entry;
      for (const piece of cut(entry.from, entry.to)) {
        let held = this.pieces.get(piece.key);
        if (!held) this.pieces.set(piece.key, (held = new Map()));
        held.set(entry, {
          id: spec.id,
          group,
          type: spec.type,
          attrs: spec.attrs ?? NO_ATTRS,
          from: piece.from,
          to: piece.to,
        });
        entry.keys.push(piece.key);
        dirty.add(piece.key);
      }
    };
    const pending = this.pending;
    this.pending = new Set();
    const again = new Set(pending);
    for (const { key } of was)
      for (const entry of this.pieces.get(key)?.keys() ?? []) again.add(entry);
    if (region) {
      for (const entries of this.groups.values()) {
        for (const entry of entries)
          if (entry.from <= region.to && entry.to >= region.from) again.add(entry);
      }
    }
    for (const entry of again) place(entry);
    const changed: string[] = [];
    for (const key of dirty) {
      const held = this.pieces.get(key);
      const next = held?.size ? [...held.values()].sort(order) : undefined;
      if (!next) this.pieces.delete(key);
      if (samePieces(this.lists.get(key), next)) continue;
      if (next) this.lists.set(key, next);
      else this.lists.delete(key);
      changed.push(key);
    }
    return changed;
  }

  private drop(entry: Entry) {
    entry.dead = true;
    this.pending.add(entry);
  }
}

export function order(a: Decoration, b: Decoration) {
  return (
    a.from - b.from ||
    a.to - b.to ||
    (a.group < b.group ? -1 : a.group > b.group ? 1 : 0) ||
    (a.id < b.id ? -1 : a.id > b.id ? 1 : 0)
  );
}

function samePieces(a: readonly Decoration[] | undefined, b: readonly Decoration[] | undefined) {
  if (a === b) return true;
  if (!a || !b || a.length !== b.length) return false;
  for (let index = 0; index < a.length; index++) {
    const x = a[index]!;
    const y = b[index]!;
    if (
      x.from !== y.from ||
      x.to !== y.to ||
      x.id !== y.id ||
      x.group !== y.group ||
      x.type !== y.type ||
      x.attrs !== y.attrs
    )
      return false;
  }
  return true;
}

// Moves a block's pieces the way the engine maps them through an edit the view made itself:
// a deletion, then an insertion, as the session applies it.
export function mapPieces(
  pieces: readonly Decoration[],
  from: number,
  to: number,
  length: number,
): Decoration[] {
  const map = (at: number, assoc: number) => {
    const deleted = at <= from ? at : at >= to ? at - (to - from) : from;
    if (deleted < from) return deleted;
    if (deleted > from) return deleted + length;
    return assoc < 0 ? from : from + length;
  };
  const out: Decoration[] = [];
  for (const piece of pieces) {
    if (piece.from === piece.to) {
      const at = map(piece.from, -1);
      out.push(at === piece.from ? piece : { ...piece, from: at, to: at });
      continue;
    }
    const start = map(piece.from, 1);
    const end = map(piece.to, -1);
    if (end <= start) continue;
    out.push(start === piece.from && end === piece.to ? piece : { ...piece, from: start, to: end });
  }
  return out.sort(order);
}
