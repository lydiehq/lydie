import type { Node as PMNode } from "prosemirror-model";
import { NodeSelection, Selection } from "prosemirror-state";

import { BlockSelection } from "./block-selection";
import { childStart } from "./fast-index";
import { safely } from "./safely";

// What a page is stored in, as far as finding a block again takes. `null` is the page itself.
export type Tree<E> = {
  // Its elements: a page that does not fit may have text beside its blocks.
  children(of: E | null): readonly E[];
  name(of: E): string;
  // Undefined for one that is not on the page.
  parent(of: E): E | null | undefined;
  // The one that stands for it now, after an undo put it back.
  latest(of: E): E;
  // Its first and last letter; a store that writes a moved line into another's place leaves neither.
  letters(of: E): readonly unknown[];
  isGone(letter: unknown): boolean;
};

type Block<E> = {
  element: E;
  node: PMNode;
  letters: readonly unknown[];
  // The line shown in a container that holds none.
  isShown: boolean;
};
// Selected blocks, cells or one node, by what they are stored in.
export type Held<E> = {
  kind: "blocks" | "cells" | "node";
  blocks: readonly Block<E>[];
  // Of cells: which are the anchor's and the head's.
  ends: readonly [anchor: number, head: number];
  backward: boolean;
  // What they are in, the innermost first, with what is before them there.
  around: readonly { parent: E | null; before: readonly E[] }[];
  // Where they began, for when nothing else is known of them.
  from: number;
};

const UNKNOWN = { blocks: [], ends: [0, 0], backward: false, around: [] } as const;

// What was selected when an object had to be, on a page with no line for a caret.
const standIns = new WeakMap<Selection, unknown>();

export type Cells = { anchor: number; head: number };

type Shown<E> = { children: readonly E[]; indexOf(child: E): number };

// The elements the children of a node are of, by what the node is stored in; null when that cannot be told. What a
// page that does not fit has, and the schema does not know, is not shown.
function shownBy<E>(tree: Tree<E>) {
  const read = new Map<E | null, Shown<E> | null>();
  return (holder: E | null, node: PMNode): Shown<E> | null => {
    const known = read.get(holder);
    if (known !== undefined) return known;
    const { nodes } = node.type.schema;
    const children = tree.children(holder).filter((child) => nodes[tree.name(child)]);
    const isEach = children.every(
      (child, index) => tree.name(child) === node.maybeChild(index)?.type.name,
    );
    const places = new Map(children.map((child, index) => [child, index]));
    const shown = isEach ? { children, indexOf: (child: E) => places.get(child) ?? -1 } : null;
    read.set(holder, shown);
    return shown;
  };
}

// Null for a selection in text.
export function holdSelection<E extends object>(
  tree: Tree<E>,
  doc: PMNode,
  selection: Selection,
  cells?: Cells,
): Held<E> | null {
  const before = standIns.get(selection);
  if (before) return before as Held<E>;
  const { $from } = selection;
  let starts: number[] = [];
  if (cells) starts = selection.ranges.map((range) => range.$from.pos - 1).sort((a, b) => a - b);
  else if (selection instanceof BlockSelection) {
    const { parent } = $from;
    for (let index = $from.index(), pos = selection.from; pos < selection.to; index++) {
      starts.push(pos);
      pos += parent.child(index).nodeSize;
    }
  } else if (selection instanceof NodeSelection && !$from.parent.inlineContent)
    starts = [selection.from];
  if (!starts.length) return null;
  const kind = cells ? "cells" : selection instanceof BlockSelection ? "blocks" : "node";
  const { from } = selection;
  return (
    safely("what is selected is not known", () => {
      const held = holdBlocks(tree, doc, starts);
      const ends: Held<E>["ends"] = cells
        ? [starts.indexOf(cells.anchor), starts.indexOf(cells.head)]
        : [0, 0];
      const backward = selection instanceof BlockSelection && selection.backward;
      return held && { ...held, kind, ends, backward, from };
    }) ?? { ...UNKNOWN, kind, from }
  );
}

function holdBlocks<E extends object>(
  tree: Tree<E>,
  doc: PMNode,
  starts: readonly number[],
): Pick<Held<E>, "blocks" | "around"> | null {
  const shownIn = shownBy(tree);
  const parents = new Map<PMNode, E | null>();
  const held: Block<E>[] = [];
  let around: { parent: E | null; before: readonly E[] }[] = [];
  for (const pos of starts) {
    const $pos = doc.resolve(pos);
    let holder = parents.get($pos.parent);
    if (holder === undefined) {
      holder = null;
      const levels = [];
      for (let depth = 0; depth < $pos.depth; depth++) {
        const shown: Shown<E> | null = shownIn(holder, $pos.node(depth));
        const index = $pos.index(depth);
        const child: E | undefined = shown?.children[index];
        if (!shown || !child) return null;
        levels.unshift({ parent: holder, before: shown.children.slice(0, index) });
        holder = child;
      }
      const siblings = shownIn(holder, $pos.parent)?.children;
      if (!siblings) return null;
      levels.unshift({ parent: holder, before: siblings.slice(0, $pos.index()) });
      if (!held.length) around = levels;
      parents.set($pos.parent, holder);
    }
    const children = shownIn(holder, $pos.parent)!.children;
    const isShown = holder !== null && children.length === 0;
    const element = isShown ? holder : children[$pos.index()];
    if (!element) return null;
    const node = $pos.nodeAfter!;
    held.push({ element, node, letters: tree.letters(element), isShown });
  }
  return { blocks: held, around };
}

