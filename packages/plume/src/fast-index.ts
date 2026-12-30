import { ContentMatch, Fragment, Node } from "prosemirror-model";
import type { Slice } from "prosemirror-model";

// ProseMirror walks a fragment's children from the first to find the child at a position
// (`Fragment.findIndex`), to match content (`ContentMatch.matchFragment`, behind every
// `canReplace`), to cut a range of them out (`Fragment.cut`, behind every undo step) and to replace
// one (`Node.replace`, behind every split, join and paste). On a long document without a JIT each walk is about half a millisecond at the top
// level, and a keystroke resolves a position in a new document. This gives a fragment with many
// children a table of chunks: where each child starts, searched in two binary steps, and what
// each chunk of children matches. A change makes new chunks only where it is: the new
// fragment's table has the others of the old one. All of them answer exactly what the originals do.
// Removing this is not calling `installFastIndex`.

// Below this the walk costs less than a table.
const MIN_CHILDREN = 256;
const CHUNK = 64;

type Chunk = {
  // Each child's start, relative to the chunk's.
  offsets: number[];
  size: number;
  // By the state matching starts in: the state after the chunk's children, null when they do not
  // match. Unset until asked.
  matches: Map<ContentMatch, ContentMatch | null>;
};

type Table = {
  chunks: Chunk[];
  // Where each chunk starts, and the index of its first child.
  heads: number[];
  firsts: number[];
};

type Original = {
  findIndex: (this: Fragment, pos: number) => { index: number; offset: number };
  cut: (this: Fragment, from: number, to?: number) => Fragment;
  replaceChild: (this: Fragment, index: number, node: Fragment["content"][number]) => Fragment;
  matchFragment: (
    this: ContentMatch,
    fragment: Fragment,
    start?: number,
    end?: number,
  ) => ContentMatch | null;
  replace: (this: Node, from: number, to: number, slice: Slice) => Node;
};

// Children `start` to `newEnd` of `to` stand where `start` to `oldEnd` of `from` did; the others are
// the same objects.
export type Change = { start: number; oldEnd: number; newEnd: number };
type Made = Change & { from: Fragment; to: Fragment };

let original: Original | null = null;
const tables = new WeakMap<Fragment, Table>();
// Fragments searched once without a table: a second search builds one. A document a step
// passes through is often searched once, and building costs a walk over every child.
const seen = new WeakSet<Fragment>();
const found = { index: 0, offset: 0 };
// The last changes made here, until someone asks for them: a few, since each keeps two documents.
let made: Made[] = [];
const MADE = 8;

const MadeFragment = Fragment as unknown as new (
  content: readonly Node[],
  size: number,
) => Fragment;
type Indexed = { findIndex(pos: number): { index: number; offset: number } };

export function installFastIndex() {
  if (original) return;
  const proto = Fragment.prototype as unknown as Original;
  const match = ContentMatch.prototype as unknown as Original;
  const node = Node.prototype as unknown as Original;
  const own: Original = {
    findIndex: proto.findIndex,
    cut: proto.cut,
    replaceChild: proto.replaceChild,
    matchFragment: match.matchFragment,
    replace: node.replace,
  };
  original = own;
  proto.findIndex = function (pos) {
    if (this.content.length < MIN_CHILDREN || pos <= 0 || pos >= this.size) {
      return own.findIndex.call(this, pos);
    }
    let table = tables.get(this);
    if (!table) {
      if (!seen.has(this)) {
        seen.add(this);
        return own.findIndex.call(this, pos);
      }
      table = build(this);
      tables.set(this, table);
    }
    return search(table, pos);
  };
  proto.cut = function (from, end) {
    const to = end ?? this.size;
    if (this.content.length < MIN_CHILDREN || from <= 0 || to <= from || to > this.size)
      return own.cut.call(this, from, to);
    const indexed = this as unknown as Indexed;
    const { index: first, offset } = indexed.findIndex(from);
    const { index: last, offset: before } = indexed.findIndex(to);
    const past = to > before ? last + 1 : last;
    const near = new MadeFragment(this.content.slice(first, past), childStart(this, past) - offset);
    return own.cut.call(near, from - offset, to - offset);
  };
  proto.replaceChild = function (index, child) {
    const result = own.replaceChild.call(this, index, child);
    if (result === this) return result;
    const old = this.content[index]!;
    const table = tables.get(this);
    if (table && old.type === child.type)
      tables.set(result, adjust(table, index, child.nodeSize - old.nodeSize));
    else if (table) tables.set(result, splice(table, result, index, index + 1, index + 1));
    if (result.content.length >= MIN_CHILDREN) remember(this, result, index, index + 1, index + 1);
    return result;
  };
  match.matchFragment = function (fragment, start = 0, end = fragment.childCount) {
    if (end - start < 2 * CHUNK) return own.matchFragment.call(this, fragment, start, end);
    let table = tables.get(fragment);
    if (!table) tables.set(fragment, (table = build(fragment)));
    const { chunks, firsts } = table;
    let current: ContentMatch | null = this;
    let chunk = chunkOf(firsts, start);
    let at = start;
    while (current && at < end) {
      const next = chunk + 1 < firsts.length ? firsts[chunk + 1]! : fragment.childCount;
      if (at === firsts[chunk] && next <= end) {
        const { matches } = chunks[chunk]!;
        let after = matches.get(current);
        if (after === undefined) {
          after = own.matchFragment.call(current, fragment, at, next);
          matches.set(current, after);
        }
        current = after;
      } else current = own.matchFragment.call(current, fragment, at, Math.min(next, end));
      at = next;
      chunk++;
    }
    return current;
  };
  node.replace = function (from, to, slice) {
    if (this.content.childCount >= MIN_CHILDREN) {
      const result = replaceNear(this, from, to, slice, own);
      if (result) return result;
    }
    return own.replace.call(this, from, to, slice);
  };
}

