import type { Node as PMNode, ResolvedPos } from "prosemirror-model";
import { TextSelection } from "prosemirror-state";
import type { Transaction } from "prosemirror-state";

import { characterEnd } from "./grapheme";

// Text changed inside one line, and nothing else in the document: the line before and after, the range of its
// content that went, and what came for it.
export type LineChange = {
  before: PMNode;
  after: PMNode;
  from: number;
  to: number;
  text: readonly PMNode[];
  // The line and what it is in, as they are after, the outermost first.
  path: readonly PMNode[];
};

export function lineChange(before: PMNode, after: PMNode): LineChange | null {
  const start = before.content.findDiffStart(after.content);
  if (start === null) return null;
  let { a, b } = before.content.findDiffEnd(after.content)!;
  const overlap = start - Math.min(a, b);
  if (overlap > 0) {
    a += overlap;
    b += overlap;
  }
  const [$old, $new] = [before.resolve(start), after.resolve(start)];
  const [line, made] = [$old.parent, $new.parent];
  if (!line.isTextblock || !line.sameMarkup(made) || $old.depth !== $new.depth) return null;
  if (a > $old.end() || b > $new.end()) return null;
  const from = start - $old.start();
  const [gone, text] = [
    line.slice(from, a - $old.start()).content.content,
    made.slice(from, b - $new.start()).content.content,
  ];
  if (![...gone, ...text].every((node) => node.isText)) return null;
  const path = Array.from({ length: $new.depth }, (_, depth) => $new.node(depth + 1));
  return { before: line, after: made, from, to: a - $old.start(), text, path };
}

// The place, or the end of the character it is in: what someone else put in beside a caret, or took away, may
// have made one character of what was two.
export function betweenCharacters({ parent, parentOffset, pos }: ResolvedPos): number {
  if (!parent.isTextblock) return pos;
  // Only the text the place is in, or between: an object is no part of a character.
  let start = 0;
  let text = "";
  for (const node of parent.content.content) {
    if (node.isText) text += node.text!;
    else {
      if (start + text.length >= parentOffset) break;
      start += text.length + node.nodeSize;
      text = "";
    }
  }
  const at = parentOffset - start;
  return at > 0 ? pos - at + characterEnd(text, at) : pos;
}

// The text of a line as views count it: one for each object, whatever it holds.
export function lineUnits(line: PMNode): string {
  let text = "";
  line.forEach((node) => (text += node.isText ? node.text! : "\uFFFC"));
  return text;
}

// The transaction with its caret, or both ends of its selection, between characters.
export function selectingCharacters(tr: Transaction): Transaction {
  const { selection } = tr;
  if (!tr.docChanged || !(selection instanceof TextSelection)) return tr;
  const [anchor, head] = [betweenCharacters(selection.$anchor), betweenCharacters(selection.$head)];
  if (anchor === selection.anchor && head === selection.head) return tr;
  return tr.setSelection(TextSelection.create(tr.doc, anchor, head));
}
