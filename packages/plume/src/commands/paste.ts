import { Fragment, Slice } from "prosemirror-model";
import type { MarkType, Node as PMNode, ResolvedPos } from "prosemirror-model";
import type { EditorState, Transaction } from "prosemirror-state";

import { addressesIn } from "../addresses";
import type { MarkRole, Names } from "../names";
import { pasteSlice, pasteText } from "../paste";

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

// TipTap's Link on paste: an address pasted over a selection links the selection and leaves its text.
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
  const [address] = addressesIn(pasted, true);
  const all = address?.from === 0 && address.to === pasted.length;
  const local = /^localhost(?::\d+)?(?:[/?#]\S*)?$/i.test(pasted);
  if (!all && !local) return null;
  const href = all ? address.href : `https://${pasted}`;
  const tr = state.tr;
  for (const range of selection.ranges) {
    tr.addMark(range.$from.pos, range.$to.pos, link.create({ href }));
  }
  return tr;
}

// TipTap's paste rules: what marks look like in Markdown, at the start of what was pasted into a
// block or after a space. Group 1 goes, group 2 stays, marked. In TipTap's order, which matters for one in another.
const WRITTEN: [role: MarkRole, pattern: RegExp][] = [
  ["highlight", /(?:^|\s)(==(?!\s+==)([^=]+)==(?!\s+==))/g],
  ["code", /(?<!`)(`([^`]+)`)(?!`)/g],
  ["strike", /(?:^|\s)(~~(?!\s+~~)([^~]+)~~(?!\s+~~))/g],
  ["italic", /(?:^|\s)(\*(?!\s+\*)([^*]+)\*(?!\s+\*))/g],
  ["italic", /(?:^|\s)(_(?!\s+_)([^_]+)_(?!\s+_))/g],
  ["bold", /(?:^|\s)(\*\*(?!\s+\*\*)([^*]+)\*\*(?!\s+\*\*))/g],
  ["bold", /(?:^|\s)(__(?!\s+__)([^_]+)__(?!\s+__))/g],
];

// The parts of `tr`'s document that it put in, by the block they are in: [start, text], a letter for each
// position. Each part by itself: between two of them is what was there.
function pastedLines(tr: Transaction): [start: number, text: string][] {
  const ranges: { from: number; to: number }[] = [];
  tr.mapping.maps.forEach((map, index) => {
    const after = tr.mapping.slice(index + 1);
    map.forEach((_from, _to, start, end) => {
      const [from, to] = [after.map(start, -1), after.map(end, 1)];
      if (from < to) ranges.push({ from, to });
    });
  });
  ranges.sort((a, b) => a.from - b.from);
  const lines: [number, string][] = [];
  let done = 0;
  for (const range of ranges) {
    const from = Math.max(range.from, done);
    const { to } = range;
    if (from >= to) continue;
    done = to;
    tr.doc.nodesBetween(from, to, (node, pos) => {
      if (!node.isTextblock) return !node.isInline;
      if (node.type.spec.code) return false;
      const start = Math.max(from, pos + 1);
      const end = Math.min(to, pos + 1 + node.content.size);
      if (start < end) lines.push([start, lineText(node).slice(start - pos - 1, end - pos - 1)]);
      return false;
    });
  }
  return lines;
}

// An object in the line stands for as many places as it takes, whatever text it holds (a formula's).
function lineText(line: PMNode): string {
  let text = "";
  line.forEach((node) => (text += node.isText ? node.text! : "\uFFFC".repeat(node.nodeSize)));
  return text;
}

// `headingIntoLine` or the default paste, and then, in what came from another app: addresses become links, and marks written
// as in Markdown marks. One step to undo, as on the web.
export function pasteAndMark(
  names: Names,
  state: EditorState,
  clip: { text: string | null; fragment: Slice | null; own?: boolean },
): Transaction | null {
  const tr = clip.fragment
    ? (headingIntoLine(names, state, clip.fragment) ?? pasteSlice(state, clip.fragment))
    : clip.text
      ? pasteText(state, clip.text)
      : null;
  if (!tr || clip.own) return tr;
  const { schema } = state;
  const link = names.mark(schema, "link");
  if (link)
    for (const [start, text] of pastedLines(tr))
      for (const { from, to, href } of addressesIn(text))
        if (tr.doc.resolve(start).parent.type.allowsMarkType(link))
          tr.addMark(start + from, start + to, link.create({ href }));
  for (const [role, pattern] of WRITTEN) {
    const type = names.mark(schema, role);
    if (!type) continue;
    // From the last on, so that the places before stay.
    for (const [start, text] of pastedLines(tr).reverse()) {
      if (!tr.doc.resolve(start).parent.type.allowsMarkType(type)) continue;
      for (const match of [...text.matchAll(pattern)].reverse()) {
        const [whole, written, inside] = match as unknown as [string, string, string];
        const at = start + match.index + whole.length - written.length;
        const edge = (written.length - inside.length) / 2;
        const end = at + written.length;
        tr.delete(end - edge, end).delete(at, at + edge);
        tr.addMark(at, at + inside.length, type.create());
      }
    }
  }
  return tr;
}
