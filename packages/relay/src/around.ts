import { updateYFragment } from "@tiptap/y-tiptap";
import type { Node } from "prosemirror-model";
import type * as Y from "yjs";

// Writes a page block by block: only the stretches that changed are handed to y-tiptap. Given the whole
// page it makes the blocks between two changes anew, and what someone else types in one meanwhile is
// lost with the old one. And it deletes a block this app has no name for.

// A top-level block that is not to be touched. `at`: which of the blocks this app sees is the one after
// it, or the block itself when it `isShown`, as one is that only has something unknown in it.
type Fixed = { at: number; isShown: boolean };

const words = (node: Node) => new Set(node.textContent.match(/[\p{L}\p{N}]+/gu));

function likeness(before: Set<string>[], after: Set<string>[]): number {
  const all = new Set(before.flatMap((block) => [...block]));
  let shared = 0;
  for (const block of after) for (const word of block) if (all.has(word)) shared++;
  return shared;
}

// For more pairs of blocks than this it is not worked out which are equal.
const MAX_COMPARED = 4_000_000;

// Pairs of equal blocks, in order: as many as can be.
function equals(before: Node[], after: Node[]): [number, number][] {
  const pairs: [number, number][] = [];
  let start = 0;
  while (start < before.length && start < after.length && before[start]!.eq(after[start]!)) {
    pairs.push([start, start++]);
  }
  let end = 0;
  const left = () => Math.min(before.length, after.length) - start - end;
  while (left() > 0 && before.at(-1 - end)!.eq(after.at(-1 - end)!)) end++;
  const names = new Map<string, number>();
  const named = (nodes: Node[]) =>
    nodes.slice(start, nodes.length - end).map((node) => {
      const text = JSON.stringify(node.toJSON());
      if (!names.has(text)) names.set(text, names.size);
      return names.get(text)!;
    });
  const [a, b] = [named(before), named(after)];
  if (a.length && b.length && a.length * b.length <= MAX_COMPARED) {
    const best = Array.from({ length: a.length + 1 }, () => new Uint32Array(b.length + 1));
    for (let i = a.length - 1; i >= 0; i--) {
      const [row, below] = [best[i]!, best[i + 1]!];
      for (let j = b.length - 1; j >= 0; j--) {
        row[j] = a[i] === b[j] ? below[j + 1]! + 1 : Math.max(below[j]!, row[j + 1]!);
      }
    }
    for (let i = 0, j = 0; i < a.length && j < b.length;) {
      if (a[i] === b[j]) pairs.push([start + i++, start + j++]);
      else if (best[i + 1]![j]! >= best[i]![j + 1]!) i++;
      else j++;
    }
  }
  for (let k = end; k > 0; k--) pairs.push([before.length - k, after.length - k]);
  return pairs;
}

// Where among the new blocks each fixed one goes, or null when one that is shown was changed, moved or
// deleted.
function placesOfFixed(
  before: Node[],
  after: Node[],
  pairs: [number, number][],
  fixed: Fixed[],
): number[] | null {
  const partner = new Map(pairs);
  const places: number[] = [];
  for (const { at, isShown } of fixed) {
    const here = partner.get(at);
    if (isShown) {
      if (here === undefined) return null;
      places.push(here);
      continue;
    }
    if (here !== undefined) {
      places.push(here);
      continue;
    }
    // Among blocks that all changed: where the ones before it read most like those before it did.
    const last = pairs.filter(([i]) => i < at).at(-1) ?? [-1, -1];
    const next = pairs.find(([i]) => i >= at) ?? [before.length, after.length];
    const [from, to] = [Math.max(last[1] + 1, places.at(-1) ?? 0), next[1]];
    const above = before.slice(last[0] + 1, at).map(words);
    const below = before.slice(at, next[0]).map(words);
    const changed = after.slice(from, to).map(words);
    let [place, most] = [from, -1];
    if (!above.length && below.length) place = from;
    else if (!below.length && above.length) place = to;
    else {
      for (let k = 0; k <= changed.length; k++) {
        const score =
          likeness(above, changed.slice(0, k)) + likeness(below, changed.slice(k)) + (k ? 0.5 : 0);
        if (score > most) [place, most] = [from + k, score];
      }
    }
    places.push(place);
  }
  return places;
}

// The children `from` up to `to` of a fragment, as a fragment `updateYFragment` can write.
function stretch(fragment: Y.XmlFragment, from: number, to: number) {
  let end = to;
  return {
    toArray: () => fragment.toArray().slice(from, end),
    slice: (a: number, b: number) => fragment.toArray().slice(from + a, from + b),
    get: (index: number) => fragment.get(from + index),
    delete(index: number, length = 1) {
      fragment.delete(from + index, length);
      end -= length;
    },
    insert(index: number, content: (Y.XmlElement | Y.XmlText)[]) {
      fragment.insert(from + index, content);
      end += content.length;
    },
  };
}

const childrenOf = (node: Node) => Array.from({ length: node.childCount }, (_, i) => node.child(i));

export type Shared = {
  fragment: Y.XmlFragment;
  // One for each top-level block of the fragment: which child of the document it is shown as (null: it
  // is not), and whether it must stay as it is.
  blocks: { shown: number | null; isFixed: boolean }[];
};

// Makes the shared blocks, which are `current` now, read as `target`. `convert`: some of its blocks as
// the shared document has them. False when that would change a block that has to stay as it is.
export function writeBlocks(
  { fragment, blocks }: Shared,
  current: Node,
  target: Node,
  convert: (blocks: Node[]) => Node,
): boolean {
  const [before, after] = [childrenOf(current), childrenOf(target)];
  const pairs = equals(before, after);
  const partner = new Map(pairs);
  let next = 0;
  const fixed = blocks.flatMap(({ shown, isFixed }, index) => {
    const at = shown ?? next;
    next = shown === null ? next : shown + 1;
    return isFixed ? [{ index, at, isShown: shown !== null }] : [];
  });
  const places = placesOfFixed(before, after, pairs, fixed);
  if (!places) return false;
  const placeAt = new Map(fixed.map(({ index }, i) => [index, places[i]!]));

  // From the end, so that what is written does not move what is still to be.
  let [end, until] = [blocks.length, after.length];
  for (let index = blocks.length - 1; index >= -1; index--) {
    const { shown, isFixed } = blocks[index] ?? { shown: null, isFixed: true };
    const place = placeAt.get(index) ?? (index < 0 ? 0 : partner.get(shown ?? -1));
    if (!isFixed && place === undefined) continue;
    const from = place! + (shown === null ? 0 : 1);
    if (index + 1 < end || from < until) {
      const window = stretch(fragment, index + 1, end) as unknown as Y.XmlFragment;
      const meta = { mapping: new Map(), isOMark: new Map() };
      updateYFragment(fragment.doc!, window, convert(after.slice(from, until)) as never, meta);
    }
    [end, until] = [Math.max(index, 0), place!];
  }
  return true;
}
