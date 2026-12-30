import { mapPieces } from "./decorations";
import { sameJSON } from "./model";
import type { Unchanged } from "./model";
import type { Block, InlineAtom, MarkRun, MarkValue, Patch, TextChange } from "./types";

// What the view shows after it applied an edit itself: inserted text takes `marks` when given
// (text typed where the view just deleted text: the deleted text's, `marksAt`), else the
// formatting of the character before it; text typed at a decoration's edge stays outside it (a
// caret stays before it). Adapters follow the same rules, so plain typing needs no patch.
export function editNatively(
  block: Block,
  from: number,
  to: number,
  text: string,
  marks?: readonly MarkValue[],
): Block {
  const end = from + text.length;
  const delta = end - to;
  const runs: MarkRun[] = [];
  if (marks) {
    for (const run of block.runs) {
      if (run.from < from) push(runs, run.from, Math.min(run.to, from), run.marks);
    }
    if (marks.length) push(runs, from, end, marks);
    for (const run of block.runs) {
      if (run.to > to) push(runs, Math.max(run.from, to) + delta, run.to + delta, run.marks);
    }
  } else {
    for (const run of block.runs) {
      const start = run.from < from ? run.from : run.from >= to ? run.from + delta : end;
      const stop = run.to < from ? run.to : run.to > to ? run.to + delta : end;
      push(runs, start, stop, run.marks);
    }
  }
  const atoms: InlineAtom[] = [];
  for (const atom of block.atoms) {
    if (atom.at < from) atoms.push(atom);
    else if (atom.at >= to) atoms.push({ ...atom, at: atom.at + delta });
  }
  const { decorations, ...rest } = block;
  const edited: Block = {
    ...rest,
    text: block.text.slice(0, from) + text + block.text.slice(to),
    runs,
    atoms,
  };
  const moved = decorations && mapPieces(decorations, from, to, text.length);
  if (moved?.length) edited.decorations = moved;
  return edited;
}

// The marks of the character at `offset`.
export function marksAt(block: Block, offset: number): readonly MarkValue[] {
  for (const run of block.runs) if (run.from <= offset && offset < run.to) return run.marks;
  return [];
}

// Appends a run in order, joined to the one before when they touch with the same marks, as
// the text model writes runs.
function push(runs: MarkRun[], from: number, to: number, marks: readonly MarkValue[]) {
  if (to <= from) return;
  const last = runs[runs.length - 1];
  if (last && last.to === from && sameJSON(last.marks, marks)) {
    runs[runs.length - 1] = { from: last.from, to, marks: last.marks };
  } else runs.push({ from, to, marks });
}

