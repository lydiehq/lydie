// Drives a preset in prosemirror-view, in happy-dom and in a browser's page (e2e/page.ts).
import { CellSelection, formatState, TextModel } from "@lydie/plume";
import type { FormatState, Point, Preset } from "@lydie/plume";
import type { Node as PMNode, Schema } from "prosemirror-model";
import { NodeSelection, Selection, TextSelection } from "prosemirror-state";
import type { EditorState } from "prosemirror-state";
import { Step as PMStep } from "prosemirror-transform";
import type { EditorView } from "prosemirror-view";

import { openForCaret } from "../src/caret-fold";
import { createEditor } from "../src/editor";
import { waitingForComposition } from "../src/plugins";
import { waitFor } from "./wait";

// A place in the document as a person sees it: the block's index in reading order (-1 the
// last) and an offset in its text (-1 its end).
export type At = [block: number, offset: number];

export type Step =
  | { type: string }
  | { compose: string }
  // What an input method shows, each text in place of the one before; the last is committed.
  | { composed: string[] }
  | { wait: number }
  | { key: string; times?: number }
  | { command: string; args?: unknown }
  | { select: At; to?: At }
  | { paste: string }
  // ProseMirror steps (JSON) from elsewhere, as a collaborator's change.
  | { remote: unknown[]; undoable?: false }
  // A tap on the block at `at`, or on its container `container` deep: a fold row's "unfold", a
  // fold or checkbox button's "toggle".
  | { event: string; at: number; container?: number };

export type Outcome = { doc: unknown; selection: unknown; format: FormatState };

export type Driver = {
  run(step: Step): Promise<void>;
  outcome(): Outcome;
  destroy(): void;
};

export const codePoints = (text: string) => [...text];

export function resolveAt(
  blocks: readonly { key: string; text: string }[],
  [index, offset]: At,
): Point {
  const block = blocks.at(index)!;
  return { block: block.key, offset: offset < 0 ? block.text.length + 1 + offset : offset };
}

// What a US keyboard on a Mac reports for a key name.
const SHIFTED: Record<string, string> = {
  "1": "!",
  "2": "@",
  "3": "#",
  "4": "$",
  "5": "%",
  "6": "^",
  "7": "&",
  "8": "*",
  "9": "(",
  "0": ")",
};
const OPTION: Record<string, string> = {
  "0": "º",
  "1": "¡",
  "2": "™",
  "3": "£",
  "4": "¢",
  "5": "∞",
  "6": "§",
  b: "∫",
  c: "ç",
  i: "ˆ",
  z: "Ω",
};

export function macKeyEvent(name: string): KeyboardEventInit {
  const parts = name.split(/-(?!$)/);
  const base = parts.pop()!;
  const has = (modifier: string) => parts.includes(modifier);
  const meta = has("Mod") || has("Meta");
  const shift = has("Shift");
  const alt = has("Alt");
  let key = base;
  let code = base;
  if (/^[a-z]$/.test(base)) {
    code = `Key${base.toUpperCase()}`;
    key = alt ? (OPTION[base] ?? "Dead") : shift ? base.toUpperCase() : base;
  } else if (/^\d$/.test(base)) {
    code = `Digit${base}`;
    key = alt ? (OPTION[base] ?? base) : shift ? SHIFTED[base]! : base;
  }
  return { key, code, metaKey: meta, shiftKey: shift, altKey: alt, ctrlKey: has("Ctrl") };
}

// What the browser does with a key prosemirror-view left alone, as prosemirror-view then reads
// it from the DOM (readDOMChange): Backspace and Delete remove one character and keep the
// deleted text's marks for the next one typed.
function browserDefault(view: EditorView, key: string) {
  const { state } = view;
  if (key !== "Backspace" && key !== "Delete") return;
  if (!state.selection.empty) {
    view.dispatch(state.tr.deleteSelection());
    return;
  }
  const $cursor = state.selection.$from;
  if (!$cursor.parent.isTextblock) return;
  const backward = key === "Backspace";
  const text = backward
    ? $cursor.parent.textBetween(0, $cursor.parentOffset, undefined, "￼")
    : $cursor.parent.textBetween($cursor.parentOffset, $cursor.parent.content.size, undefined, "￼");
  const char = backward ? codePoints(text).at(-1) : codePoints(text)[0];
  if (!char) return;
  const from = backward ? $cursor.pos - char.length : $cursor.pos;
  const to = from + char.length;
  const tr = state.tr.delete(from, to);
  const marks = state.doc.resolve(from).marksAcross(state.doc.resolve(to));
  if (marks) tr.ensureMarks(marks);
  view.dispatch(tr);
}

// The blocks as the view shows them: with the containers open that the caret keeps open.
function modelOf(state: EditorState, preset: Preset): TextModel {
  const model = new TextModel(state.doc, preset.definitions);
  if (openForCaret(state).length) model.reveal(state.selection.head, "caret");
  return model;
}

function toPos(state: EditorState, preset: Preset, at: At): number {
  const model = modelOf(state, preset);
  return model.toPos(resolveAt(model.blocks, at))!;
}

