import type { Node as PMNode } from "prosemirror-model";
import { NodeSelection, Selection } from "prosemirror-state";

import { BlockSelection } from "./block-selection";
import { childStart } from "./fast-index";

// What a page is stored in, as far as finding a block again takes. `null` is the page itself.
export type Tree<E> = {
  children(of: E | null): readonly unknown[];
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
  around: readonly { parent: E | null; before: readonly unknown[] }[];
};

export type Cells = { anchor: number; head: number };

export function holdSelection<E extends object>(
  tree: Tree<E>,
  doc: PMNode,
  selection: Selection,
  cells?: Cells,
): Held<E> | null {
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

  const parents = new Map<PMNode, E | null>();
  const held: Block<E>[] = [];
  let around: { parent: E | null; before: readonly unknown[] }[] = [];
  for (const pos of starts) {
    const $pos = doc.resolve(pos);
    let holder = parents.get($pos.parent);
    if (holder === undefined) {
      holder = null;
      const levels = [];
      for (let depth = 0; depth < $pos.depth; depth++) {
        const children = tree.children(holder);
        const index = $pos.index(depth);
        levels.unshift({ parent: holder, before: children.slice(0, index) });
        const child = children[index];
        if (!child) return null;
        holder = child as E;
      }
      levels.unshift({ parent: holder, before: tree.children(holder).slice(0, $pos.index()) });
      if (!held.length) around = levels;
      parents.set($pos.parent, holder);
    }
    const children = tree.children(holder);
    const isShown = holder !== null && children.length === 0;
    const element = isShown ? holder : (children[$pos.index()] as E | undefined);
    if (!element) return null;
    const node = $pos.nodeAfter!;
    held.push({ element, node, letters: tree.letters(element), isShown });
  }
  return {
    kind: cells ? "cells" : selection instanceof BlockSelection ? "blocks" : "node",
    blocks: held,
    ends: cells ? [starts.indexOf(cells.anchor), starts.indexOf(cells.head)] : [0, 0],
    backward: selection instanceof BlockSelection && selection.backward,
    around,
  };
}

type Place = { pos: number; parent: PMNode; index: number };

function placeOf<E>(tree: Tree<E>, doc: PMNode, element: E): Place | null {
  const path: number[] = [];
  let at: E | null = element;
  while (at !== null) {
    const parent: E | null | undefined = tree.parent(at);
    if (parent === undefined) return null;
    path.unshift(tree.children(parent).indexOf(at));
    at = parent;
  }
  let parent = doc;
  let start = 0;
  for (const [depth, index] of path.entries()) {
    if (index < 0 || index >= parent.childCount) return null;
    start += childStart(parent.content, index);
    if (depth === path.length - 1) return { pos: start, parent, index };
    parent = parent.child(index);
    start++;
  }
  return null;
}

function find<E>(tree: Tree<E>, doc: PMNode, block: Block<E>): Place | null {
  const place = placeOf(tree, doc, tree.latest(block.element));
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

// Where what was selected is now: all of it, what is left of it, or null when none is.
export function selectHeld<E>(
  tree: Tree<E>,
  doc: PMNode,
  held: Held<E>,
  cells: (doc: PMNode, anchor: number, head: number) => Selection | null,
): Selection | null {
  const places = held.blocks.map((block) => find(tree, doc, block));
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
export function caretWhereHeld<E>(tree: Tree<E>, doc: PMNode, { around }: Held<E>): Selection {
  for (const { parent, before } of around) {
    const holder = parent === null ? null : placeOf(tree, doc, parent);
    if (parent !== null && !holder) continue;
    const node = holder ? holder.parent.child(holder.index) : doc;
    const children = tree.children(parent);
    let index = 0;
    for (const element of before) {
      const now = children.indexOf(element);
      if (now >= 0) index = now + 1;
    }
    const start = holder ? holder.pos + 1 : 0;
    const $pos = doc.resolve(start + childStart(node.content, Math.min(index, node.childCount)));
    const caret = Selection.findFrom($pos, 1, true) ?? Selection.findFrom($pos, -1, true);
    if (caret) return caret;
  }
  return Selection.atStart(doc);
}
