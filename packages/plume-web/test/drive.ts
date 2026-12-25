import { CellSelection, formatState, Session, TextModel } from "@lydie/plume";
import type { FormatState, Intent, Point, Preset } from "@lydie/plume";
import { expectInStep, ReferenceView } from "@lydie/plume/testing";
import type { Node as PMNode, Schema } from "prosemirror-model";
import { NodeSelection, Selection, TextSelection } from "prosemirror-state";
import type { EditorState } from "prosemirror-state";
import { Step as PMStep } from "prosemirror-transform";
import type { EditorView } from "prosemirror-view";

import { createEditor } from "../src/editor";
import { waitingForComposition } from "../src/plugins";
import { waitFor } from "./wait";

// A place in the document as a person sees it: the block's index in reading order (-1 the
// last) and an offset in its text (-1 its end).
export type At = [block: number, offset: number];

export type Step =
  | { type: string }
  | { compose: string }
  | { key: string }
  | { command: string; args?: unknown }
  | { select: At; to?: At }
  | { paste: string }
  // ProseMirror steps (JSON) from elsewhere, as a collaborator's change.
  | { remote: unknown[] }
  // A tap on the block at `at`, or on its container `container` deep: a fold row's "unfold", a
  // fold or checkbox button's "toggle".
  | { event: string; at: number; container?: number };

export type Outcome = { doc: unknown; selection: unknown; format: FormatState };

type Driver = {
  run(step: Step): Promise<void>;
  outcome(): Outcome;
  destroy(): void;
};

const codePoints = (text: string) => [...text];

type Loose = Intent extends infer T ? (T extends unknown ? Omit<T, "rev" | "seq"> : never) : never;

function resolveAt(blocks: readonly { key: string; text: string }[], [index, offset]: At): Point {
  const block = blocks.at(index)!;
  return { block: block.key, offset: offset < 0 ? block.text.length + 1 + offset : offset };
}

// The Session as an adapter drives it: through Plume's reference view, which changes text
// inside a block itself and applies the patches, and is checked against the engine each step.
export function sessionDriver(schema: Schema, doc: PMNode, preset: Preset): Driver {
  const session = new Session({ ...preset, schema, doc, mac: true });
  const view = new ReferenceView(session);
  let format = session.snapshot().format;
  const send = (intent: Loose) => {
    const update = view.send(intent);
    if (update.reset) throw new Error("session lost track of the driver");
    format = update.format;
  };
  const edit = (text: string, composing = false) => {
    const { anchor, head } = view.selection!;
    const inside = anchor.block === head.block && view.block(head.block).kind === "text";
    if (inside) {
      const [from, to] = anchor.offset <= head.offset ? [anchor, head] : [head, anchor];
      format = view.type(text, from, to, composing).format;
    } else send({ type: "edit", from: anchor, to: head, text, applied: false, composing });
  };
  return {
    async run(step) {
      if ("type" in step) for (const char of codePoints(step.type)) edit(char);
      else if ("compose" in step) {
        for (const char of codePoints(step.compose)) edit(char, true);
        send({ type: "compositionEnd" });
      } else if ("key" in step) {
        const { key } = step;
        if (key === "Enter") send({ type: "split" });
        else if (key === "Shift-Enter") send({ type: "lineBreak" });
        else if (key === "Backspace" || key === "Delete")
          send({
            type: "delete",
            direction: key === "Backspace" ? "backward" : "forward",
            unit: "character",
          });
        else send({ type: "key", key });
      } else if ("command" in step) send({ type: "command", name: step.command, args: step.args });
      else if ("select" in step) {
        const anchor = resolveAt(view.blocks, step.select);
        send({ type: "select", anchor, head: step.to ? resolveAt(view.blocks, step.to) : anchor });
      } else if ("event" in step) {
        const block = view.blocks.at(step.at)!;
        const key =
          step.container === undefined ? block.key : block.containers[step.container]!.key;
        send({ type: "event", key, name: step.event });
      } else if ("remote" in step) {
        const tr = session.state.tr;
        for (const json of step.remote) tr.step(PMStep.fromJSON(schema, json));
        session.transact(tr);
      } else send({ type: "paste", text: step.paste });
      expectInStep(session, view, preset.definitions);
    },
    outcome: () => ({
      doc: session.state.doc.toJSON(),
      selection: session.state.selection.toJSON(),
      format,
    }),
    destroy: () => view.destroy(),
  };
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

function toPos(state: EditorState, preset: Preset, at: At): number {
  const model = new TextModel(state.doc, preset.definitions);
  return model.toPos(resolveAt(model.blocks, at))!;
}

function selectionAt(state: EditorState, preset: Preset, anchor: At, head: At): Selection {
  const model = new TextModel(state.doc, preset.definitions);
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
  const model = new TextModel(view.state.doc, preset.definitions);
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

export function webDriver(schema: Schema, doc: PMNode, preset: Preset): Driver {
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

  return {
    async run(step) {
      if ("type" in step) for (const char of codePoints(step.type)) input(char);
      else if ("compose" in step) {
        view.dom.dispatchEvent(new CompositionEvent("compositionstart", { bubbles: true }));
        if (!view.composing) throw new Error("prosemirror-view did not start a composition");
        for (const char of codePoints(step.compose)) input(char);
        view.dom.dispatchEvent(new CompositionEvent("compositionend", { bubbles: true }));
        await waitFor(() => !waitingForComposition(view));
      } else if ("key" in step) {
        const event = new KeyboardEvent("keydown", {
          ...macKeyEvent(step.key),
          bubbles: true,
          cancelable: true,
        });
        view.dom.dispatchEvent(event);
        if (!event.defaultPrevented) browserDefault(view, step.key);
      } else if ("command" in step) editor.command(step.command, step.args);
      else if ("select" in step) {
        const selection = selectionAt(view.state, preset, step.select, step.to ?? step.select);
        view.dispatch(view.state.tr.setSelection(selection));
      } else if ("event" in step) {
        tap(view, preset, step);
      } else if ("remote" in step) {
        const tr = view.state.tr;
        for (const json of step.remote) tr.step(PMStep.fromJSON(schema, json));
        view.dispatch(tr);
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
