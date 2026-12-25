import { ContentMatch, Fragment } from "prosemirror-model";

// ProseMirror walks a fragment's children from the first to find the child at a position
// (`Fragment.findIndex`) and to match content (`ContentMatch.matchFragment`, behind every
// `canReplace`). On a long document without a JIT each walk is about half a millisecond at the
// top level, and a keystroke resolves a position in a new document. This gives a fragment
// with many children a chunked table of where each child starts, searched in two binary steps,
// and remembers what each chunk of children matches. Typing changes one top-level child
// (`replaceChild`), so the new fragment's table is the old one with one chunk adjusted, and its
// matches are the old ones when the child keeps its type. Both answer exactly what the
// originals do. Removing this is not calling `installFastIndex`.

// Below this the walk costs less than a table.
const MIN_CHILDREN = 256;
const CHUNK = 64;

type Table = {
  // Where the first child of each chunk starts.
  heads: number[];
  // Each child's start relative to its chunk's head.
  offsets: number[][];
};

type Original = {
  findIndex: (this: Fragment, pos: number) => { index: number; offset: number };
  replaceChild: (this: Fragment, index: number, node: Fragment["content"][number]) => Fragment;
  matchFragment: (
    this: ContentMatch,
    fragment: Fragment,
    start?: number,
    end?: number,
  ) => ContentMatch | null;
};

// By the state matching starts in, then by chunk: the state after the chunk's children, null
// when they do not match. Unset until asked.
type Matches = Map<ContentMatch, (ContentMatch | null)[]>;

let original: Original | null = null;
const tables = new WeakMap<Fragment, Table>();
const matches = new WeakMap<Fragment, Matches>();
// Fragments searched once without a table: a second search builds one. A document a step
// passes through is often searched once, and building costs a walk over every child.
const seen = new WeakSet<Fragment>();
const found = { index: 0, offset: 0 };

export function installFastIndex() {
  if (original) return;
  const proto = Fragment.prototype as unknown as Original;
  const match = ContentMatch.prototype as unknown as Original;
  const own: Original = {
    findIndex: proto.findIndex,
    replaceChild: proto.replaceChild,
    matchFragment: match.matchFragment,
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
  proto.replaceChild = function (index, node) {
    const result = own.replaceChild.call(this, index, node);
    if (result === this) return result;
    const old = this.content[index]!;
    const table = tables.get(this);
    if (table) tables.set(result, adjust(table, index, node.nodeSize - old.nodeSize));
    const matched = matches.get(this);
    if (matched && old.type === node.type) matches.set(result, matched);
    return result;
  };
  match.matchFragment = function (fragment, start = 0, end = fragment.childCount) {
    if (end - start < 2 * CHUNK) return own.matchFragment.call(this, fragment, start, end);
    let matched = matches.get(fragment);
    if (!matched) matches.set(fragment, (matched = new Map()));
    const whole = Math.ceil(start / CHUNK) * CHUNK;
    let current: ContentMatch | null = own.matchFragment.call(this, fragment, start, whole);
    let at = whole;
    while (current && at + CHUNK <= end) {
      let row = matched.get(current);
      if (!row) matched.set(current, (row = []));
      const chunk = at / CHUNK;
      let next = row[chunk];
      if (next === undefined) {
        next = own.matchFragment.call(current, fragment, at, at + CHUNK);
        row[chunk] = next;
      }
      current = next;
      at += CHUNK;
    }
    return current && own.matchFragment.call(current, fragment, at, end);
  };
}

export function uninstallFastIndex() {
  if (!original) return;
  const proto = Fragment.prototype as unknown as Original;
  proto.findIndex = original.findIndex;
  proto.replaceChild = original.replaceChild;
  (ContentMatch.prototype as unknown as Original).matchFragment = original.matchFragment;
  original = null;
}

// Where the child at `index` starts in the fragment: from the table when the fragment has one,
// else by adding up the children before it.
export function childStart(fragment: Fragment, index: number): number {
  if (index >= fragment.childCount) return fragment.size;
  const table = tables.get(fragment);
  if (table) {
    const chunk = (index / CHUNK) | 0;
    return table.heads[chunk]! + table.offsets[chunk]![index - chunk * CHUNK]!;
  }
  let pos = 0;
  const { content } = fragment;
  for (let at = 0; at < index; at++) pos += content[at]!.nodeSize;
  return pos;
}

function build(fragment: Fragment): Table {
  const { content } = fragment;
  const heads: number[] = [];
  const offsets: number[][] = [];
  let pos = 0;
  for (let first = 0; first < content.length; first += CHUNK) {
    heads.push(pos);
    const chunk: number[] = [];
    const end = Math.min(first + CHUNK, content.length);
    let offset = 0;
    for (let index = first; index < end; index++) {
      chunk.push(offset);
      offset += content[index]!.nodeSize;
    }
    offsets.push(chunk);
    pos += offset;
  }
  return { heads, offsets };
}

function adjust(table: Table, index: number, delta: number): Table {
  if (delta === 0) return table;
  const chunk = (index / CHUNK) | 0;
  const heads = table.heads.slice();
  for (let at = chunk + 1; at < heads.length; at++) heads[at]! += delta;
  const offsets = table.offsets.slice();
  const inner = offsets[chunk]!.slice();
  for (let at = index - chunk * CHUNK + 1; at < inner.length; at++) inner[at]! += delta;
  offsets[chunk] = inner;
  return { heads, offsets };
}

// The last child starting at or before `pos` (0 < pos < size): what the original returns,
// whether `pos` is inside that child or at its start.
function search({ heads, offsets }: Table, pos: number) {
  let low = 0;
  let high = heads.length - 1;
  while (low < high) {
    const middle = (low + high + 1) >> 1;
    if (heads[middle]! <= pos) low = middle;
    else high = middle - 1;
  }
  const chunk = low;
  const inner = offsets[chunk]!;
  const rel = pos - heads[chunk]!;
  low = 0;
  high = inner.length - 1;
  while (low < high) {
    const middle = (low + high + 1) >> 1;
    if (inner[middle]! <= rel) low = middle;
    else high = middle - 1;
  }
  found.index = chunk * CHUNK + low;
  found.offset = heads[chunk]! + inner[low]!;
  return found;
}
