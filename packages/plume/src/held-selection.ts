import type { Node as PMNode } from "prosemirror-model";
import { NodeSelection, Selection } from "prosemirror-state";

import { BlockSelection } from "./block-selection";
import { childStart } from "./fast-index";
import { headOfOwn } from "./grid";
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
  // The one before it that is left and was there before the change, and what they are in: also of one that is gone.
  before(of: E): { parent: E | null; element: E | null };
  // Whether the change brought it, or its last word.
  isNew(of: E): boolean;
  // Whether the change did anything to its words.
  isChanged(of: E): boolean;
};

type Block<E> = {
  element: E;
  node: PMNode;
  // All that were beside it, and what they were in.
  siblings: Shown<E>;
  parent: PMNode;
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

// By the index of a node in its parent, where text has no element.
type Shown<E> = {
  children: readonly E[];
  at(index: number): E | undefined;
  indexOf(child: E): number;
};

// The elements the children of a node are of, by what the node is stored in; null when that cannot be told. What a
// page that does not fit has, and the schema does not know, is not shown.
function shownBy<E>(tree: Tree<E>) {
  const read = new Map<E | null, Shown<E> | null>();
  return (holder: E | null, node: PMNode): Shown<E> | null => {
    const known = read.get(holder);
    if (known !== undefined) return known;
    const { nodes } = node.type.schema;
    const children = tree.children(holder).filter((child) => nodes[tree.name(child)]);
    const indexes: number[] = [];
    node.forEach((child, _offset, index) => void (child.isText || indexes.push(index)));
    const isEach = children.every(
      (child, index) => tree.name(child) === node.maybeChild(indexes[index] ?? -1)?.type.name,
    );
    const places = new Map(children.map((child, index) => [child, indexes[index]!]));
    const elements = new Map(children.map((child, index) => [indexes[index]!, child]));
    const shown = isEach
      ? {
          children,
          at: (index: number) => elements.get(index),
          indexOf: (child: E) => places.get(child) ?? -1,
        }
      : null;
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
  } else if (selection instanceof NodeSelection) starts = [selection.from];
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
        const child: E | undefined = shown?.at(index);
        if (!shown || !child) return null;
        levels.unshift({ parent: holder, before: shown.children.slice(0, index) });
        holder = child;
      }
      const beside = shownIn(holder, $pos.parent);
      if (!beside) return null;
      const before = beside.children.filter((child) => beside.indexOf(child) < $pos.index());
      levels.unshift({ parent: holder, before });
      if (!held.length) around = levels;
      parents.set($pos.parent, holder);
    }
    const siblings = shownIn(holder, $pos.parent)!;
    const isShown = holder !== null && siblings.children.length === 0;
    const element = isShown ? holder : siblings.at($pos.index());
    if (!element) return null;
    const node = $pos.nodeAfter!;
    const letters = tree.letters(element);
    held.push({ element, node, siblings, parent: $pos.parent, letters, isShown });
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
  if (place.parent.child(place.index).eq(node)) return place;
  // Its words were written into another's place, when someone moved it. One that said the same before is another block.
  const others = new Set<E>();
  block.parent.forEach((child, _offset, index) => {
    const sibling = block.siblings.at(index);
    if (sibling && child.eq(node)) others.add(tree.latest(sibling));
  });
  const holder = tree.parent(tree.latest(block.element)) ?? null;
  const shown = shownIn(holder, place.parent);
  const same: number[] = [];
  place.parent.forEach((child, _offset, index) => {
    if (child.eq(node) && !others.has(shown!.at(index)!)) same.push(index);
  });
  if (same.length !== 1) return place;
  const parentStart = place.pos - childStart(place.parent.content, place.index);
  const index = same[0]!;
  return {
    pos: parentStart + childStart(place.parent.content, index),
    parent: place.parent,
    index,
  };
}

// The element of the line a position is in, by where that stands on the page. What is after it may not be shown yet.
export function lineAt<E>(tree: Tree<E>, doc: PMNode, pos: number): E | null {
  const $pos = doc.resolve(pos);
  if (!$pos.parent.isTextblock) return null;
  const { nodes } = doc.type.schema;
  let holder: E | null = null;
  for (let depth = 0; depth < $pos.depth; depth++) {
    const node = $pos.node(depth);
    const index = $pos.index(depth);
    const children: E[] = tree.children(holder).filter((child) => nodes[tree.name(child)]);
    for (let before = 0; before <= index; before++) {
      const child = children[before];
      if (!child || tree.name(child) !== node.child(before).type.name) return null;
    }
    holder = children[index]!;
  }
  return holder;
}

// The elements that are to go when a change did nothing but take some of a node's children away, by where they stand on
// the page as it was before; null for any other change. Of two that say the same y-tiptap may take the other.
export function elementsGone<E>(tree: Tree<E>, before: PMNode, after: PMNode): readonly E[] | null {
  const path: number[] = [];
  let [old, now] = [before, after];
  while (!old.isTextblock) {
    let start = 0;
    let [oldEnd, newEnd] = [old.childCount, now.childCount];
    while (start < oldEnd && start < newEnd && old.child(start) === now.child(start)) start++;
    while (oldEnd > start && newEnd > start && old.child(oldEnd - 1) === now.child(newEnd - 1)) {
      oldEnd--;
      newEnd--;
    }
    if (start === oldEnd) return null;
    if (start === newEnd)
      return now.childCount ? elementsAt(tree, before, path, start, oldEnd) : null;
    if (oldEnd !== start + 1 || newEnd !== start + 1) return null;
    path.push(start);
    [old, now] = [old.child(start), now.child(start)];
  }
  return null;
}

