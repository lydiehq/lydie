// y-prosemirror's position conversions walk the fragment from its first child to the position,
// which on a long document costs as much as the rest of a keystroke together. These run the
// same walks (`y-tiptap`'s own functions, unchanged) inside the innermost node that holds the
// position, and take where that one starts from the ProseMirror document instead: a page may be one
// long list.
import {
  caretNear,
  caretWhereLineWas,
  CellSelection,
  childStart,
  holdSelection,
  lineAt,
  saysAnothers,
  selectHeld,
} from "@lydie/plume";
import type { Held } from "@lydie/plume";
import { Node as PMNode } from "prosemirror-model";
import type { EditorState, Transaction } from "prosemirror-state";
import { TextSelection } from "prosemirror-state";
import * as Y from "yjs";

import { treeOf } from "./tree";
import type { Since } from "./tree";
import { absolutePositionToRelativePosition } from "./y-tiptap/lib/utils/positions/absolutePositionToRelativePosition";
import { createRelativePosition } from "./y-tiptap/lib/utils/positions/createRelativePosition";
import { getRelativeSelection } from "./y-tiptap/lib/utils/positions/getRelativeSelection";
import { relativePositionToAbsolutePosition } from "./y-tiptap/lib/utils/positions/relativePositionToAbsolutePosition";
import { restoreRelativeSelection } from "./y-tiptap/lib/utils/positions/restoreRelativeSelection";
import type { ProsemirrorMapping } from "./y-tiptap/types/ProsemirrorMapping";
import type { RelativeSelection as Ends } from "./y-tiptap/types/RelativeSelection";

// With the blocks or cells that are selected, or the node: y-tiptap knows none of them as such.
export type RelativeSelection = Ends & {
  held?: Held<Y.XmlElement> | null;
  // The page `absAnchor` and `absHead` are in.
  page?: PMNode;
};

export type Positions = {
  doc: Y.Doc;
  type: Y.XmlFragment;
  mapping: ProsemirrorMapping & { types: WeakMap<PMNode, unknown> };
  yTypeAt(doc: PMNode, index: number): Y.XmlElement | null;
  indexOf(doc: PMNode, element: Y.XmlElement, node: PMNode): number;
};

// Where a node stands in its parent when it is there once, or -1.
export function placeIn({ content }: PMNode, node: PMNode): number {
  const index = content.content.indexOf(node);
  return index >= 0 && content.content.indexOf(node, index + 1) < 0 ? index : -1;
}

// The element of the child of `parent` at `index`, when the mapping has the two for each other.
export function elementAt(
  { mapping }: Pick<Positions, "mapping">,
  type: Y.XmlElement,
  parent: PMNode,
  index: number,
): Y.XmlElement | null {
  const node = parent.child(index);
  const element = mapping.types.get(node);
  if (!(element instanceof Y.XmlElement) || mapping.get(element) !== node) return null;
  const item = element._item;
  return item && !item.deleted && item.parent === type && placeIn(parent, node) === index
    ? element
    : null;
}

// y-tiptap's absolutePositionToRelativePosition. Arriving at a child its walk carries
// the position less where the child starts; it gives the same answer started there. At the
// child's first position it answers from the step before (entering the child), done here.
export function toRelative(binding: Positions, doc: PMNode, pos: number): Y.RelativePosition {
  const $pos = doc.resolve(pos);
  let top = $pos.depth > 0 ? binding.yTypeAt(doc, $pos.index(0)) : null;
  if (!top) return absolutePositionToRelativePosition(pos, binding.type, binding.mapping);
  let depth = 1;
  while (depth < $pos.depth) {
    const inner = elementAt(binding, top, $pos.node(depth), $pos.index(depth));
    if (!inner) break;
    top = inner;
    depth++;
  }
  const local = pos - $pos.before(depth) - 1;
  if (local > 0) return absolutePositionToRelativePosition(local, top, binding.mapping);
  const first = top._first === null ? null : (top._first.content as Y.ContentType).type;
  if (first instanceof Y.XmlText) return Y.createRelativePositionFromTypeIndex(first, 0, -1);
  if (first) return createRelativePosition(top, first._item!);
  // Before what someone else writes in the empty line, as a caret in a text is.
  return new Y.RelativePosition(top._item!.id, null, null, -1);
}

