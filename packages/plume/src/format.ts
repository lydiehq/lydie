import { redoDepth, undoDepth } from "prosemirror-history";
import type { MarkType, Node as PMNode, ResolvedPos } from "prosemirror-model";
import { NodeSelection } from "prosemirror-state";
import type { EditorState } from "prosemirror-state";

import { own } from "./define";
import { sameJSON } from "./model";
import type { Preset, UndoState } from "./session";
import type { FormatState } from "./types";

export function canRun(state: EditorState, preset: Preset, name: string, args?: unknown): boolean {
  const factory = own(preset.commands, name);
  return factory ? factory(args)(state) : false;
}

// Whether the preset's tracked commands can run, kept while the selection stays in the same
// kind of place. A check walks the document's top-level nodes from the start in ProseMirror
// (`nodesBetween`), about half a millisecond per command on a long document without a JIT, so
// a caret moving within or between alike blocks must not pay it.
export class Availability {
  private context: unknown[] = [];
  private can: Record<string, boolean> | null = null;

  get(state: EditorState, preset: Tracked): Record<string, boolean> {
    const context = contextOf(state, preset);
    if (this.can && sameContext(context, this.context)) return this.can;
    const can: Record<string, boolean> = {};
    for (const name of preset.track ?? []) can[name] = canRun(state, preset, name);
    this.context = context;
    this.can = can;
    return can;
  }

  // Plain typing changes nothing a toolbar shows: the answer is kept across it.
  last(): Record<string, boolean> | null {
    return this.can;
  }
}

// What a tracked command's availability may depend on: the selection's kind (and range, when
// it is not a caret), the stored marks, undo, and around each end the types and attributes of
// the nodes it is in, their neighbours, and whether it is at an edge. Not the node objects:
// typing makes new ones. Not the caret's offset inside its block either, so a tracked command
// must not depend on it.
type Tracked = Preset & { undo?: UndoState };

function contextOf(state: EditorState, preset: Tracked): unknown[] {
  const { selection } = state;
  const [canUndo, canRedo] = undoState(state, preset);
  const context: unknown[] = [selection.constructor, state.storedMarks, canUndo, canRedo];
  // What is inside a range counts too, and only the document itself says that it is the same.
  if (!selection.empty) context.push(selection.anchor, selection.head, state.doc);
  around(selection.$from, context);
  if (!selection.empty) around(selection.$to, context);
  return context;
}

function around($pos: ResolvedPos, context: unknown[]) {
  const { parent, parentOffset } = $pos;
  context.push($pos.depth, parentOffset === 0, parentOffset === parent.content.size);
  for (let depth = 1; depth <= $pos.depth; depth++) {
    const outer = $pos.node(depth - 1);
    const index = $pos.index(depth - 1);
    const node = $pos.node(depth);
    context.push(node.type, node.attrs, index === 0, index === outer.childCount - 1);
    shape(outer.maybeChild(index - 1), context);
    shape(outer.maybeChild(index + 1), context);
  }
}

function shape(node: PMNode | null, context: unknown[]) {
  context.push(node?.type ?? null, node?.attrs ?? null, node?.lastChild?.type ?? null);
}

// Attributes are compared by value: a Yjs change builds new attribute objects.
function sameContext(a: unknown[], b: unknown[]) {
  if (a.length !== b.length) return false;
  for (let index = 0; index < a.length; index++) {
    const x = a[index];
    const y = b[index];
    if (x === y) continue;
    if (!isAttrs(x) || !isAttrs(y) || !sameJSON(x, y)) return false;
  }
  return true;
}

function isAttrs(value: unknown) {
  if (typeof value !== "object" || value === null) return false;
  // ProseMirror's have no prototype.
  const prototype: unknown = Object.getPrototypeOf(value);
  return prototype === null || prototype === Object.prototype;
}

