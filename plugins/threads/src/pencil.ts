// Pencil: what an agent wrote in a page that no person has reviewed yet. Each passage is an edit
// thread (recorded by the runtime when an agent changes the body), drawn in the text in pencil
// until someone keeps it (it becomes ink: the thread is resolved) or erases it (the passage is
// deleted from the text, then the thread is resolved). Edit threads are never comments: they do
// not show in the margin or the comment count.
import { appName, parseActorRef } from "@lydie/plugin-api";
import type { Thread } from "@lydie/plugin-api";
import type { Editor, ProseMirrorNode } from "@lydie/plugin-api/editor";

import type { Range } from "./text.ts";

export const isPencil = (thread: Pick<Thread, "kind">) => thread.kind === "edit";

// The comments of a document's threads.
export const commentsOf = (threads: readonly Thread[]) => threads.filter((t) => !isPencil(t));

// The passages still in pencil.
export const pencilOf = (threads: readonly Thread[]) =>
  threads.filter((t) => isPencil(t) && t.anchor && !t.resolvedAt);

// Who wrote in pencil, for the bar: "Claude", "Claude and Codex", "3 agents".
export function writersOf(threads: readonly Thread[]): { name: string; app: string | null } {
  const apps = [
    ...new Set(
      threads.flatMap((t) => {
        if (!t.createdBy) return [];
        const actor = parseActorRef(t.createdBy);
        return actor.type === "agent" ? [actor.app] : [];
      }),
    ),
  ];
  if (apps.length === 0) return { name: "An agent", app: null };
  if (apps.length === 1) return { name: appName(apps[0]!), app: apps[0]! };
  if (apps.length === 2)
    return { name: `${appName(apps[0]!)} and ${appName(apps[1]!)}`, app: null };
  return { name: `${apps.length} agents`, app: null };
}

export const passages = (n: number) => `${n} ${n === 1 ? "passage" : "passages"}`;

// What erasing a passage removes. A passage that is a whole block (a paragraph the agent added,
// a list item) takes the block with it, and the list or quote around it when that holds nothing
// else, so no empty paragraph is left behind. A passage inside a paragraph takes one space next
// to it, so its neighbours do not end up with two.
export function eraseRange(doc: ProseMirrorNode, range: Range): Range {
  const $from = doc.resolve(range.from);
  const $to = doc.resolve(range.to);
  const block = $from.parent;
  if ($from.sameParent($to) && block.isTextblock) {
    const start = $from.start();
    const end = $from.end();
    if (range.from <= start && range.to >= end) {
      let depth = $from.depth;
      while (depth > 1 && $from.node(depth - 1).childCount === 1) depth--;
      // Never the page's only block: empty it instead.
      if (depth > 1 || doc.childCount > 1)
        return { from: $from.before(depth), to: $from.after(depth) };
      return { from: start, to: end };
    }
    const before = range.from > start ? doc.textBetween(range.from - 1, range.from) : "";
    const after = range.to < end ? doc.textBetween(range.to, range.to + 1) : "";
    if (before === " " && (after === "" || /[\s.,;:!?)]/.test(after))) {
      return { from: range.from - 1, to: range.to };
    }
    if (after === " " && before === "") return { from: range.from, to: range.to + 1 };
  }
  return range;
}

// What erasing several passages removes, last first (so each deletion leaves the positions of the
// ones before it alone), overlapping ones merged.
export function eraseRanges(doc: ProseMirrorNode, ranges: readonly Range[]): Range[] {
  const sorted = ranges.map((r) => eraseRange(doc, r)).sort((a, b) => a.from - b.from);
  const merged: Range[] = [];
  for (const range of sorted) {
    const last = merged.at(-1);
    if (last && range.from <= last.to) last.to = Math.max(last.to, range.to);
    else merged.push({ ...range });
  }
  return merged.reverse();
}

// Erases passages from the editor in one transaction, so it goes through the normal editing path
// (saved, or sent to collaborators) and one Cmd+Z brings them back.
export function erase(editor: Editor, ranges: readonly Range[]): boolean {
  if (editor.isDestroyed || !editor.isEditable || ranges.length === 0) return false;
  const tr = editor.state.tr;
  for (const range of eraseRanges(editor.state.doc, ranges)) tr.delete(range.from, range.to);
  editor.view.dispatch(tr);
  return true;
}
