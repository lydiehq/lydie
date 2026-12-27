// Files put into a page as blocks of their own.
import { Fragment } from "prosemirror-model";
import type { NodeType, ResolvedPos } from "prosemirror-model";
import { TextSelection } from "prosemirror-state";
import type { Command } from "prosemirror-state";

// Where blocks go without taking the place of any text: the empty line `$at` is in, or after the
// innermost block around it that may have one of the type beside it, so out of a cell that may not.
function placeFor($at: ResolvedPos, type: NodeType): { from: number; to: number } | null {
  const line = $at.doc.type.contentMatch.defaultType;
  if (!$at.parent.inlineContent && $at.parent.canReplaceWith($at.index(), $at.index(), type))
    return { from: $at.pos, to: $at.pos };
  for (let { depth } = $at; depth > 0; depth--) {
    const node = $at.node(depth);
    const parent = $at.node(depth - 1);
    const index = $at.index(depth - 1);
    if (
      node.type === line &&
      node.childCount === 0 &&
      parent.canReplaceWith(index, index + 1, type)
    )
      return { from: $at.before(depth), to: $at.after(depth) };
    if (parent.canReplaceWith(index + 1, index + 1, type))
      return { from: $at.after(depth), to: $at.after(depth) };
  }
  return null;
}

// Several at once: put in one by one, the first would be left selected and the second take its
// place. The caret goes to the line after them, made when there is none.
export function insertReferences(type: NodeType, targets: unknown): Command {
  const names = Array.isArray(targets)
    ? targets.filter((target): target is string => typeof target === "string" && target !== "")
    : [];
  return (state, dispatch) => {
    const place = names.length ? placeFor(state.selection.$to, type) : null;
    if (!place) return false;
    if (!dispatch) return true;
    const nodes = Fragment.from(names.map((target) => type.create({ target })));
    const tr = state.tr.replaceWith(place.from, place.to, nodes);
    const end = place.from + nodes.size;
    const $end = tr.doc.resolve(end);
    const line = $end.nodeAfter ? null : $end.parent.type.contentMatch.defaultType;
    if (line) tr.insert(end, line.create());
    const caret = TextSelection.findFrom(tr.doc.resolve(end), 1, true);
    dispatch((caret ? tr.setSelection(caret) : tr).scrollIntoView());
    return true;
  };
}
