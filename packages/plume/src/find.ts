import type { Node as PMNode } from "prosemirror-model";

import type { DecorationSpec } from "./decorations";
import type { Definitions } from "./define";
import { isInsideCharacter } from "./grapheme";
import { ReadText } from "./text";

export type FindRequest =
  // Looks for `query`, any case, from the caret on ("" finds nothing).
  | { query: string }
  // To the next match or the one before, around the ends.
  | { step: 1 | -1 }
  // Ends the find. With `select`, the current match becomes the selection.
  | { close: true; select?: boolean };

type Match = { id: string; from: number; to: number };
type Held = { spec: DecorationSpec; from: number; to: number };

const CURRENT = { current: true };

// Lower case where that keeps the length, so offsets still fit.
function fold(text: string): string {
  const lower = text.toLowerCase();
  if (lower.length === text.length) return lower;
  let out = "";
  for (const char of text) {
    const small = char.toLowerCase();
    out += small.length === char.length ? small : char;
  }
  return out;
}

// Which of `places`, in the page's order and none over another, are not wholly before `from` nor after `to`:
// the first, and the one past the last.
function within(places: readonly { from: number; to: number }[], from: number, to: number) {
  const until = (isPast: (place: { from: number; to: number }) => boolean) => {
    let low = 0;
    let high = places.length;
    while (low < high) {
      const middle = (low + high) >> 1;
      if (isPast(places[middle]!)) high = middle;
      else low = middle + 1;
    }
    return low;
  };
  const first = until((place) => place.to > from);
  return [
    first,
    Math.max(
      first,
      until((place) => place.from >= to),
    ),
  ] as const;
}

// A find in the page, in textblocks one at a time: a match may run through marks, not from one
// block into the next. It looks in what folds hide too.
export class Finder {
  query = "";
  matches: Match[] = [];
  private doc: PMNode;
  private needle = "";
  private id: string | null = null;
  private next = 1;
  // Where the current match was found last.
  private at = -1;
  private folded = new WeakMap<PMNode, string>();

  constructor(
    doc: PMNode,
    private definitions: Definitions,
    // Where the first match is looked for: the caret when the find was opened.
    private origin: number,
  ) {
    this.doc = doc;
  }

  get current(): number {
    if (this.matches[this.at]?.id !== this.id)
      this.at = this.matches.findIndex((match) => match.id === this.id);
    return this.at;
  }

  search(query: string) {
    this.query = query;
    this.needle = fold(query);
    this.matches = this.within(0, this.doc.childCount, 0);
    this.goTo(this.origin);
  }

  step(direction: 1 | -1) {
    const { length } = this.matches;
    if (length) this.id = this.matches[(this.current + direction + length) % length]!.id;
  }

  // Follows an edit: `held` is where the matches' decorations were moved to, in the page's order. Only the
  // top-level nodes that changed are searched again.
  update(doc: PMNode, held: readonly Held[]) {
    const old = this.doc.content.content;
    const now = doc.content.content;
    if (doc === this.doc) return;
    let start = 0;
    let from = 0;
    while (start < old.length && start < now.length && old[start] === now[start])
      from += now[start++]!.nodeSize;
    let oldEnd = old.length;
    let newEnd = now.length;
    let to = doc.content.size;
    while (oldEnd > start && newEnd > start && old[oldEnd - 1] === now[newEnd - 1]) {
      oldEnd--;
      to -= now[--newEnd]!.nodeSize;
    }
    const shift = doc.content.size - this.doc.content.size;
    const was = this.matches[this.current];
    this.doc = doc;
    const found = this.within(start, newEnd, from);
    // A match that is still there keeps its id, and with it its block's decorations.
    const ids = new Map<string, string>();
    for (const { spec, ...place } of held.slice(...within(held, from, to)))
      ids.set(`${place.from} ${place.to}`, spec.id);
    for (const match of found) match.id = ids.get(`${match.from} ${match.to}`) ?? match.id;
    const [first, last] = within(this.matches, from, to - shift);
    const before = this.matches.slice(0, first);
    const after = this.matches.slice(last);
    for (const match of after) {
      match.from += shift;
      match.to += shift;
    }
    this.matches = before.concat(found, after);
    if (this.current < 0) this.goTo(was ? was.from : this.origin);
  }

  // Whether these are the matches' decorations as they should be.
  isShown(held: readonly Held[]): boolean {
    const { matches, id } = this;
    if (held.length !== matches.length) return false;
    for (let index = 0; index < matches.length; index++) {
      const match = matches[index]!;
      const { spec, from, to } = held[index]!;
      if (spec.id !== match.id || from !== match.from || to !== match.to) return false;
      if (spec.attrs !== (match.id === id ? CURRENT : undefined)) return false;
    }
    return true;
  }

  decorations(): DecorationSpec[] {
    return this.matches.map(({ id, from, to }) =>
      id === this.id
        ? { id, type: "match", from, to, attrs: CURRENT }
        : { id, type: "match", from, to },
    );
  }

  private goTo(pos: number) {
    const at = this.matches.find((match) => match.from >= pos) ?? this.matches[0];
    this.id = at?.id ?? null;
  }

  private within(start: number, end: number, pos: number): Match[] {
    const found: Match[] = [];
    if (!this.needle) return found;
    for (let index = start; index < end; index++) {
      const node = this.doc.child(index);
      if (node.isTextblock) this.block(node, pos, found);
      else {
        const inside = pos + 1;
        node.descendants((child, at) => {
          if (!child.isTextblock) return true;
          this.block(child, inside + at, found);
          return false;
        });
      }
      pos += node.nodeSize;
    }
    return found;
  }

  private block(block: PMNode, pos: number, found: Match[]) {
    const read = new ReadText(this.definitions, true);
    let hay = this.folded.get(block);
    if (hay === undefined) this.folded.set(block, (hay = fold(read.textOf(block))));
    const { length } = this.needle;
    let at = hay.indexOf(this.needle);
    if (at < 0) return;
    // Where each character is, only for a block that has a match.
    read.block(block, pos);
    for (; at >= 0; at = hay.indexOf(this.needle, at + length)) {
      // Part of a character is none: replacing it would leave the rest.
      if (isInsideCharacter(read.text, at) || isInsideCharacter(read.text, at + length)) continue;
      const from = read.starts[at]!;
      found.push({ id: `m${this.next++}`, from, to: read.ends[at + length - 1]! });
    }
  }
}
