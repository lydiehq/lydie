// What Session does privately, copied line for line: replace with imports once @lydie/plume
// exports runInputRules, its plain-text paste, its rule undo and its format state. The
// conformance test fails when the copies drift.
import type { FormatState, InputRule, Preset } from "@lydie/plume";
import { redoDepth, undoDepth } from "prosemirror-history";
import { Fragment, Slice } from "prosemirror-model";
import { NodeSelection } from "prosemirror-state";
import type { EditorState, Selection, Transaction } from "prosemirror-state";
import { StepMap } from "prosemirror-transform";

export function runInputRules(state: EditorState, rules: readonly InputRule[]): Transaction | null {
  const { selection } = state;
  if (!selection.empty) return null;
  const $cursor = selection.$from;
  if (!$cursor.parent.isTextblock || $cursor.parent.type.spec.code) return null;
  const before = $cursor.parent.textBetween(
    Math.max(0, $cursor.parentOffset - 500),
    $cursor.parentOffset,
    undefined,
    "￼",
  );
  for (const rule of rules) {
    const match = rule.match.exec(before);
    if (!match) continue;
    const tr = rule.handler(state, match, $cursor.pos - match[0].length, $cursor.pos);
    if (tr) return tr;
  }
  return null;
}

export type Ruled = { tr: Transaction; selection: Selection };

// Backspace right after an input rule takes the rule back and leaves what was typed.
export function undoRule(state: EditorState, { tr: rule, selection }: Ruled): Transaction {
  const tr = state.tr;
  for (let index = rule.steps.length - 1; index >= 0; index--) {
    tr.step(rule.steps[index]!.invert(rule.docs[index]!));
  }
  return tr.setSelection(selection.map(tr.doc, StepMap.empty));
}

export function pasteText(state: EditorState, text: string): Transaction | null {
  const { schema } = state;
  if (!text) return null;
  const parent = state.selection.$from.parent;
  const lines = text.replace(/\r\n?/g, "\n").split("\n");
  const textblock = schema.topNodeType.contentMatch.defaultType;
  if (lines.length === 1 || parent.type.spec.code || !textblock?.isTextblock) {
    return state.tr.insertText(lines.join("\n"));
  }
  const blocks = lines.map((line) => textblock.create(null, line ? schema.text(line) : null));
  return state.tr.replaceSelection(new Slice(Fragment.from(blocks), 1, 1));
}

export function canRunIn(state: EditorState, preset: Preset, name: string, args?: unknown) {
  const factory = preset.commands?.[name];
  return factory ? factory(args)(state) : false;
}

// What Session's Update.format reports for this state, for toolbars.
export function formatState(state: EditorState, preset: Preset): FormatState {
  const { selection } = state;
  const { $from, from, to, empty } = selection;
  let marks: string[];
  if (empty) {
    marks = (state.storedMarks ?? $from.marks()).map((mark) => mark.type.name);
  } else {
    marks = [];
    for (const name in state.schema.marks) {
      if (state.doc.rangeHasMark(from, to, state.schema.marks[name]!)) marks.push(name);
    }
  }
  const node = selection instanceof NodeSelection ? selection.node : $from.parent;
  const containers: string[] = [];
  for (let depth = 1; depth < $from.depth; depth++) containers.push($from.node(depth).type.name);
  const can: Record<string, boolean> = {};
  for (const name of preset.track ?? []) can[name] = canRunIn(state, preset, name);
  return {
    marks,
    block:
      node.isTextblock || node.isAtom || node.isLeaf
        ? { type: node.type.name, attrs: node.attrs }
        : null,
    containers,
    can,
    canUndo: undoDepth(state) > 0,
    canRedo: redoDepth(state) > 0,
  };
}
