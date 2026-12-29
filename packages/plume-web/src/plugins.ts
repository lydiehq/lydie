import {
  CellSelection,
  firesOnReturn,
  isPartOfTyping,
  linkBeforeBreak,
  normalizeKey,
  own,
  pasteText,
  REQUEST,
  runInputRules,
  selectsBlocks,
  undoInputRule,
} from "@lydie/plume";
import type { AppliedRule, InputRule, Preset, Request } from "@lydie/plume";
import { closeHistory } from "prosemirror-history";
import { Fragment, Slice } from "prosemirror-model";
import type { DOMParser, ResolvedPos } from "prosemirror-model";
import { Plugin, PluginKey, TextSelection } from "prosemirror-state";
import type { Command, EditorState, Transaction } from "prosemirror-state";
import type { EditorView } from "prosemirror-view";

import { caretFold } from "./caret-fold";
import { clipboardParser } from "./clipboard-parser";
import { keyNames } from "./keys";

export type PlumeOptions = {
  // What "Mod" means in key names. By default, whether the browser runs on an Apple platform.
  mac?: boolean;
  // What the preset's commands ask of the host (`Update.requests` in a Session), once the view
  // shows the state they were made in.
  onRequest?: (request: Request, view: EditorView) => void;
  // False leaves pasting to ProseMirror and the host: the preset's `paste` and its plain-text
  // paste are not installed.
  paste?: boolean;
};

// `asked`: the requests of the transactions that made this state.
type Installed = { preset: Preset; mac: boolean; ruled: AppliedRule | null; asked: Request[] };

const NO_REQUESTS: Request[] = [];

export const plumeKey = new PluginKey<Installed>("plume");

export function isMac(): boolean {
  return typeof navigator !== "undefined" && /Mac|iPhone|iPad|iPod/.test(navigator.platform);
}

const VERTICAL: Record<string, "up" | "down"> = { ArrowUp: "up", ArrowDown: "down" };

// Views whose composition ended before the composed text was read into the state.
const waiting = new WeakSet<EditorView>();
// The plain text of the paste under way (from transformPastedText to handlePaste): handlePaste
// pastes it the Session's way, while plugins asked before it see a real slice.
const plainPaste = new WeakMap<EditorView, string>();
// Those whose HTML a ProseMirror editor wrote.
const ownPaste = new WeakSet<EditorView>();

// What prosemirror-view makes of plain text by default (a paragraph per line, in the marks
// around), without the DOM; the text itself in code.
function plainSlice(text: string, $context: ResolvedPos): Slice {
  const { schema } = $context.doc.type;
  const normal = text.replace(/\r\n?/g, "\n");
  if (!normal) return Slice.empty;
  if ($context.parent.type.spec.code) return new Slice(Fragment.from(schema.text(normal)), 0, 0);
  const textblock = schema.topNodeType.contentMatch.defaultType;
  if (!textblock?.isTextblock) return Slice.empty;
  const marks = $context.marks();
  const lines = normal.split(/\n+/);
  const blocks = lines.map((line) =>
    textblock.create(null, line ? schema.text(line, marks) : null),
  );
  return new Slice(Fragment.from(blocks), 1, 1);
}

// What a key an input method took reports as its `keyCode`.
const INPUT_METHOD = 229;
// The input events that type.
const TYPES = new Set(["insertText", "insertReplacementText", "insertFromComposition"]);

// An input method writes into the page itself, in the cell the caret would be in and beside what is
// there: selected cells are emptied first, as typing over them does. In Chromium that has to be before
// the composition starts, or its first letter stays.
function emptyCells(view: EditorView) {
  const { selection, tr } = view.state;
  if (selection.ranges.length > 1 || selection instanceof CellSelection)
    view.dispatch(tr.deleteSelection());
}

// How long after a composition prosemirror-view reads the page once more.
const READ_AFTER = 50;

