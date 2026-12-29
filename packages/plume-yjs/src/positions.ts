// y-prosemirror's position conversions walk the fragment from its first child to the position,
// which on a long document costs as much as the rest of a keystroke together. These run the
// same walks (`y-tiptap`'s own functions, unchanged) inside the top-level child that holds the
// position, and take where that child starts from the ProseMirror document instead.
import {
  caretWhereHeld,
  CellSelection,
  childStart,
  holdSelection,
  safely,
  selectHeld,
} from "@lydie/plume";
import type { Held } from "@lydie/plume";
import { Node as PMNode } from "prosemirror-model";
import type { EditorState, Selection, Transaction } from "prosemirror-state";
import { TextSelection } from "prosemirror-state";
import * as Y from "yjs";

import { treeOf } from "./tree";
import { absolutePositionToRelativePosition } from "./y-tiptap/lib/utils/positions/absolutePositionToRelativePosition";
import { createRelativePosition } from "./y-tiptap/lib/utils/positions/createRelativePosition";
import { findAbsolutePositionAfterStructuralChange } from "./y-tiptap/lib/utils/positions/findAbsolutePositionAfterStructuralChange";
import { getRelativeSelection } from "./y-tiptap/lib/utils/positions/getRelativeSelection";
import { isMisresolvedAfterStructuralChange } from "./y-tiptap/lib/utils/positions/isMisresolvedAfterStructuralChange";
import { relativePositionToAbsolutePosition } from "./y-tiptap/lib/utils/positions/relativePositionToAbsolutePosition";
import { restoreRelativeSelection } from "./y-tiptap/lib/utils/positions/restoreRelativeSelection";
import type { ProsemirrorMapping } from "./y-tiptap/types/ProsemirrorMapping";
import type { RelativeSelection as Ends } from "./y-tiptap/types/RelativeSelection";

// With the blocks or cells that are selected, or the node: y-tiptap knows none of them as such.
export type RelativeSelection = Ends & { held?: Held<Y.XmlElement> | null };

export type Positions = {
  doc: Y.Doc;
  type: Y.XmlFragment;
  mapping: ProsemirrorMapping;
  yTypeAt(doc: PMNode, index: number): Y.XmlElement | null;
  indexOf(doc: PMNode, element: Y.XmlElement, node: PMNode): number;
};

// y-tiptap's absolutePositionToRelativePosition. Arriving at a top-level child its walk carries
// the position less where the child starts; it gives the same answer started there. At the
// child's first position it answers from the step before (entering the child), done here.
export function toRelative(binding: Positions, doc: PMNode, pos: number): Y.RelativePosition {
  const $pos = doc.resolve(pos);
  const top = $pos.depth > 0 ? binding.yTypeAt(doc, $pos.index(0)) : null;
  if (!top) return absolutePositionToRelativePosition(pos, binding.type, binding.mapping);
  const local = pos - $pos.before(1) - 1;
  if (local > 0) return absolutePositionToRelativePosition(local, top, binding.mapping);
  const first = top._first === null ? null : (top._first.content as Y.ContentType).type;
  if (first instanceof Y.XmlText) return Y.createRelativePositionFromTypeIndex(first, 0, -1);
  if (first) return createRelativePosition(top, first._item!);
  // Before what someone else writes in the empty line, as a caret in a text is.
  return new Y.RelativePosition(top._item!.id, null, null, -1);
}