export function uninstallFastIndex() {
  if (!original) return;
  const proto = Fragment.prototype as unknown as Original;
  proto.findIndex = original.findIndex;
  proto.cut = original.cut;
  proto.replaceChild = original.replaceChild;
  (ContentMatch.prototype as unknown as Original).matchFragment = original.matchFragment;
  (Node.prototype as unknown as Original).replace = original.replace;
  original = null;
}

// Where the child at `index` starts in the fragment: from the table when the fragment has one,
// else by adding up the children before it.
export function childStart(fragment: Fragment, index: number): number {
  if (index >= fragment.childCount) return fragment.size;
  let table = tables.get(fragment);
  if (!table && fragment.childCount >= MIN_CHILDREN) {
    if (seen.has(fragment)) tables.set(fragment, (table = build(fragment)));
    else seen.add(fragment);
  }
  if (table) {
    const chunk = chunkOf(table.firsts, index);
    return table.heads[chunk]! + table.chunks[chunk]!.offsets[index - table.firsts[chunk]!]!;
  }
  let pos = 0;
  const { content } = fragment;
  for (let at = 0; at < index; at++) pos += content[at]!.nodeSize;
  return pos;
}

// What differs between two fragments, when `to` came from `from` by changes made here lately; null
// when that is not known.
export function changeBetween(from: Fragment, to: Fragment): Change | null {
  const known = made;
  let at = to;
  let change: Change | null = null;
  for (let index = known.length - 1; index >= 0 && at !== from; index--) {
    const step = known[index]!;
    if (step.to !== at) continue;
    at = step.from;
    if (!change) {
      change = { start: step.start, oldEnd: step.oldEnd, newEnd: step.newEnd };
      continue;
    }
    // `step` came first: what `change` calls old is counted after it.
    const grown = step.newEnd - step.oldEnd;
    const later: number = change.newEnd - change.oldEnd;
    const middle: number = Math.max(change.oldEnd, step.newEnd);
    change = {
      start: Math.min(change.start, step.start),
      oldEnd: middle - grown,
      newEnd: middle + later,
    };
  }
  return at === from ? change : null;
}

// Lets go of the documents the last changes were made to.
export function forgetChanges() {
  if (made.length) made = [];
}

function remember(from: Fragment, to: Fragment, start: number, oldEnd: number, newEnd: number) {
  if (made.length === MADE) made.shift();
  made.push({ from, to, start, oldEnd, newEnd });
}

// `Node.replace` on the children around the range alone. Null when it has to be the original's: also
// for what is refused, so that it says why.
function replaceNear(
  doc: Node,
  from: number,
  to: number,
  slice: Slice,
  own: Original,
): Node | null {
  const { content } = doc;
  const { childCount } = content;
  if (from < 0 || to < from || to > content.size) return null;
  const indexed = content as unknown as Indexed;
  const { index: first, offset } = indexed.findIndex(from);
  // Inside one block the original walks nothing: it replaces that child.
  if (
    slice.openStart === 0 &&
    first < childCount &&
    from > offset &&
    to < offset + content.child(first).nodeSize
  )
    return null;
  const start = Math.max(0, first - 1);
  const oldEnd = Math.min(childCount, indexed.findIndex(to).index + 2);
  const head = childStart(content, start);
  const size = childStart(content, oldEnd) - head;
  const near = doc.copy(new MadeFragment(content.content.slice(start, oldEnd), size));
  let after: Fragment;
  try {
    after = own.replace.call(near, from - head, to - head, slice).content;
  } catch {
    return null;
  }
  // What comes after the range must still be allowed there, as it is when matching goes on in the
  // same state as before.
  const before = doc.type.contentMatch.matchFragment(content, 0, start);
  const state = before?.matchFragment(after);
  if (!state || state !== before!.matchFragment(near.content)) return null;
  const result = new MadeFragment(
    content.content.slice(0, start).concat(after.content, content.content.slice(oldEnd)),
    content.size + after.size - size,
  );
  const newEnd = start + after.childCount;
  const table = tables.get(content);
  if (table) tables.set(result, splice(table, result, start, oldEnd, newEnd));
  remember(content, result, start, oldEnd, newEnd);
  return doc.copy(result);
}

