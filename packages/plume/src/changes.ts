import type { Fragment, Node as PMNode } from "prosemirror-model";

// Top-level nodes `from` to `to` of the earlier document (indexes, `to` exclusive) gave way to
// `nodes`, as ProseMirror JSON. Replacements are in order and do not overlap; applied from the
// last to the first, they turn the earlier document's children into the current ones.
export type Replacement = { from: number; to: number; nodes: unknown[] };
export type Changes = { replacements: Replacement[]; count: number };

// What differs between two documents' top levels, by node identity: a node an edit left alone
// is the same object in both. Ends are skipped by comparing objects, the middle is paired in
// order through a map, so a long document costs a pass of pointer compares, not of JSON.
export function topLevelChanges(before: Fragment, after: Fragment): Changes | null {
  const old = before.content;
  const now = after.content;
  let start = 0;
  while (start < old.length && start < now.length && old[start] === now[start]) start++;
  let oldEnd = old.length;
  let newEnd = now.length;
  while (oldEnd > start && newEnd > start && old[oldEnd - 1] === now[newEnd - 1]) {
    oldEnd--;
    newEnd--;
  }
  if (start === oldEnd && start === newEnd) return null;

  const at = new Map<PMNode, number[]>();
  for (let index = start; index < oldEnd; index++) {
    const node = old[index]!;
    const list = at.get(node);
    if (list) list.push(index);
    else at.set(node, [index]);
  }
  const replacements: Replacement[] = [];
  let matched = start - 1;
  let pending: unknown[] = [];
  for (let index = start; index < newEnd; index++) {
    const node = now[index]!;
    const kept = at.get(node)?.find((candidate) => candidate > matched);
    if (kept === undefined) {
      pending.push(node.toJSON());
      continue;
    }
    if (kept > matched + 1 || pending.length) {
      replacements.push({ from: matched + 1, to: kept, nodes: pending });
      pending = [];
    }
    matched = kept;
  }
  if (matched + 1 < oldEnd || pending.length) {
    replacements.push({ from: matched + 1, to: oldEnd, nodes: pending });
  }
  return { replacements, count: now.length };
}