// An input method writes over selected blocks without asking (`handleTextInput`). What prosemirror-view
// reads of it is refused, and it draws the page again as it was.
function compositionOverBlocks() {
  let state: "none" | "starting" | "on" = "none";
  let timer: ReturnType<typeof setTimeout> | undefined;
  let pressed = false;
  return {
    // The selection a key makes is the person's, also right after a composition. Not what
    // prosemirror-view 1.43 and later read from the page between `keydown` and `handleKeyDown`.
    key() {
      pressed = true;
      queueMicrotask(() => (pressed = false));
    },
    start(view: EditorView) {
      clearTimeout(timer);
      state = selectsBlocks(view.state.selection) ? "starting" : "none";
      // prosemirror-view's own handler comes in between, and takes the selection for text or deletes it.
      if (state !== "starting") return;
      queueMicrotask(() => (state = "on"));
      // Drawing the page again takes the composition's text away, and the browser then tells of no end.
      setTimeout(() => {
        if (!view.isDestroyed && view.composing && selectsBlocks(view.state.selection))
          view.dom.dispatchEvent(new CompositionEvent("compositionend", { bubbles: true }));
      });
    },
    end() {
      timer = setTimeout(() => (state = "none"), READ_AFTER);
    },
    refuses(tr: Transaction, { selection }: EditorState): boolean {
      if (state === "none" || !selectsBlocks(selection)) return false;
      const read =
        tr.getMeta("composition") !== undefined || (!pressed && !tr.docChanged && tr.selectionSet);
      return state === "starting" || read;
    },
  };
}

export function waitingForComposition(view: EditorView): boolean {
  return waiting.has(view);
}

// The rule is its own undo step, as TipTap made it: Mod-z right after it leaves the text typed.
function applyRules(view: EditorView, rules: readonly InputRule[]) {
  const tr = runInputRules(view.state, rules);
  if (!tr) return;
  if (isPartOfTyping(tr)) view.dispatch(tr);
  else view.dispatch(closeHistory(tr).setMeta(plumeKey, { tr, selection: view.state.selection }));
}

function settle(view: EditorView, rules: readonly InputRule[]) {
  if (!waiting.has(view) || view.composing || view.isDestroyed) return;
  waiting.delete(view);
  applyRules(view, rules);
}