// y-tiptap's relativePositionToAbsolutePosition. It adds up the children before the one holding the
// position, at each level; the document says where that one starts.
export function toAbsolute(
  binding: Positions,
  doc: PMNode,
  rel: Y.RelativePosition,
): number | null {
  const { mapping } = binding;
  const decoded = Y.createAbsolutePositionFromRelativePosition(rel, binding.doc);
  // What the position is in, the innermost first.
  const around: Y.XmlElement[] = [];
  let type: Y.AbstractType<unknown> | null = decoded?.type ?? null;
  while (type && type !== binding.type) {
    if (type instanceof Y.XmlElement) around.push(type);
    type = (type._item?.parent as Y.AbstractType<unknown> | undefined) ?? null;
  }
  let top = type ? around.pop() : undefined;
  let node = top && !top._item!.deleted ? mapping.get(top) : undefined;
  const index = top && node instanceof PMNode ? binding.indexOf(doc, top, node) : -1;
  if (index < 0 || !top)
    return relativePositionToAbsolutePosition(binding.doc, binding.type, rel, mapping);
  let start = childStart(doc.content, index) + 1;
  while (around.length) {
    const next = around.pop()!;
    const child = next._item!.deleted ? undefined : mapping.get(next);
    const at = child instanceof PMNode ? placeIn(node as PMNode, child) : -1;
    if (at < 0) break;
    start += childStart((node as PMNode).content, at) + 1;
    [top, node] = [next, child];
  }
  const inner = relativePositionToAbsolutePosition(binding.doc, top, rel, mapping);
  return inner === null ? null : start + inner;
}

// Where the mapping has lost the line, to an error, it is found by where it stands.
function placeAt(binding: Positions, doc: PMNode, pos: number): Y.RelativePosition {
  const place = toRelative(binding, doc, pos);
  const { parent, parentOffset } = doc.resolve(pos);
  if (!parent.isTextblock || !parent.content.size) return place;
  const line = lineOf(binding.doc, place);
  if (line && binding.mapping.get(line) === parent) return place;
  const own = lineAt(treeOf(binding.type), doc, pos);
  return (own && placeInLine(own, parent, parentOffset)) ?? place;
}

// A position in a line by the words and objects in it, without what y-tiptap notes of them. Null for a line that says
// something else.
function placeInLine(line: Y.XmlElement, node: PMNode, offset: number): Y.RelativePosition | null {
  const objects = node.children.filter((child) => !child.isText);
  const children: unknown[] = line.toArray();
  const words = children.filter((child) => child instanceof Y.XmlText);
  const size = words.reduce((sum, { length }) => sum + length, 0);
  if (size !== node.children.reduce((sum, { text }) => sum + (text?.length ?? 0), 0)) return null;
  let left = offset;
  for (const child of children) {
    if (child instanceof Y.XmlText) {
      if (left <= child.length) return Y.createRelativePositionFromTypeIndex(child, left, -1);
      left -= child.length;
    } else left -= objects.shift()?.nodeSize ?? 1;
    if (left < 0) return null;
  }
  return null;
}

// y-tiptap's getRelativeSelection.
export function relativeSelection(binding: Positions, state: EditorState): RelativeSelection {
  const { selection } = state;
  const json: Record<string, unknown> = selection.toJSON();
  const type = typeof json.type === "string" ? json.type : "text";
  if (type !== "text") {
    const cells =
      selection instanceof CellSelection
        ? { anchor: selection.$anchorCell.pos, head: selection.$headCell.pos }
        : undefined;
    const held = holdSelection(treeOf(binding.type), state.doc, selection, cells);
    return { ...getRelativeSelection(binding, state), held };
  }
  const placeOf = (pos: number) => notingFirstLetter(binding, placeAt(binding, state.doc, pos));
  const anchor = placeOf(selection.anchor);
  return {
    type,
    depth: undefined,
    anchor,
    head: selection.empty ? anchor : placeOf(selection.head),
    absAnchor: selection.anchor,
    absHead: selection.head,
    page: state.doc,
  };
}

// `since` is what Yjs had as the change began. Whatever shows the page again selects by this (the rule is `selectHeld`'s).
export function restoreSelection(
  tr: Transaction,
  rel: RelativeSelection | null,
  binding: Positions,
  since?: Since,
) {
  if (!restoreHeld(tr, rel, binding)) restoreEnds(tr, rel, binding, since);
  keepToText(tr, rel);
}

// For blocks, cells and objects: whether there were any.
export function restoreHeld(
  tr: Transaction,
  rel: RelativeSelection | null,
  binding: Positions,
): boolean {
  if (!rel?.held) return false;
  const at = rel.anchor && toAbsolute(binding, tr.doc, rel.anchor);
  // Text beside blocks is on the page and not shown: a position may be past what is.
  const near = at !== null && at <= tr.doc.content.size ? at : tr.selection.from;
  const cellsAt = (doc: PMNode, anchor: number, head: number) =>
    CellSelection.fromJSON(doc, { anchor, head });
  tr.setSelection(selectHeld(treeOf(binding.type), tr.doc, rel.held, cellsAt, near));
  return true;
}