type Place = { pos: number; parent: PMNode; index: number };

function placeOf<E>(
  tree: Tree<E>,
  shownIn: ReturnType<typeof shownBy<E>>,
  doc: PMNode,
  element: E,
): Place | null {
  const path: E[] = [];
  for (let at: E | null | undefined = element; at !== null; at = tree.parent(at)) {
    if (at === undefined) return null;
    path.unshift(at);
  }
  let place: Place | null = null;
  let [holder, parent, start]: [E | null, PMNode, number] = [null, doc, 0];
  for (const each of path) {
    const index: number = shownIn(holder, parent)?.indexOf(each) ?? -1;
    if (index < 0) return null;
    const pos: number = start + childStart(parent.content, index);
    place = { pos, parent, index };
    [holder, parent, start] = [each, parent.child(index), pos + 1];
  }
  return place;
}

function find<E>(
  tree: Tree<E>,
  shownIn: ReturnType<typeof shownBy<E>>,
  doc: PMNode,
  block: Block<E>,
): Place | null {
  const place = placeOf(tree, shownIn, doc, tree.latest(block.element));
  if (!place) return null;
  if (block.isShown) {
    const holder = place.parent.child(place.index);
    return holder.childCount ? { pos: place.pos + 1, parent: holder, index: 0 } : null;
  }
  const { letters, node } = block;
  if (!letters.length || !letters.every((letter) => tree.isGone(letter))) return place;
  // Its words were written into another's place, when someone moved it.
  const same: number[] = [];
  place.parent.forEach((child, _offset, index) => void (child.eq(node) && same.push(index)));
  if (same.length !== 1) return place;
  const parentStart = place.pos - childStart(place.parent.content, place.index);
  const index = same[0]!;
  return {
    pos: parentStart + childStart(place.parent.content, index),
    parent: place.parent,
    index,
  };
}

type CellsAt = (doc: PMNode, anchor: number, head: number) => Selection | null;

// After any change from elsewhere, what is selected is the same blocks or cells as before, fewer if some are gone, or a
// caret; never another block. Only on a page with no line is there no place for a caret: its first object is selected
// until there is one.
export function selectHeld<E>(
  tree: Tree<E>,
  doc: PMNode,
  held: Held<E>,
  cells: CellsAt,
): Selection {
  const find = () => {
    const left = whatIsLeft(tree, doc, held, cells);
    if (left) return left;
    const caret = caretWhereHeld(tree, doc, held);
    if (standIns.has(caret)) standIns.set(caret, held);
    return caret;
  };
  return safely("what was selected is not found", find) ?? caretNear(doc, held.from);
}

// The same for a caret: what it was in may be gone, and ProseMirror then selects the object that is next.
export function caretNear(doc: PMNode, pos: number): Selection {
  const $pos = doc.resolve(Math.min(pos, doc.content.size));
  const caret = Selection.findFrom($pos, 1, true) ?? Selection.findFrom($pos, -1, true);
  if (caret) return caret;
  const object = Selection.atStart(doc);
  standIns.set(object, { ...UNKNOWN, kind: "node", from: pos });
  return object;
}

function whatIsLeft<E>(
  tree: Tree<E>,
  doc: PMNode,
  held: Held<E>,
  cells: CellsAt,
): Selection | null {
  const shownIn = shownBy(tree);
  const places = held.blocks.map((block) => find(tree, shownIn, doc, block));
  const first = places.find((place) => place !== null);
  if (!first) return null;
  const left = places
    .filter((place) => place !== null)
    .filter(({ parent }) => held.kind === "cells" || parent === first.parent)
    .map(({ pos }) => pos)
    .sort((a, b) => a - b);
  if (held.kind === "node") return NodeSelection.create(doc, first.pos);
  if (held.kind === "cells") {
    const [anchor, head] = held.ends.map((end) => places[end]?.pos);
    const isBackward = held.ends[0] > held.ends[1];
    const [one, other] = isBackward ? [left.at(-1)!, left[0]!] : [left[0]!, left.at(-1)!];
    return cells(doc, anchor ?? one, head ?? other);
  }
  const last = left.at(-1)!;
  return BlockSelection.create(doc, left[0]!, last + doc.nodeAt(last)!.nodeSize, held.backward);
}

// A caret where they were, when none of them is left.
function caretWhereHeld<E>(tree: Tree<E>, doc: PMNode, { around, from }: Held<E>): Selection {
  const shownIn = shownBy(tree);
  for (const { parent, before } of around) {
    const holder = parent === null ? null : placeOf(tree, shownIn, doc, parent);
    if (parent !== null && !holder) continue;
    const node = holder ? holder.parent.child(holder.index) : doc;
    const shown = shownIn(parent, node);
    let index = 0;
    for (const element of before) {
      const now = shown?.indexOf(element) ?? -1;
      if (now >= 0) index = now + 1;
    }
    const start = holder ? holder.pos + 1 : 0;
    const $pos = doc.resolve(start + childStart(node.content, Math.min(index, node.childCount)));
    const caret = Selection.findFrom($pos, 1, true) ?? Selection.findFrom($pos, -1, true);
    if (caret) return caret;
  }
  return caretNear(doc, from);
}
