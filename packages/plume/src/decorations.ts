import type { Mappable } from "prosemirror-transform";

import type { Attrs, Decoration } from "./types";

// What a host sets, in ProseMirror positions. `from === to` is a caret.
export type DecorationSpec = { id: string; type: string; from: number; to: number; attrs?: Attrs };

// A range cut into blocks: the key and offsets of each piece.
export type Cut = (from: number, to: number) => { key: string; from: number; to: number }[];

type Entry = {
  uid: string;
  group: string;
  spec: DecorationSpec;
  from: number;
  to: number;
  // Blocks that hold a piece of it.
  keys: string[];
  dead: boolean;
};

const NO_ATTRS: Attrs = {};

// Decorations kept in document positions, mapped through every transaction, and cut into
// the pieces each block holds. Only the entries a change can have moved within their blocks
// are cut again, so a block without a changed decoration keeps its list (and its object).
export class Decorations {
  private groups = new Map<string, Entry[]>();
  private pieces = new Map<string, Map<string, Decoration>>();
  private lists = new Map<string, readonly Decoration[]>();
  // Added or dropped since the last sync.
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

  set(group: string, specs: readonly DecorationSpec[]) {
    for (const entry of this.groups.get(group) ?? []) this.drop(entry);
    const entries = specs.map((spec): Entry => ({
      uid: `${group}\n${spec.id}`,
      group,
      spec,
      from: Math.min(spec.from, spec.to),
      to: Math.max(spec.from, spec.to),
      keys: [],
      dead: false,
    }));
    if (entries.length) this.groups.set(group, entries);
    else this.groups.delete(group);
    for (const entry of entries) this.pending.add(entry);
  }

  // Text typed at either edge stays outside a range; a caret stays before it.
  map(mapping: Mappable) {
    for (const [group, entries] of this.groups) {
      let kept: Entry[] | null = null;
      for (let index = 0; index < entries.length; index++) {
        const entry = entries[index]!;
        if (entry.from === entry.to) {
          entry.from = entry.to = mapping.map(entry.from, -1);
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
        }
        kept?.push(entry);
      }
      if (kept?.length) this.groups.set(group, kept);
      else if (kept) this.groups.delete(group);
    }
  }

  // Cuts again what was added or dropped, and what lies in `region` (the part of the document
  // that changed). Returns the keys whose list changed.
  sync(region: { from: number; to: number } | null, cut: Cut): string[] {
    const dirty = new Set<string>();
    const place = (entry: Entry) => {
      for (const key of entry.keys) {
        this.pieces.get(key)?.delete(entry.uid);
        dirty.add(key);
      }
      entry.keys = [];
      if (entry.dead) return;
      const { spec, group } = entry;
      for (const piece of cut(entry.from, entry.to)) {
        let held = this.pieces.get(piece.key);
        if (!held) this.pieces.set(piece.key, (held = new Map()));
        held.set(entry.uid, {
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
    for (const entry of pending) place(entry);
    if (region) {
      for (const entries of this.groups.values()) {
        for (const entry of entries) {
          if (!pending.has(entry) && entry.from <= region.to && entry.to >= region.from) {
            place(entry);
          }
        }
      }
    }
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
