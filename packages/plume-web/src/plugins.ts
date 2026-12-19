import { normalizeKey } from "@lydie/plume";
import type { InputRule, Preset } from "@lydie/plume";
import { Slice } from "prosemirror-model";
import { Plugin, PluginKey } from "prosemirror-state";
import type { Command, EditorState } from "prosemirror-state";
import type { EditorView } from "prosemirror-view";

import { keyNames } from "./keys";
import { canRunIn, pasteText, runInputRules, undoRule } from "./mirror";
import type { Ruled } from "./mirror";

export type PlumeOptions = {
  // What "Mod" means in key names. By default, whether the browser runs on an Apple platform.
  mac?: boolean;
};

type Installed = { preset: Preset; mac: boolean; ruled: Ruled | null };

export const plumeKey = new PluginKey<Installed>("plume");

export function isMac(): boolean {
  return typeof navigator !== "undefined" && /Mac|iPhone|iPad|iPod/.test(navigator.platform);
}

// Views whose composition ended before the composed text was read into the state.
const waiting = new WeakSet<EditorView>();
// Views whose last paste was plain text, between clipboardTextParser and handlePaste.
const plainPaste = new WeakMap<EditorView, string>();

export function waitingForComposition(view: EditorView): boolean {
  return waiting.has(view);
}

function applyRules(view: EditorView, rules: readonly InputRule[]) {
  const tr = runInputRules(view.state, rules);
  if (tr) view.dispatch(tr.setMeta(plumeKey, { tr, selection: view.state.selection }));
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
  const installed: Installed = { preset, mac, ruled: null };

  return [
    new Plugin<Installed>({
      key: plumeKey,
      state: {
        init: () => installed,
        // Only the transaction right after a rule may take it back.
        apply: (tr, value) => {
          const ruled = (tr.getMeta(plumeKey) as Ruled | undefined) ?? null;
          return ruled === value.ruled ? value : { ...value, ruled };
        },
      },
      props: {
        handleKeyDown(view, event) {
          const { ruled } = plumeKey.getState(view.state)!;
          if (ruled && keyNames(event, mac)[0] === "Backspace") {
            view.dispatch(undoRule(view.state, ruled));
            return true;
          }
          for (const name of keyNames(event, mac)) {
            const command = keymap.get(name);
            if (command?.(view.state, view.dispatch, view)) return true;
          }
          return false;
        },
        handleTextInput(view, _from, _to, _text, deflt) {
          if (view.composing || !rules.length) return false;
          view.dispatch(deflt());
          applyRules(view, rules);
          return true;
        },
        clipboardTextParser(text, _context, _plain, view) {
          plainPaste.set(view, text);
          return Slice.empty;
        },
        handlePaste(view) {
          const text = plainPaste.get(view);
          if (text === undefined) return false;
          plainPaste.delete(view);
          const tr = pasteText(view.state, text);
          if (tr) view.dispatch(tr.scrollIntoView().setMeta("paste", true));
          return true;
        },
        handleDOMEvents: {
          paste(view) {
            plainPaste.delete(view);
            return false;
          },
          compositionend(view) {
            waiting.add(view);
            // prosemirror-view reads the last composed text after this event: a later
            // transaction settles it (the plugin view below), or this, if none comes.
            setTimeout(() => settle(view, rules));
            return false;
          },
        },
      },
      view: (view) => ({
        update: () => {
          if (waiting.has(view) && !view.composing) queueMicrotask(() => settle(view, rules));
        },
      }),
    }),
  ];
}

function installed(state: EditorState): Installed | undefined {
  return plumeKey.getState(state);
}

export function runCommand(view: EditorView, name: string, args?: unknown): boolean {
  const factory = installed(view.state)?.preset.commands?.[name];
  return factory ? factory(args)(view.state, view.dispatch, view) : false;
}

export function canRun(state: EditorState, name: string, args?: unknown): boolean {
  const plume = installed(state);
  return plume ? canRunIn(state, plume.preset, name, args) : false;
}
