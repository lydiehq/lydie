import { Fragment, Slice } from "prosemirror-model";
import type { MarkType, ResolvedPos } from "prosemirror-model";
import type { EditorState, Transaction } from "prosemirror-state";

import type { Names } from "../names";

function inLine(names: Names, $pos: ResolvedPos): boolean {
  if (!names.is($pos.parent, "paragraph") || $pos.depth < 2) return false;
  const wrapper = $pos.node($pos.depth - 1);
  if ($pos.index($pos.depth - 1) !== 0) return false;
  return names.isItem(wrapper) || names.is(wrapper, "quote") || names.isToggle(wrapper);
}

// A heading that lands in the line of a toggle, list item, to-do or quote goes in as its text, as
// in Notion, so the block keeps its kind. Null for anything else.
export function headingAsLine(
  names: Names,
  slice: Slice,
  $from: ResolvedPos,
  $to = $from,
): Slice | null {
  const heading = slice.content.childCount === 1 ? slice.content.firstChild : null;
  const paragraph = names.type($from.doc.type.schema, "paragraph");
  if (!heading || !names.is(heading, "heading") || !paragraph) return null;
  if (!inLine(names, $from) || !$to.sameParent($from)) return null;
  return new Slice(Fragment.from(paragraph.create(null, heading.content)), 1, 1);
}

export function headingIntoLine(
  names: Names,
  state: EditorState,
  slice: Slice,
): Transaction | null {
  const line = headingAsLine(names, slice, state.selection.$from, state.selection.$to);
  return line && state.tr.replaceSelection(line);
}

// TipTap's Link on paste: a URL pasted over a selection links the selection and leaves its
// text. TipTap finds URLs with linkifyjs; this takes a scheme, `www.` or a bare domain.
const URL =
  /^(?:[a-z][a-z\d+.-]*:\/\/\S+|www\.\S+\.\S+|[a-z\d-]+(?:\.[a-z\d-]+)*\.[a-z]{2,}(?:[/?#]\S*)?)$/i;

export function linkOverSelection(
  link: MarkType,
  state: EditorState,
  text: string | null,
  fragment: Slice | null,
): Transaction | null {
  const { selection } = state;
  if (selection.empty) return null;
  let pasted = "";
  if (fragment) fragment.content.forEach((node) => (pasted += node.textContent));
  else pasted = text ?? "";
  if (!URL.test(pasted)) return null;
  const href = /^[a-z][a-z\d+.-]*:/i.test(pasted) ? pasted : `https://${pasted}`;
  const tr = state.tr;
  for (const range of selection.ranges) {
    tr.addMark(range.$from.pos, range.$to.pos, link.create({ href }));
  }
  return tr;
}
