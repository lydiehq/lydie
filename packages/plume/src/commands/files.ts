// Files put into a page as blocks of their own.
import { Fragment } from "prosemirror-model";
import type { NodeType, ResolvedPos } from "prosemirror-model";
import type { Command } from "prosemirror-state";

import { caretInLineAt } from "./basics";

// Where blocks go without taking the place of any text: the empty line `$at` is in, or after the
// innermost block around it that may have them beside it, so out of a cell that may not.
function placeFor($at: ResolvedPos, nodes: Fragment): { from: number; to: number } | null {
  const line = $at.doc.type.contentMatch.defaultType;
  if (!$at.parent.inlineContent && $at.parent.canReplace($at.index(), $at.index(), nodes))
    return { from: $at.pos, to: $at.pos };
  for (let { depth } = $at; depth > 0; depth--) {
    const node = $at.node(depth);
    const parent = $at.node(depth - 1);
    const index = $at.index(depth - 1);
    if (node.type === line && node.childCount === 0 && parent.canReplace(index, index + 1, nodes))
      return { from: $at.before(depth), to: $at.after(depth) };
    if (parent.canReplace(index + 1, index + 1, nodes))
      return { from: $at.after(depth), to: $at.after(depth) };
  }
  return null;
}

// Several at once, as one step to undo. Each target is a name as it is, not read as a reference.
export function insertReferences(type: NodeType, targets: unknown): Command {
  const names = Array.isArray(targets)
    ? targets.filter((target): target is string => typeof target === "string" && target !== "")
    : [];
  const nodes = Fragment.from(names.map((target) => type.create({ target })));
  return ({ selection, tr }, dispatch) => {
    const place = names.length ? placeFor(selection.$to, nodes) : null;
    if (!place) return false;
    if (!dispatch) return true;
    tr.replaceWith(place.from, place.to, nodes);
    dispatch(caretInLineAt(tr, place.from + nodes.size).scrollIntoView());
    return true;
  };
}