// Where the line a caret was in is gone, ProseMirror may select the object that is next.
export function keepToText(tr: Transaction, rel: RelativeSelection | null) {
  if (rel?.type === "text" && !(tr.selection instanceof TextSelection))
    tr.setSelection(caretNear(tr.doc, tr.selection.from));
}

// y-tiptap's restoreRelativeSelection, for a text selection.
function restoreEnds(
  tr: Transaction,
  rel: RelativeSelection | null,
  binding: Positions,
  since?: Since,
) {
  // Text the schema has no place for is in the fragment and not in the page: a position in it may
  // be past the page's end.
  const { size } = tr.doc.content;
  const isPast = (at: number | null) => at !== null && at > size;
  if (!rel || rel.type !== "text" || rel.anchor === null || rel.head === null) {
    const ends = rel && rel.type !== "all" ? [rel.anchor, rel.head] : [];
    // Then the selection stays where the change itself left it.
    if (ends.some((end) => end !== null && isPast(toAbsolute(binding, tr.doc, end)))) return;
    restoreRelativeSelection(tr, rel, binding);
    return;
  }
  const inPage = (position: Y.RelativePosition) => {
    const at = toAbsolute(binding, tr.doc, position);
    return isPast(at) ? null : at;
  };
  const now = (position: Y.RelativePosition, was: number | null | undefined) => {
    const at = inPage(position);
    if (!since || !rel.page || typeof was !== "number") return at;
    const $was = rel.page.resolve(was);
    if (!$was.parent.isTextblock) return at;
    const isRight =
      at !== null &&
      isThere(binding, tr.doc, position, at) &&
      !saysAnothers(rel.page, $was.parent, tr.doc.resolve(at).parent);
    const line = isRight ? null : lineOf(binding.doc, position);
    if (!line) return at;
    const tree = treeOf(binding.type, since);
    return caretWhereLineWas(tree, tr.doc, line, $was.parent, $was.parentOffset) ?? at;
  };
  const isCaret = rel.head === rel.anchor && rel.absHead === rel.absAnchor;
  let anchor = now(rel.anchor, rel.absAnchor);
  let head = isCaret ? anchor : now(rel.head, rel.absHead);
  anchor ??= head;
  head ??= anchor;
  if (anchor !== null && head !== null) {
    tr.setSelection(TextSelection.between(tr.doc.resolve(anchor), tr.doc.resolve(head)));
  }
}

// The letter after a position at the start of a line. A line moved past another is written as new text in the
// old places, so that the line is still there does not say that its words are.
const firstLetters = new WeakMap<Y.RelativePosition, Y.ID>();
function notingFirstLetter({ doc }: Positions, position: Y.RelativePosition): Y.RelativePosition {
  if (position.item || !position.type) return position;
  const { content } = Y.getItem(doc.store, position.type) as Y.Item;
  const text = content instanceof Y.ContentType ? content.type : null;
  const letter =
    text instanceof Y.XmlText ? Y.createRelativePositionFromTypeIndex(text, 0).item : null;
  if (letter) firstLetters.set(position, letter);
  return position;
}

// Whether what the position is beside is still in the page, in a line: then it is right as it is.
function isThere(
  { doc }: Positions,
  page: PMNode,
  position: Y.RelativePosition,
  at: number | null,
): boolean {
  if (at === null || !page.resolve(at).parent.isTextblock) return false;
  const id = position.item ?? firstLetters.get(position) ?? position.type;
  if (!id || Y.getState(doc.store, id.client) <= id.clock) return false;
  const beside = Y.getItem(doc.store, id);
  return beside instanceof Y.Item && !beside.deleted;
}

// The line a position is in, also when it is gone. Null once Yjs has thrown away what it was beside.
function lineOf({ store }: Y.Doc, { item, type }: Y.RelativePosition): Y.XmlElement | null {
  const id = item ?? type;
  if (!id || Y.getState(store, id.client) <= id.clock) return null;
  const beside = Y.getItem(store, id);
  if (!(beside instanceof Y.Item)) return null;
  let line: unknown = item ? beside.parent : (beside.content as Y.ContentType).type;
  if (line instanceof Y.XmlText) line = line.parent;
  return line instanceof Y.XmlElement ? line : null;
}
