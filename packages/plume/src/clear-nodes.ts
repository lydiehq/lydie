import type { Command, EditorState, Transaction } from "prosemirror-state";
import { liftTarget } from "prosemirror-transform";

import { stateAfter } from "./hypothetical";

// TipTap's clearNodes: the textblocks in the selection become their parent's default block
// (a paragraph) and are lifted out of every wrapper, sweeping until nothing moves.
export function clearNodes(tr: Transaction) {
  const start = tr.mapping.maps.length;
  for (const { $from, $to } of tr.selection.ranges) {
    const from = $from.pos;
    const to = $to.pos;
    let sweeps = 1;
    const range = tr.mapping.slice(start);
    tr.doc.nodesBetween(range.map(from), range.map(to), (_node, pos) => {
      sweeps = Math.max(sweeps, tr.doc.resolve(pos).depth + 1);
    });
    for (let sweep = 0; sweep < sweeps; sweep++) {
      const before = tr.doc;
      const sweepStart = tr.mapping.maps.length;
      const mapped = tr.mapping.slice(start);
      before.nodesBetween(mapped.map(from), mapped.map(to), (node, pos) => {
        if (node.type.isText) return;
        const moved = tr.mapping.slice(sweepStart);
        const $start = tr.doc.resolve(moved.map(pos));
        const $end = tr.doc.resolve(moved.map(pos + node.nodeSize));
        const nodeRange = $start.blockRange($end);
        if (!nodeRange) return;
        const target = liftTarget(nodeRange);
        if (node.type.isTextblock) {
          const { defaultType } = $start.parent.contentMatchAt($start.index());
          const at = tr.doc.nodeAt(nodeRange.start);
          if (
            defaultType &&
            at &&
            !at.hasMarkup(defaultType) &&
            defaultType.validContent(at.content)
          )
            tr.setNodeMarkup(nodeRange.start, defaultType);
        }
        if (target !== null) tr.lift(nodeRange, target);
      });
      if (tr.doc.eq(before)) break;
    }
  }
}

// `command` where it applies, else after `clearNodes`, as TipTap's setNode and toggleList go on.
// TipTap's chain keeps what clearing did even when the command then does nothing (`/Text` in a
// list item takes the line out of the list), so this does too.
export function orAfterClearing(command: Command): Command {
  return (state, dispatch) => {
    if (command(state)) return command(state, dispatch);
    const tr = state.tr;
    clearNodes(tr);
    const cleared: EditorState = stateAfter(state, tr);
    let made: Transaction | null = null;
    const ran = command(cleared, (next) => (made = next));
    if (!ran && !tr.docChanged) return false;
    if (dispatch) {
      const next = made as Transaction | null;
      if (next) {
        for (const step of next.steps) tr.step(step);
        tr.setSelection(next.selection.getBookmark().resolve(tr.doc));
      }
      dispatch(tr);
    }
    return ran;
  };
}
