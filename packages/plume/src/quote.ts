import type { Node as PMNode } from "prosemirror-model";

import type { Definitions } from "./define";
import { ReadText } from "./text";

// A passage by its text and a little of the text around it, never by a position: how a comment
// stays attached to a document that is edited elsewhere.
export type Quote = { quote: string; prefix?: string; suffix?: string };

const CONTEXT = 32;

// The document as one text: its textblocks that are not empty, a line each.
export function readDocument(doc: PMNode, definitions: Definitions): ReadText {
  const read = new ReadText(definitions, false);
  doc.descendants((node, pos) => {
    if (!node.isTextblock) return true;
    if (node.content.size) {
      if (read.text) read.add("\n", pos, pos);
      read.block(node, pos);
    }
    return false;
  });
  return read;
}

type Squashed = {
  text: string;
  // Where in `text` each stretch starts that was moved as one, and where it was.
  heads: number[];
  from: number[];
};

const RUN = /\s+/g;

// Runs of whitespace as one space, and where each character was.
function squash(text: string): Squashed {
  const squashed: Squashed = { text: text.replace(RUN, " "), heads: [0], from: [0] };
  let gone = 0;
  RUN.lastIndex = 0;
  for (let run = RUN.exec(text); run; run = RUN.exec(text)) {
    const { length } = run[0];
    if (length === 1) continue;
    const after = run.index + length;
    gone += length - 1;
    squashed.heads.push(after - gone);
    squashed.from.push(after);
  }
  return squashed;
}

function placeOf({ heads, from }: Squashed, at: number): number {
  let low = 0;
  let high = heads.length - 1;
  while (low < high) {
    const middle = (low + high + 1) >> 1;
    if (heads[middle]! <= at) low = middle;
    else high = middle - 1;
  }
  return from[low]! + at - heads[low]!;
}

// A page is read once for all the passages that are looked for in it.
const squashedPages = new WeakMap<ReadText, Squashed>();

function squashedOf(page: ReadText): Squashed {
  let squashed = squashedPages.get(page);
  if (!squashed) squashedPages.set(page, (squashed = squash(page.text)));
  return squashed;
}

// Where the passage is. Of several, the one whose surroundings agree best, the first of equals.
export function findQuote(
  read: ReadText,
  { quote, prefix = "", suffix = "" }: Quote,
): { from: number; to: number } | null {
  const hay = squashedOf(read);
  const needle = squash(quote).text.trim();
  if (!needle) return null;
  const before = squash(prefix).text;
  const after = squash(suffix).text;
  let best = -1;
  let most = -1;
  for (let at = hay.text.indexOf(needle); at >= 0; at = hay.text.indexOf(needle, at + 1)) {
    const end = at + needle.length;
    let left = 0;
    while (left < before.length && left < at && hay.text[at - 1 - left] === before.at(-1 - left))
      left++;
    let right = 0;
    while (right < after.length && hay.text[end + right] === after[right]) right++;
    if (left + right > most) {
      best = at;
      most = left + right;
    }
  }
  if (best < 0) return null;
  const from = read.starts[placeOf(hay, best)]!;
  const to = read.ends[placeOf(hay, best + needle.length - 1)]!;
  return from < to ? { from, to } : null;
}

// The quote for a range of the document, or null when there is no text in it.
export function quoteOf(read: ReadText, from: number, to: number): Required<Quote> | null {
  const { text, starts, ends } = read;
  let start = 0;
  while (start < text.length && (starts[start]! < from || !text[start]!.trim())) start++;
  let end = start;
  for (let at = start; at < text.length && ends[at]! <= to; at++)
    if (text[at]!.trim()) end = at + 1;
  if (end === start) return null;
  return {
    quote: text.slice(start, end),
    prefix: text.slice(Math.max(0, start - CONTEXT), start),
    suffix: text.slice(end, end + CONTEXT),
  };
}