// A Plume preset inside prosemirror-view: its keymap, its input rules (run once the text is
// in the document, as the Session runs them), its plain-text paste, and its named commands
// through `runCommand` and `canRun`.
export function plumePlugins(preset: Preset, options: PlumeOptions = {}): Plugin[] {
  const mac = options.mac ?? isMac();
  const keymap = new Map<string, Command>();
  for (const [name, command] of Object.entries(preset.keymap ?? {})) {
    keymap.set(normalizeKey(name, mac), command);
  }
  const rules = preset.inputRules ?? [];
  const pasting = options.paste !== false;
  const overBlocks = compositionOverBlocks();
  const installed: Installed = { preset, mac, ruled: null, asked: NO_REQUESTS };

  return [
    new Plugin<Installed>({
      key: plumeKey,
      filterTransaction: (tr, state) => !overBlocks.refuses(tr, state),
      state: {
        init: () => installed,
        apply: (tr, value) => {
          const root = tr.getMeta("appendedTransaction") as Transaction | undefined;
          const appended = root !== undefined;
          const ruled = ruleAfter(tr, root, value.ruled);
          const made = (tr.getMeta(REQUEST) as Request[] | undefined) ?? NO_REQUESTS;
          const asked = appended ? value.asked.concat(made) : made;
          if (
            ruled === value.ruled &&
            (asked === value.asked || (!asked.length && !value.asked.length))
          )
            return value;
          return { ...value, ruled, asked: asked.length ? asked : NO_REQUESTS };
        },
      },
      props: {
        handleKeyDown(view, event) {
          if (event.keyCode !== INPUT_METHOD && !view.composing) overBlocks.key();
          const { ruled } = plumeKey.getState(view.state)!;
          if (ruled && keyNames(event, mac)[0] === "Backspace") {
            view.dispatch(undoInputRule(view.state, ruled));
            return true;
          }
          if (keyNames(event, mac)[0] === "Enter" && firesOnReturn(view.state, rules)) {
            view.dispatch(view.state.tr.insertText("\n"));
            applyRules(view, rules);
            return true;
          }
          // Up and down from a caret are the preset's only on the block's first or last line, as
          // a native adapter sends them: elsewhere the browser moves the caret.
          const vertical = VERTICAL[keyNames(event, mac)[0] ?? ""];
          if (vertical && view.state.selection instanceof TextSelection) {
            if (!view.endOfTextblock(vertical)) return false;
          }
          for (const name of keyNames(event, mac)) {
            const { state } = view;
            let made: Transaction | null = null;
            const dispatch = (tr: Transaction) => {
              made = tr;
              view.dispatch(tr);
            };
            if (!keymap.get(name)?.(state, dispatch, view)) continue;
            const breaks = name === "Enter" || name === "Shift-Enter";
            const tr = breaks && made ? linkBeforeBreak(state, made, view.state, rules) : null;
            if (tr) view.dispatch(tr);
            return true;
          }
          return false;
        },
        handleTextInput(view, _from, _to, _text, deflt) {
          if (selectsBlocks(view.state.selection)) return true;
          if (view.composing || !rules.length) return false;
          view.dispatch(deflt());
          applyRules(view, rules);
          return true;
        },
        transformPastedText: pasting
          ? (text, _plain, view) => {
              plainPaste.set(view, text);
              return text;
            }
          : undefined,
        transformPastedHTML: pasting
          ? (html, view) => {
              plainPaste.delete(view);
              if (html.includes("data-pm-slice")) ownPaste.add(view);
              else ownPaste.delete(view);
              return html;
            }
          : undefined,
        clipboardParser: pasting ? (clipboardParser as DOMParser) : undefined,
        clipboardTextParser: pasting ? (text, $context) => plainSlice(text, $context) : undefined,
        handlePaste: pasting
          ? (view, event, slice) => {
              const text = plainPaste.get(view);
              plainPaste.delete(view);
              const { state } = view;
              const clip =
                text === undefined
                  ? {
                      text: event.clipboardData?.getData("text/plain") || null,
                      fragment: slice,
                      own: ownPaste.has(view),
                    }
                  : { text, fragment: null };
              const tr =
                preset.paste?.(state, clip) ?? (text === undefined ? null : pasteText(state, text));
              if (tr) {
                view.dispatch(
                  tr.scrollIntoView().setMeta("paste", true).setMeta("uiEvent", "paste"),
                );
              }
              return text !== undefined || tr !== null;
            }
          : undefined,
        handleDOMEvents: {
          keydown(view, event) {
            if (event.keyCode === INPUT_METHOD) emptyCells(view);
            return false;
          },
          // What an input method commits, a dictation or a correction, over selected blocks: a
          // composition alone cannot be stopped here.
          beforeinput(view, event) {
            if (!TYPES.has(event.inputType) || !selectsBlocks(view.state.selection)) return false;
            event.preventDefault();
            return true;
          },
          // Without such a key before it (WebKit's comes after).
          compositionstart(view) {
            overBlocks.start(view);
            emptyCells(view);
            return false;
          },
          // The input method goes on, and prosemirror-view starts anew.
          compositionupdate(view) {
            if (!view.composing) overBlocks.start(view);
            return false;
          },
          compositionend(view) {
            overBlocks.end();
            waiting.add(view);
            // prosemirror-view reads the last composed text after this event: a later
            // transaction settles it (the plugin view below), or this, if none comes.
            setTimeout(() => settle(view, rules));
            return false;
          },
        },
      },
      view: (view) => ({
        update: (_view, previous) => {
          if (waiting.has(view) && !view.composing) queueMicrotask(() => settle(view, rules));
          const { asked } = plumeKey.getState(view.state)!;
          if (asked.length && asked !== plumeKey.getState(previous)?.asked) {
            for (const request of asked) options.onRequest?.(request, view);
          }
        },
      }),
    }),
    caretFold(preset.definitions),
    ...(preset.plugins ?? []),
  ];
}

// Only the transactions right after a rule may take it back. What plugins append to the rule's
// own transaction (the trailing paragraph) is taken back with it.
function ruleAfter(
  tr: Transaction,
  root: Transaction | undefined,
  ruled: AppliedRule | null,
): AppliedRule | null {
  const marked = tr.getMeta(plumeKey) as AppliedRule | undefined;
  if (marked) return ruled && marked.tr === ruled.tr ? ruled : marked;
  if (!root) return null;
  if (ruled && root === ruled.tr) return { ...ruled, appended: [...(ruled.appended ?? []), tr] };
  return ruled;
}

function installed(state: EditorState): Installed | undefined {
  return plumeKey.getState(state);
}

export function runCommand(view: EditorView, name: string, args?: unknown): boolean {
  const factory = own(installed(view.state)?.preset.commands, name);
  return factory ? factory(args)(view.state, view.dispatch, view) : false;
}

export function canRun(state: EditorState, name: string, args?: unknown): boolean {
  const factory = own(installed(state)?.preset.commands, name);
  return factory ? factory(args)(state) : false;
}
