import type { Attrs, MarkType, Node as PMNode, NodeType } from "prosemirror-model";
import type { EditorState, Selection, Transaction } from "prosemirror-state";
import { canJoin, findWrapping, StepMap } from "prosemirror-transform";

// Unlike prosemirror-inputrules, a rule runs after the text is in the document: `start` to
// `end` is the matched text. The native view has already shown it.
export type InputRule = {
  match: RegExp;
  handler: (
    state: EditorState,
    match: RegExpExecArray,
    start: number,
    end: number,
  ) => Transaction | null;
};

type AttrsOf = Attrs | null | ((match: RegExpExecArray) => Attrs | null);

const attrsOf = (attrs: AttrsOf | undefined, match: RegExpExecArray) =>
  typeof attrs === "function" ? attrs(match) : (attrs ?? null);

// The meta every rule's transaction carries, under the name TipTap's rules use, so its
// Collaboration extension and Plume's Yjs binding start a new undo step for it.
export const INPUT_RULE = "inputRule";

export function runInputRules(state: EditorState, rules: readonly InputRule[]): Transaction | null {
  const { selection } = state;
  if (!selection.empty) return null;
  const $cursor = selection.$from;
  if (!$cursor.parent.isTextblock || $cursor.parent.type.spec.code) return null;
  const before = $cursor.parent.textBetween(
    Math.max(0, $cursor.parentOffset - 500),
    $cursor.parentOffset,
    undefined,
    "\uFFFC",
  );
  for (const rule of rules) {
    const match = rule.match.exec(before);
    if (!match) continue;
    const tr = rule.handler(state, match, $cursor.pos - match[0].length, $cursor.pos);
    if (tr) return tr.setMeta(INPUT_RULE, true);
  }
  return null;
}

// The transaction a rule made, and the selection before it.
export type AppliedRule = { tr: Transaction; selection: Selection };

// Backspace right after an input rule takes the rule back and leaves what was typed, as
// prosemirror-inputrules' undoInputRule does. The typed text is still in the document before
// the rule, so inverting the rule's steps is enough.
export function undoInputRule(
  state: EditorState,
  { tr: rule, selection }: AppliedRule,
): Transaction {
  const tr = state.tr;
  for (let index = rule.steps.length - 1; index >= 0; index--) {
    tr.step(rule.steps[index]!.invert(rule.docs[index]!));
  }
  return tr.setSelection(selection.map(tr.doc, StepMap.empty));
}

export function textblockTypeRule(match: RegExp, type: NodeType, attrs?: AttrsOf): InputRule {
  return {
    match,
    handler(state, found, start, end) {
      const $start = state.doc.resolve(start);
      if (!$start.node(-1).canReplaceWith($start.index(-1), $start.indexAfter(-1), type))
        return null;
      return state.tr.delete(start, end).setBlockType(start, start, type, attrsOf(attrs, found));
    },
  };
}

export function wrappingRule(
  match: RegExp,
  type: NodeType,
  attrs?: AttrsOf,
  joins?: (match: RegExpExecArray, before: PMNode) => boolean,
): InputRule {
  return {
    match,
    handler(state, found, start, end) {
      const tr = state.tr.delete(start, end);
      const range = tr.doc.resolve(start).blockRange();
      const wrapping = range && findWrapping(range, type, attrsOf(attrs, found));
      if (!range || !wrapping) return null;
      tr.wrap(range, wrapping);
      const before = tr.doc.resolve(start - 1).nodeBefore;
      if (
        before &&
        before.type === type &&
        canJoin(tr.doc, start - 1) &&
        (!joins || joins(found, before))
      ) {
        tr.join(start - 1);
      }
      return tr;
    },
  };
}

// The pattern's first group is the text with its delimiters, the second the text inside.
export function markRule(match: RegExp, type: MarkType): InputRule {
  return {
    match,
    handler(state, found, _start, end) {
      const whole = found[1];
      const inner = found[2];
      if (!whole || !inner) return null;
      const from = end - whole.length;
      const open = whole.indexOf(inner);
      const $from = state.doc.resolve(from);
      if (!$from.parent.type.allowsMarkType(type)) return null;
      return state.tr
        .delete(from + open + inner.length, end)
        .delete(from, from + open)
        .addMark(from, from + inner.length, type.create())
        .removeStoredMark(type);
    },
  };
}
