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

// A find in the page, in textblocks one at a time: a match may run through marks, not from one
// block into the next. It looks in what folds hide too.
export class Finder {
  query = "";
  matches: Match[] = [];
  private needle = "";
  private id: string | null = null;
  private doc: PMNode;
  private next = 1;

  constructor(
    doc: PMNode,
    private definitions: Definitions,
    // Where the first match is looked for: the caret when the find was opened.
    private origin: number,
  ) {
    this.doc = doc;
  }

  get current(): number {
    return this.matches.findIndex((match) => match.id === this.id);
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

  // Follows an edit: `held` is where the matches' decorations were moved to. Only the top-level
  // nodes that changed are searched again.
  update(doc: PMNode, held: readonly DecorationSpec[]) {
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
    const ids = new Map(held.map((spec) => [`${spec.from} ${spec.to}`, spec.id]));
    for (const match of found) match.id = ids.get(`${match.from} ${match.to}`) ?? match.id;
    const before = this.matches.filter((match) => match.to <= from);
    const after = this.matches.filter((match) => match.from >= to - shift);
    for (const match of after) {
      match.from += shift;
      match.to += shift;
    }
    this.matches = [...before, ...found, ...after];
    if (this.current < 0) this.goTo(was ? was.from : this.origin);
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
    read.block(block, pos);
    const hay = fold(read.text);
    const { length } = this.needle;
    for (let at = hay.indexOf(this.needle); at >= 0; at = hay.indexOf(this.needle, at + length)) {
      // Part of a character is none: replacing it would leave the rest.
      if (isInsideCharacter(read.text, at) || isInsideCharacter(read.text, at + length)) continue;
      const from = read.starts[at]!;
      found.push({ id: `m${this.next++}`, from, to: read.ends[at + length - 1]! });
    }
  }
}