function chunkFrom(fragment: Fragment, first: number, end: number): Chunk {
  const { content } = fragment;
  const offsets: number[] = [];
  let size = 0;
  for (let index = first; index < end; index++) {
    offsets.push(size);
    size += content[index]!.nodeSize;
  }
  return { offsets, size, matches: new Map() };
}

function build(fragment: Fragment): Table {
  const chunks: Chunk[] = [];
  const { childCount } = fragment;
  for (let first = 0; first < childCount; first += CHUNK)
    chunks.push(chunkFrom(fragment, first, Math.min(first + CHUNK, childCount)));
  return place(chunks);
}

function place(chunks: Chunk[]): Table {
  const heads: number[] = [];
  const firsts: number[] = [];
  let pos = 0;
  let index = 0;
  for (let at = 0; at < chunks.length; at++) {
    const chunk = chunks[at]!;
    heads.push(pos);
    firsts.push(index);
    pos += chunk.size;
    index += chunk.offsets.length;
  }
  return { chunks, heads, firsts };
}

// The table with one child `delta` larger and of the type it was: its chunk still matches as before.
function adjust(table: Table, index: number, delta: number): Table {
  if (delta === 0) return table;
  const { firsts } = table;
  const at = chunkOf(firsts, index);
  const { size, matches, offsets: old } = table.chunks[at]!;
  const offsets = old.slice();
  for (let inner = index - firsts[at]! + 1; inner < offsets.length; inner++)
    offsets[inner]! += delta;
  const chunks = table.chunks.slice();
  chunks[at] = { offsets, size: size + delta, matches };
  const heads = table.heads.slice();
  for (let after = at + 1; after < heads.length; after++) heads[after]! += delta;
  return { chunks, heads, firsts };
}

// The table of `fragment`, whose children `start` to `newEnd` stand where this table's `start` to
// `oldEnd` did.
function splice(
  { chunks, firsts }: Table,
  fragment: Fragment,
  start: number,
  oldEnd: number,
  newEnd: number,
): Table {
  const from = chunkOf(firsts, start);
  const to = oldEnd > start ? chunkOf(firsts, oldEnd - 1) : from;
  const first = firsts[from]!;
  const end = firsts[to]! + chunks[to]!.offsets.length + newEnd - oldEnd;
  const fresh: Chunk[] = [];
  // Not one too small to be worth its place, and none that grows without end.
  const count = Math.max(1, Math.round((end - first) / CHUNK));
  for (let at = 0; at < count; at++) {
    const lower = first + Math.floor(((end - first) * at) / count);
    const upper = first + Math.floor(((end - first) * (at + 1)) / count);
    if (upper > lower) fresh.push(chunkFrom(fragment, lower, upper));
  }
  return place(chunks.slice(0, from).concat(fresh, chunks.slice(to + 1)));
}

// The chunk that has the child at `index`.
function chunkOf(firsts: number[], index: number): number {
  let low = 0;
  let high = firsts.length - 1;
  while (low < high) {
    const middle = (low + high + 1) >> 1;
    if (firsts[middle]! <= index) low = middle;
    else high = middle - 1;
  }
  return low;
}

// The last child starting at or before `pos` (0 < pos < size): what the original returns,
// whether `pos` is inside that child or at its start.
function search({ chunks, heads, firsts }: Table, pos: number) {
  let low = 0;
  let high = heads.length - 1;
  while (low < high) {
    const middle = (low + high + 1) >> 1;
    if (heads[middle]! <= pos) low = middle;
    else high = middle - 1;
  }
  const chunk = low;
  const inner = chunks[chunk]!.offsets;
  const rel = pos - heads[chunk]!;
  low = 0;
  high = inner.length - 1;
  while (low < high) {
    const middle = (low + high + 1) >> 1;
    if (inner[middle]! <= rel) low = middle;
    else high = middle - 1;
  }
  found.index = firsts[chunk]! + low;
  found.offset = heads[chunk]! + inner[low]!;
  return found;
}