function elementsAt<E>(
  tree: Tree<E>,
  doc: PMNode,
  path: readonly number[],
  from: number,
  to: number,
): readonly E[] | null {
  const shownIn = shownBy(tree);
  let [holder, node]: [E | null, PMNode] = [null, doc];
  for (const index of [...path, null]) {
    const shown = shownIn(holder, node);
    if (shown?.children.length !== node.childCount) return null;
    if (index === null) return shown.children.slice(from, to);
    [holder, node] = [shown.children[index]!, node.child(index)];
  }
  return null;
}

// Whether a line says now what another said before. Lines that change places are written so, each in the other's words.
export function saysAnothers(page: PMNode, was: PMNode, now: PMNode): boolean {
  if (now === was || !now.content.size || now.content.eq(was.content)) return false;
  let isAnothers = false;
  page.descendants((node) => {
    if (isAnothers) return false;
    if (node.isTextblock && node.content.size === now.content.size)
      isAnothers = node.content.eq(now.content);
    return !node.isTextblock;
  });
  return isAnothers;
}

// Where a caret goes whose line is gone or says something else, or null for one that is right where it is. Another
// line that says the same is another line: only one that did not before the change is the caret's own, moved or made
// into something else.
export function caretWhereLineWas<E>(
  tree: Tree<E>,
  doc: PMNode,
  line: E,
  was: PMNode,
  offset: number,
): number | null {
  const shownIn = shownBy(tree);
  const { size } = was.content;
  const moved: number[] = [];
  const joined: number[] = [];
  const visit = (holder: E | null, node: PMNode, start: number) => {
    const shown = shownIn(holder, node);
    node.forEach((child, childOffset, index) => {
      const element = shown?.at(index);
      if (!element) return;
      const inside = start + childOffset + 1;
      if (!child.isTextblock) return visit(element, child, inside);
      const past = child.content.size - size;
      // At the end of another's too: two lines were made one.
      if (past < 0 || !child.content.cut(past).eq(was.content)) return;
      if (past ? tree.isNew(element) : tree.isChanged(element))
        (past ? joined : moved).push(inside + past + offset);
    });
  };
  if (size) visit(null, doc, 0);
  const own = moved.length ? moved : joined;
  if (own.length === 1) return own[0]!;
  if (tree.parent(line) !== undefined) return null;

  for (let gone: E | null = line; gone !== null;) {
    const { parent, element }: { parent: E | null; element: E | null } = tree.before(gone);
    const holder = parent === null ? null : placeOf(tree, shownIn, doc, parent);
    const beside = element === null ? null : placeOf(tree, shownIn, doc, element);
    gone = parent;
    if ((parent !== null && !holder) || (element !== null && !beside)) continue;
    const pos = beside
      ? beside.pos + beside.parent.child(beside.index).nodeSize
      : holder
        ? holder.pos + 1
        : 0;
    const caret = caretNear(doc, pos);
    const now = caret.$from.parent;
    // Made into something else, and typed in.
    const isSame = now.inlineContent && now.content.size >= offset && caret.from >= pos;
    const isStill = isSame && now.content.cut(0, offset).eq(was.content.cut(0, offset));
    return isStill && size ? caret.from + offset : caret.from;
  }
  return null;
}

type CellsAt = (doc: PMNode, anchor: number, head: number) => Selection | null;

// After any change from elsewhere, what is selected is the same blocks or cells as before, fewer if some are gone, or a
// caret; never another block. Of blocks someone added one between, those on the anchor's side of it stay. Only on a page
// with no line is there no place for a caret: its first object is selected until there is one. `near` is where the
// change left the selection, for the caret after an object in a line.
export function selectHeld<E>(
  tree: Tree<E>,
  doc: PMNode,
  held: Held<E>,
  cells: CellsAt,
  near: number,
): Selection {
  const find = () => {
    const left = whatIsLeft(tree, doc, held, cells);
    if (left) return left;
    const isInLine = held.blocks[0]?.parent.inlineContent;
    const caret = isInLine ? caretNear(doc, near) : caretWhereHeld(tree, doc, held);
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
  const isBackward = held.kind === "cells" ? held.ends[0] > held.ends[1] : held.backward;
  const left = places.filter((place) => place !== null);
  const first = isBackward ? left.at(-1) : left[0];
  if (!first) return null;
  if (held.kind === "node") return NodeSelection.create(doc, first.pos);
  if (held.kind === "cells") {
    const own = new Set(left.map(({ pos }) => pos));
    const [anchor, head] = held.ends.map((end) => places[end]?.pos);
    const from = anchor ?? first.pos;
    // Merged cells may reach further than the two at the ends.
    for (const to of [head, headOfOwn(doc, from, own)]) {
      const selection = to === undefined ? null : cells(doc, from, to);
      if (selection?.ranges.every(({ $from }) => own.has($from.pos - 1))) return selection;
    }
    return cells(doc, from, from);
  }
  const { parent } = first;
  const own = new Set(left.filter((place) => place.parent === parent).map(({ index }) => index));
  let [from, to] = [first.index, first.index + 1];
  while (own.has(from - 1)) from--;
  while (own.has(to)) to++;
  const start = first.pos - childStart(parent.content, first.index);
  const [begin, end] = [from, to].map((index) => start + childStart(parent.content, index));
  return BlockSelection.create(doc, begin!, end!, held.backward);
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
