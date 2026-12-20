import type { Attrs, MarkType, Node as PMNode, NodeType } from "prosemirror-model";
import type { EditorState, Selection, Transaction } from "prosemirror-state";
import { canJoin, findWrapping, StepMap } from "prosemirror-transform";

import { stateAfter } from "./hypothetical";

// Unlike prosemirror-inputrules, a rule runs after the text is in the document: `start` to
// `end` is the matched text. The native view has already shown it.
export type InputRule = {
  // What a host finds the rule by, to replace or drop it ("heading", "callout", ...).
  name?: string;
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
  // Markdown typed in inline code stays text, as TipTap's rules left it. @lydie/markdown's code
  // mark does not say `code: true`, TipTap's does.
  const around = $cursor.nodeBefore ?? $cursor.nodeAfter;
  if (around?.marks.some((mark) => mark.type.spec.code || mark.type.name === "code")) return null;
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
    // The rule's name, for `Update.ruled`; anything truthy marks a rule's transaction.
    if (tr) return tr.setMeta(INPUT_RULE, rule.name ?? true);
  }
  return null;
}

// Whether a rule fires on Return typed as a newline at the end of the text before the caret, as
// TipTap ran its rules on Enter ("```ts" then Return makes a code block). Then Return types
// "\n" and the rules run on it instead of splitting the block.
export function firesOnReturn(state: EditorState, rules: readonly InputRule[]): boolean {
  const { selection } = state;
  const { $from } = selection;
  if (!rules.length || !selection.empty || !$from.parent.isTextblock) return false;
  if ($from.parent.type.spec.code) return false;
  const tr = runInputRules(stateAfter(state, state.tr.insertText("\n")), rules);
  // Only a rule that takes the newline in (a block rule) counts; a link before it does not.
  return tr !== null && tr.mapping.map($from.pos + 1, -1) <= tr.mapping.map($from.pos, 1);
}

// Gives a rule the name a host finds it by.
export function named(name: string, rule: InputRule): InputRule {
  return { ...rule, name };
}

// The transaction a rule made, and the selection before it.
// What plugins appended to the rule's transaction (TipTap's trailing paragraph) is taken back
// with it.
export type AppliedRule = {
  name?: string;
  tr: Transaction;
  selection: Selection;
  appended?: readonly Transaction[];
};

// Backspace right after an input rule takes the rule back and leaves what was typed, as
// prosemirror-inputrules' undoInputRule does. The typed text is still in the document before
// the rule, so inverting the rule's steps (and those appended to it) is enough.
export function undoInputRule(state: EditorState, applied: AppliedRule): Transaction {
  const tr = state.tr;
  const done = [applied.tr, ...(applied.appended ?? [])];
  for (let at = done.length - 1; at >= 0; at--) {
    const { steps, docs } = done[at]!;
    for (let index = steps.length - 1; index >= 0; index--) {
      tr.step(steps[index]!.invert(docs[index]!));
    }
  }
  return tr.setSelection(applied.selection.map(tr.doc, StepMap.empty));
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
