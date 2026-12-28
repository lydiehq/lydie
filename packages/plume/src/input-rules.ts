import type { Attrs, MarkType, Node as PMNode, NodeType } from "prosemirror-model";
import { Selection } from "prosemirror-state";
import type { EditorState, Transaction } from "prosemirror-state";
import { canJoin, findWrapping, StepMap } from "prosemirror-transform";

import { addressOf } from "./addresses";
import { caretAfterBlock } from "./commands/basics";
import { parseReference } from "./commands/references";
import { takesBlock } from "./grid";
import { stateAfter } from "./hypothetical";
import { namesOf } from "./names";
import type { Names } from "./names";

// Unlike prosemirror-inputrules, a rule runs after the text is in the document: `start` to
// `end` is the matched text. The native view has already shown it.
export type InputRule = {
  // What a host finds the rule by, to replace or drop it ("heading", "callout", ...).
  name?: string;
  match: RegExp;
  // What it does is part of the typing: no undo step of its own, and Backspace does not take it back.
  partOfTyping?: true;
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

const LOOK_BACK = 500;

// The block's last text before `end`, U+FFFC for each position an inline node takes: a place in it
// is as far from the caret as the position it stands for.
function textBefore(block: PMNode, end: number): string {
  let text = "";
  block.nodesBetween(Math.max(0, end - LOOK_BACK), end, (node, pos) => {
    text += node.isText
      ? node.text!.slice(Math.max(0, end - LOOK_BACK - pos), end - pos)
      : "\uFFFC".repeat(node.nodeSize);
    return false;
  });
  return text.slice(-LOOK_BACK);
}

// prosemirror-history puts what is appended to a transaction in the step before it.
const partOfTyping = (tr: Transaction) => tr.setMeta("appendedTransaction", tr);

export const isPartOfTyping = (tr: Transaction): boolean =>
  tr.getMeta("appendedTransaction") === tr;

export function runInputRules(state: EditorState, rules: readonly InputRule[]): Transaction | null {
  const { selection } = state;
  if (!selection.empty) return null;
  const $cursor = selection.$from;
  if (!$cursor.parent.isTextblock || $cursor.parent.type.spec.code) return null;
  // Markdown typed in inline code stays text, as TipTap's rules left it. Its code mark says
  // `code: true`; a schema whose does not has the role.
  const { code } = namesOf(state.schema).roles;
  const typed = $cursor.nodeBefore;
  if (typed?.marks.some((mark) => mark.type.spec.code || mark.type.name === code)) return null;
  const before = textBefore($cursor.parent, $cursor.parentOffset);
  for (const rule of rules) {
    const match = rule.match.exec(before);
    if (!match) continue;
    const tr = rule.handler(state, match, $cursor.pos - match[0].length, $cursor.pos);
    if (tr && rule.partOfTyping) return partOfTyping(tr);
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
  const taking = rules.filter((rule) => !rule.partOfTyping);
  const tr = runInputRules(stateAfter(state, state.tr.insertText("\n")), taking);
  // Only a rule that takes the newline in (a block rule) counts; a link before it does not.
  return tr !== null && tr.mapping.map($from.pos + 1, -1) <= tr.mapping.map($from.pos, 1);
}

// Return and a line break end a word as a space does: `made` is what the key did in `before`, `state`
// what came of it.
export function linkBeforeBreak(
  before: EditorState,
  made: Transaction,
  state: EditorState,
  rules: readonly InputRule[],
): Transaction | null {
  if (!made.docChanged) return null;
  const end = made.mapping.map(before.selection.from, -1);
  const { parent, parentOffset } = state.doc.resolve(end);
  if (!parent.isTextblock || parent.type.spec.code || state.selection.from <= end) return null;
  const text = `${textBefore(parent, parentOffset)}\n`;
  for (const rule of rules) {
    const match = rule.partOfTyping && rule.match.exec(text);
    const tr = match && rule.handler(state, match, end + 1 - match[0].length, end);
    if (tr) return partOfTyping(tr);
  }
  return null;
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

// The match becomes a node. `range` is the group replaced, which ends the match (all of it without
// one), `text` the group that becomes the node's text, `reference` the group read as the text
// between double brackets.
export function replaceRule(
  match: RegExp,
  type: NodeType,
  given: {
    attributes?: (match: RegExpExecArray) => Attrs;
    range?: number;
    text?: number;
    reference?: number;
  } = {},
): InputRule {
  const { attributes, range, text, reference } = given;
  return {
    match,
    handler(state, found, _start, end) {
      const from = end - (found[range ?? 0] ?? "").length;
      if (!takesBlock(state.doc.resolve(from), type)) return null;
      const attrs =
        reference === undefined
          ? (attributes?.(found) ?? null)
          : parseReference(found[reference] ?? "");
      const inner = text === undefined ? "" : found[text];
      const node = type.create(attrs, inner ? state.schema.text(inner) : null);
      const tr = state.tr.replaceWith(from, end, node);
      // TipTap leaves an image that is a block selected, and the next letter replaces it.
      return type.isInline ? tr : caretAfterBlock(tr);
    },
  };
}

// A line that is nothing but the match becomes the block, and the caret goes to the next.
export function replaceBlockRule(
  match: RegExp,
  type: NodeType,
  reference: number,
  names: Names,
): InputRule {
  return {
    match,
    handler(state, found, start, end) {
      const $start = state.doc.resolve(start);
      if (start !== $start.start() || end !== $start.end()) return null;
      if (!takesBlock($start, type)) return null;
      const before = $start.before();
      const node = type.create(parseReference((found[reference] ?? "").trim()));
      const tr = state.tr.replaceWith(before, $start.after(), node);
      // There is always a line to go on in after the last block.
      const paragraph = names.type(state.schema, "paragraph");
      if (paragraph && before + 1 === tr.doc.content.size)
        tr.insert(before + 1, paragraph.create());
      return tr.setSelection(Selection.near(tr.doc.resolve(before + 1)));
    },
  };
}

export function ruleBlock(match: RegExp, type: NodeType): InputRule {
  return {
    match,
    handler: (state, _found, start, end) =>
      takesBlock(state.doc.resolve(start), type)
        ? state.tr.insert(start - 1, type.create()).delete(start + 1, end + 1)
        : null,
  };
}

// The nearest `from` around the block becomes the node; without one the block is wrapped in it.
export function convertRule(
  match: RegExp,
  type: NodeType,
  from: NodeType,
  attributes?: (match: RegExpExecArray) => Attrs,
): InputRule {
  return {
    match,
    handler(state, found, start, end) {
      const attrs = attributes?.(found) ?? null;
      const $from = state.doc.resolve(start);
      const tr = state.tr.delete(start, end);
      for (let depth = $from.depth - 1; depth > 0; depth--) {
        if ($from.node(depth).type === from)
          return tr.setNodeMarkup($from.before(depth), type, attrs);
      }
      const range = tr.doc.resolve(start).blockRange();
      const wrapping = range && findWrapping(range, type, attrs);
      return range && wrapping ? tr.wrap(range, wrapping) : null;
    },
  };
}

// The pattern's first group is the word before the space typed, which becomes a link when it is an
// address and no `not` mark is on it. The space is in no link that ends there, where links are inclusive.
export function autolinkRule(match: RegExp, link: MarkType, not?: MarkType): InputRule {
  return {
    match,
    partOfTyping: true,
    handler(state, found, start, end) {
      const $start = state.doc.resolve(start);
      if (!$start.parent.type.allowsMarkType(link)) return null;
      const { tr } = state;
      const $end = state.doc.resolve(end);
      const typed =
        end - start === found[0].length ? link.isInSet($end.nodeBefore?.marks ?? []) : null;
      if (typed && !typed.isInSet($end.nodeAfter?.marks ?? []))
        tr.removeMark(end - 1, end, link).removeStoredMark(link);
      const word = found[1]!;
      const from = start + found[0].indexOf(word);
      const address = addressOf(word);
      // One longer than the text looked at.
      const cut = found.index === 0 && start > $start.start();
      if (address && !cut) {
        const [a, b] = [from + address.from, from + address.to];
        const { doc } = state;
        if (!doc.rangeHasMark(a, b, link) && !(not && doc.rangeHasMark(a, b, not)))
          tr.addMark(a, b, link.create({ href: address.href }));
      }
      return tr.docChanged ? tr : null;
    },
  };
}

// The pattern's first group is the address, which becomes a link where no `not` mark is.
export function linkRule(match: RegExp, link: MarkType, not?: MarkType): InputRule {
  return {
    match,
    handler(state, found, start, end) {
      const url = found[1]!;
      const from = start + found[0].indexOf(url);
      const to = from + url.length;
      if (to > end || state.doc.rangeHasMark(from, to, link)) return null;
      if (not && state.doc.rangeHasMark(from, to, not)) return null;
      if (!state.doc.resolve(from).parent.type.allowsMarkType(link)) return null;
      const href = url.startsWith("www.") ? `https://${url}` : url;
      return state.tr.addMark(from, to, link.create({ href }));
    },
  };
}