// y-tiptap's relativePositionToAbsolutePosition. Its last step adds up the top-level children
// before the one holding the position; the document says where that one starts.
export function toAbsolute(
  binding: Positions,
  doc: PMNode,
  rel: Y.RelativePosition,
): number | null {
  const decoded = Y.createAbsolutePositionFromRelativePosition(rel, binding.doc);
  let top: Y.AbstractType<unknown> | null = decoded?.type ?? null;
  while (top && top._item && top._item.parent !== binding.type) {
    top = top._item.parent as Y.AbstractType<unknown>;
  }
  const node =
    top instanceof Y.XmlElement && top._item && !top._item.deleted
      ? binding.mapping.get(top)
      : undefined;
  const index =
    node instanceof PMNode && top instanceof Y.XmlElement ? binding.indexOf(doc, top, node) : -1;
  if (index < 0 || !(top instanceof Y.XmlElement)) {
    return relativePositionToAbsolutePosition(binding.doc, binding.type, rel, binding.mapping);
  }
  const inner = relativePositionToAbsolutePosition(binding.doc, top, rel, binding.mapping);
  return inner === null ? null : childStart(doc.content, index) + 1 + inner;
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
    const held = safely("what is selected is not known", () =>
      holdSelection(treeOf(binding.type), state.doc, selection, cells),
    );
    return { ...getRelativeSelection(binding, state), held };
  }
  const placeOf = (pos: number) => notingFirstLetter(binding, toRelative(binding, state.doc, pos));
  const anchor = placeOf(selection.anchor);
  return {
    type,
    depth: undefined,
    anchor,
    head: selection.empty ? anchor : placeOf(selection.head),
    absAnchor: selection.anchor,
    absHead: selection.head,
  };
}

// y-tiptap's restoreRelativeSelection, for a text selection.
export function restoreSelection(
  tr: Transaction,
  rel: RelativeSelection | null,
  binding: Positions,
  oldDoc?: PMNode,
) {
  const held = rel?.held;
  if (held) {
    const tree = treeOf(binding.type);
    const selection = safely(
      "what was selected is not found",
      (): Selection | null =>
        selectHeld(tree, tr.doc, held, (doc, anchor, head) =>
          CellSelection.fromJSON(doc, { anchor, head }),
        ) ?? (oldDoc ? caretWhereHeld(tree, tr.doc, held) : null),
    );
    if (selection) {
      tr.setSelection(selection);
      return;
    }
  }
  // Text the schema has no place for is in the fragment and not in the page: a position in it may
  // be past the page's end.
  const { size } = tr.doc.content;
  const isPast = (at: number | null) => at !== null && at > size;
  if (!rel || rel.type !== "text" || rel.anchor === null || rel.head === null) {
    const ends = rel && rel.type !== "all" ? [rel.anchor, rel.head] : [];
    // Then the selection stays where the change itself left it.
    if (ends.some((end) => end !== null && isPast(toAbsolute(binding, tr.doc, end)))) return;
    restoreRelativeSelection(tr, rel, binding, oldDoc);
    return;
  }
  const inPage = (position: Y.RelativePosition) => {
    const at = toAbsolute(binding, tr.doc, position);
    return isPast(at) ? null : at;
  };
  let anchor = inPage(rel.anchor);
  let head = inPage(rel.head);
  if (oldDoc) {
    if (!isThere(binding, tr.doc, rel.anchor, anchor))
      anchor = recover(tr.doc, oldDoc, rel.absAnchor, anchor);
    if (!isThere(binding, tr.doc, rel.head, head))
      head = recover(tr.doc, oldDoc, rel.absHead, head);
  }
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

// Whether what the position is beside is still in the page, in a line: then it is right as it is. y-tiptap also looks
// for a line that says what the caret's did, and takes one further down for a line someone typed in.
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

// y-tiptap's recoverSelectionEndpoint (not exported there), for one that is not.
function recover(
  newDoc: PMNode,
  oldDoc: PMNode,
  oldAbs: number | null | undefined,
  resolved: number | null,
) {
  if (oldAbs == null || oldAbs < 0 || oldAbs > oldDoc.content.size) return resolved;
  const misresolved =
    resolved === null ||
    (oldAbs > 1 && resolved <= 1) ||
    isMisresolvedAfterStructuralChange(oldDoc, newDoc, oldAbs, resolved);
  if (!misresolved) return resolved;
  const recovered = findAbsolutePositionAfterStructuralChange(oldDoc, newDoc, oldAbs);
  return recovered !== null ? recovered : resolved;
}