function selectionAt(state: EditorState, preset: Preset, anchor: At, head: At): Selection {
  const model = modelOf(state, preset);
  const a = resolveAt(model.blocks, anchor);
  const h = resolveAt(model.blocks, head);
  if (a.block === h.block && model.kindOf(a.block) === "atom") {
    return NodeSelection.create(state.doc, model.locate(a.block)!.pos);
  }
  // A drag from one cell into another selects cells (prosemirror-tables' mouse handling).
  const cells = CellSelection.across(state.doc, model.toPos(a)!, model.toPos(h)!);
  if (cells) return cells;
  const $a = state.doc.resolve(toPos(state, preset, anchor));
  const $h = state.doc.resolve(toPos(state, preset, head));
  if ($a.parent.inlineContent && $h.parent.inlineContent) return new TextSelection($a, $h);
  return TextSelection.between($a, $h);
}

// The button plainViews draws for the event: a fold row's, a foldable container's, a task's box.
function tap(view: EditorView, preset: Preset, step: Extract<Step, { event: string }>) {
  const model = modelOf(view.state, preset);
  const block = model.blocks.at(step.at)!;
  const key = step.container === undefined ? block.key : block.containers[step.container]!.key;
  const pos = model.locate(key)!.pos;
  const dom = view.nodeDOM(pos) as HTMLElement;
  const selector =
    step.event === "unfold"
      ? ":scope > .plume-fold .plume-unfold"
      : ":scope > .plume-fold-toggle, :scope > input[type=checkbox]";
  const target = dom.querySelector<HTMLElement>(selector);
  if (!target) throw new Error(`no button for "${step.event}" on ${dom.outerHTML.slice(0, 120)}`);
  target.click();
}

export function webDriver(
  schema: Schema,
  doc: PMNode,
  preset: Preset,
): Driver & { view: EditorView } {
  const element = document.createElement("div");
  document.body.append(element);
  const editor = createEditor(element, { schema, doc, preset, mac: true });
  const { view } = editor;

  // A character as prosemirror-view hands it over: from a DOM change inside one textblock
  // (readDOMChange), or from keypress when the selection spans blocks or is a node.
  const input = (char: string) => {
    const { selection } = view.state;
    const { from, to } = selection;
    const local = selection instanceof TextSelection && selection.$from.sameParent(selection.$to);
    const deflt = () =>
      local ? view.state.tr.insertText(char, from, to) : view.state.tr.insertText(char);
    if (!view.someProp("handleTextInput", (f) => f(view, from, to, char, deflt))) {
      view.dispatch(deflt());
    }
  };

  const press = (key: string) => {
    const event = new KeyboardEvent("keydown", {
      ...macKeyEvent(key),
      bubbles: true,
      cancelable: true,
    });
    view.dom.dispatchEvent(event);
    if (!event.defaultPrevented) browserDefault(view, key);
  };

  return {
    view,
    async run(step) {
      if ("type" in step) for (const char of codePoints(step.type)) input(char);
      else if ("compose" in step) {
        view.dom.dispatchEvent(new CompositionEvent("compositionstart", { bubbles: true }));
        if (!view.composing) throw new Error("prosemirror-view did not start a composition");
        for (const char of codePoints(step.compose)) input(char);
        view.dom.dispatchEvent(new CompositionEvent("compositionend", { bubbles: true }));
        await waitFor(() => !waitingForComposition(view));
      } else if ("key" in step) {
        for (let time = 0; time < (step.times ?? 1); time++) press(step.key);
      } else if ("wait" in step) {
        // The harness's clock goes on between steps.
      } else if ("composed" in step) {
        view.dom.dispatchEvent(new CompositionEvent("compositionstart", { bubbles: true }));
        const { from, to } = view.state.selection;
        let end = to;
        for (const text of step.composed) {
          // As readDOMChange has it: the changed text, with the marks of what it replaces.
          const { state } = view;
          const tr = text ? state.tr.insertText(text, from, end) : state.tr.delete(from, end);
          if (!text)
            tr.ensureMarks(state.doc.resolve(from).marksAcross(state.doc.resolve(end)) ?? []);
          view.dispatch(tr.setMeta("composition", 1));
          end = from + text.length;
        }
        view.dom.dispatchEvent(new CompositionEvent("compositionend", { bubbles: true }));
        await waitFor(() => !waitingForComposition(view));
      } else if ("command" in step) editor.command(step.command, step.args);
      else if ("select" in step) {
        const selection = selectionAt(view.state, preset, step.select, step.to ?? step.select);
        if (!selection.eq(view.state.selection))
          view.dispatch(view.state.tr.setSelection(selection));
      } else if ("event" in step) {
        tap(view, preset, step);
      } else if ("remote" in step) {
        const tr = view.state.tr;
        for (const json of step.remote) tr.step(PMStep.fromJSON(schema, json));
        view.dispatch(step.undoable === false ? tr.setMeta("addToHistory", false) : tr);
      } else view.pasteText(step.paste);
    },
    outcome: () => ({
      doc: view.state.doc.toJSON(),
      selection: view.state.selection.toJSON(),
      format: formatState(view.state, preset),
    }),
    destroy() {
      editor.destroy();
      element.remove();
    },
  };
}