// TipTap's isMarkActive, so the toolbar shows a mark as on only where toggling it would take it
// off: when it covers the whole selection (marks that exclude it count as covering).
function markActive(state: EditorState, type: MarkType): boolean {
  let total = 0;
  let matched = 0;
  let excluded = 0;
  // Text without the mark ends the matter, but where two marks that exclude it could make up for that.
  const excluding = Object.values(state.schema.marks).filter(
    (other) => other !== type && other.excludes(type),
  );
  const canStop = excluding.length < 2;
  // False: it is not on, whatever follows.
  const visit = (node: PMNode, pos: number, from: number, to: number): boolean => {
    if (node.inlineContent && !node.type.allowsMarkType(type)) return true;
    if (node.isText || node.marks.length) {
      const length = Math.min(to, pos + node.nodeSize) - Math.max(from, pos);
      let covered = 0;
      total += length;
      for (const mark of node.marks) {
        if (mark.type === type) matched += length;
        else if (mark.type.excludes(type)) excluded += length;
        else continue;
        covered += length;
      }
      if (canStop && covered < length) return false;
    }
    return node.content.size === 0 || within(node, pos + 1, from, to);
  };
  // `nodesBetween`, which has no end but the last node.
  const within = (parent: PMNode, start: number, from: number, to: number): boolean => {
    const { childCount } = parent;
    for (let index = 0, pos = start; index < childCount && pos < to; index++) {
      const child = parent.child(index);
      const end = pos + child.nodeSize;
      if (end > from && !visit(child, pos, from, to)) return false;
      pos = end;
    }
    return true;
  };
  for (const { $from, $to } of state.selection.ranges) {
    const from = $from.pos;
    const to = $to.pos;
    // Inside one block only that block and the nodes around it are looked at, as the walk from the top
    // level would find nothing else.
    if ($from.depth === 0 || !$from.sameParent($to) || !$from.parent.isTextblock) {
      if (!within(state.doc, 0, from, to)) return false;
      continue;
    }
    let skipped = false;
    for (let depth = 1; depth <= $from.depth && !skipped; depth++) {
      const node = $from.node(depth);
      skipped = node.inlineContent && !node.type.allowsMarkType(type);
      if (skipped || !node.marks.length) continue;
      const pos = $from.before(depth);
      const length = Math.min(to, pos + node.nodeSize) - Math.max(from, pos);
      total += length;
      for (const mark of node.marks) {
        if (mark.type === type) matched += length;
        else if (mark.type.excludes(type)) excluded += length;
      }
    }
    if (!skipped && !within($from.parent, $from.start(), from, to)) return false;
  }
  if (total === 0) return false;
  return (matched > 0 ? matched + excluded : 0) >= total;
}

function undoState(state: EditorState, preset: Tracked): [boolean, boolean] {
  const undo = preset.undo;
  return undo
    ? [undo.canUndo(state), undo.canRedo(state)]
    : [undoDepth(state) > 0, redoDepth(state) > 0];
}

// What an `Update.format` reports for this state, for toolbars. `can` is the tracked commands'
// availability when the caller keeps it (`Availability`); without it each one is checked.
// `undo` stands in for prosemirror-history's depths (`SessionConfig.undo`).
export function formatState(
  state: EditorState,
  preset: Tracked,
  can?: Record<string, boolean>,
): FormatState {
  const { selection } = state;
  const { $from, empty } = selection;
  let marks: string[];
  if (empty) {
    marks = (state.storedMarks ?? $from.marks()).map((mark) => mark.type.name);
  } else {
    marks = [];
    for (const name in state.schema.marks) {
      if (markActive(state, state.schema.marks[name]!)) marks.push(name);
    }
  }
  const node = selection instanceof NodeSelection ? selection.node : $from.parent;
  const containers: string[] = [];
  for (let depth = 1; depth < $from.depth; depth++) containers.push($from.node(depth).type.name);
  const [canUndo, canRedo] = undoState(state, preset);
  return {
    marks,
    block:
      node.isTextblock || node.isAtom || node.isLeaf
        ? { type: node.type.name, attrs: node.attrs }
        : null,
    containers,
    can: can ?? new Availability().get(state, preset),
    canUndo,
    canRedo,
  };
}