// `shown` is what the view holds, `next` what it should hold. Keys keep their order, so one
// pass finds the blocks that left, arrived and changed. `unchanged` is how many blocks at each
// end are known to be the same objects, so a long document is not walked; blocks between
// those that only got other decorations are listed apart.
export function diff(
  shown: readonly Block[],
  next: readonly Block[],
  stale: ReadonlySet<string>,
  edited: ReadonlyMap<string, Block>,
  unchanged: Unchanged,
): Patch[] {
  const touched = stale.size > 0 || edited.size > 0;
  if (shown === next && !touched) return [];
  const shortest = Math.min(shown.length, next.length);
  let start = Math.min(unchanged.start, shortest);
  let shownEnd = Math.max(start, shown.length - Math.min(unchanged.end, shortest - start));
  let nextEnd = shownEnd - shown.length + next.length;
  if (touched) {
    // The view may have changed a block the document did not: then nothing is known.
    const within = new Set<string>();
    for (let index = start; index < shownEnd; index++) within.add(shown[index]!.key);
    let covered = true;
    for (const key of stale) covered &&= within.has(key);
    for (const key of edited.keys()) covered &&= within.has(key);
    if (!covered) {
      const same = (old: Block, block: Block) =>
        old === block && !stale.has(old.key) && !edited.has(old.key);
      start = 0;
      while (start < shortest && same(shown[start]!, next[start]!)) start++;
      shownEnd = shown.length;
      nextEnd = next.length;
      while (
        shownEnd > start &&
        nextEnd > start &&
        same(shown[shownEnd - 1]!, next[nextEnd - 1]!)
      ) {
        shownEnd--;
        nextEnd--;
      }
    }
  }
  const before = new Set<string>();
  for (let index = start; index < shownEnd; index++) before.add(shown[index]!.key);
  const after = new Set<string>();
  for (let index = start; index < nextEnd; index++) after.add(next[index]!.key);

  const patches: Patch[] = [];
  let previous = start > 0 ? shown[start - 1]!.key : null;
  let splice: Extract<Patch, { type: "splice" }> | null = null;
  const open = () => {
    if (!splice) {
      splice = { type: "splice", after: previous, remove: [], insert: [] };
      patches.push(splice);
    }
    return splice;
  };
  let i = start;
  let j = start;
  while (i < shownEnd || j < nextEnd) {
    const old = i < shownEnd ? shown[i]! : null;
    const block = j < nextEnd ? next[j]! : null;
    if (old && !after.has(old.key)) {
      open().remove.push(old.key);
      i++;
    } else if (block && !before.has(block.key)) {
      open().insert.push(block);
      previous = block.key;
      j++;
    } else if (old && block && old.key === block.key) {
      splice = null;
      previous = block.key;
      const patch = update(edited.get(old.key) ?? old, block, stale.has(block.key));
      if (patch) patches.push(patch);
      i++;
      j++;
    } else {
      // Keys out of order: the model never produces this.
      throw new Error("plume: blocks changed order");
    }
  }
  for (const { old, block } of unchanged.redecorated) {
    if (before.has(old.key) || after.has(old.key)) continue;
    const patch = update(old, block, false);
    if (patch) patches.push(patch);
  }
  return patches;
}

function update(old: Block, block: Block, stale: boolean): Patch | null {
  if (stale) return { type: "update", block, whole: true };
  if (old === block) return null;
  const text = textChange(old.text, block.text);
  if (text) return { type: "update", block, text };
  return sameLook(old, block) ? null : { type: "update", block };
}

function sameLook(a: Block, b: Block) {
  return (
    a.type === b.type &&
    a.kind === b.kind &&
    a.lead === b.lead &&
    a.code === b.code &&
    (a.attrs === b.attrs || sameJSON(a.attrs, b.attrs)) &&
    sameContainers(a, b) &&
    sameJSON(a.runs, b.runs) &&
    sameJSON(a.atoms, b.atoms) &&
    sameJSON(a.view, b.view) &&
    (a.decorations === b.decorations || sameJSON(a.decorations, b.decorations))
  );
}

function sameContainers(a: Block, b: Block) {
  if (a.containers === b.containers) return true;
  if (a.containers.length !== b.containers.length) return false;
  for (let index = 0; index < a.containers.length; index++) {
    if (a.containers[index] !== b.containers[index]) return false;
  }
  return true;
}

function textChange(old: string, text: string): TextChange | null {
  if (old === text) return null;
  const shortest = Math.min(old.length, text.length);
  let start = 0;
  while (start < shortest && old.charCodeAt(start) === text.charCodeAt(start)) start++;
  let oldEnd = old.length;
  let end = text.length;
  while (oldEnd > start && end > start && old.charCodeAt(oldEnd - 1) === text.charCodeAt(end - 1)) {
    oldEnd--;
    end--;
  }
  // Never cut a surrogate pair in two.
  if (start > 0 && isHigh(old.charCodeAt(start - 1))) start--;
  if (oldEnd < old.length && isLow(old.charCodeAt(oldEnd))) {
    oldEnd++;
    end++;
  }
  return { from: start, to: oldEnd, insert: text.slice(start, end) };
}

const isHigh = (code: number) => code >= 0xd800 && code <= 0xdbff;
const isLow = (code: number) => code >= 0xdc00 && code <= 0xdfff;
