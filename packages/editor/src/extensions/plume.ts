import { lydiePreset, normalizeKey } from "@lydie/plume";
import type { FormatState, InputRule, Preset } from "@lydie/plume";
import { formatState, keyNames, plumeKey, plumePlugins } from "@lydie/plume-web";
import { Extension, isMacOS } from "@tiptap/core";
import type { AnyExtension, CommandProps, Editor } from "@tiptap/core";
import type { Schema } from "@tiptap/pm/model";
import { Plugin, PluginKey } from "@tiptap/pm/state";
import type { EditorState, Transaction } from "@tiptap/pm/state";
import type { EditorView } from "@tiptap/pm/view";

import { parseFold } from "./callout";
import { changedRanges } from "./changed-ranges";
import { startUndoStep } from "./undo-step";

const CALLOUT_RULE = /^\[!([\w-]+)\]([+-])?\s$/.source;

// The preset writes a typed fold as Markdown does ("+", "-"); this schema keeps "open" and
// "closed".
function foldAsEditor(rule: InputRule): InputRule {
  if (rule.match.source !== CALLOUT_RULE) return rule;
  return {
    match: rule.match,
    handler(state, match, start, end) {
      const fold = parseFold(match[2]);
      const editorMatch = Object.assign([...match], match) as RegExpExecArray;
      if (fold) editorMatch[2] = fold;
      return rule.handler(state, editorMatch, start, end);
    },
  };
}

// Text typed in inline code stays text, as TipTap's rules had it.
function notInCode(rule: InputRule): InputRule {
  return {
    match: rule.match,
    handler(state, match, start, end) {
      const $end = state.doc.resolve(end);
      const around = $end.nodeBefore ?? $end.nodeAfter;
      if (around?.marks.some((mark) => mark.type.spec.code)) return null;
      return rule.handler(state, match, start, end);
    },
  };
}

// Lydie's editing behaviour as Plume defines it for every surface (@lydie/plume), run inside this
// editor's view by @lydie/plume-web.
export function editorPreset(schema: Schema): Preset {
  const preset = lydiePreset(schema);
  return {
    ...preset,
    inputRules: (preset.inputRules ?? []).map((rule) => notInCode(foldAsEditor(rule))),
  };
}

// Keys reach Plume only through the extensions that route them (plumeKeys), each where the
// TipTap bindings it replaces were.
let routing = false;

function plumeHandles(view: EditorView, event: KeyboardEvent): boolean {
  const plugin = plumeKey.get(view.state);
  routing = true;
  try {
    return plugin?.props.handleKeyDown?.call(plugin, view, event) ?? false;
  } finally {
    routing = false;
  }
}

// Keys only when routed. Plain-text paste stays ProseMirror's: the preset's hands every other
// plugin an empty slice, so TipTap's link on a pasted URL and its paste rules saw nothing.
function asInstalled(plugin: Plugin): Plugin {
  const own = plugin.props.handleKeyDown;
  const props = { ...plugin.spec.props };
  delete props.clipboardTextParser;
  delete props.handlePaste;
  const events = { ...props.handleDOMEvents };
  delete events.paste;
  return new Plugin({
    ...plugin.spec,
    props: {
      ...props,
      handleDOMEvents: events,
      ...(own
        ? {
            handleKeyDown(view, event) {
              return routing && own.call(this, view, event);
            },
          }
        : {}),
    },
  });
}

const FOLDS: Record<string, string> = { "+": "open", "-": "closed" };

// The preset keeps a fold it creates in Markdown's form; this schema's is "open" or "closed".
function foldForm(): Plugin {
  return new Plugin({
    key: new PluginKey("plumeFoldForm"),
    appendTransaction(transactions, _old, state) {
      let tr: Transaction | null = null;
      for (const done of transactions) {
        if (!done.docChanged) continue;
        for (const [from, to] of changedRanges(done)) {
          const size = state.doc.content.size;
          state.doc.nodesBetween(Math.max(0, from - 1), Math.min(size, to + 1), (node, pos) => {
            const fold = FOLDS[String(node.attrs.fold)];
            if (node.type.name === "callout" && fold) {
              tr ??= state.tr;
              tr.setNodeAttribute(pos, "fold", fold);
            }
            return !node.isTextblock;
          });
        }
      }
      return tr;
    },
  });
}

// TipTap made a rule its own undo step, so Mod-z right after "# " leaves "# " typed; Plume
// dispatches the rule right after the typed text, and the histories merged the two. Plume marks
// the rule's transaction with itself (`AppliedRule.tr`).
function ruleUndoStep(): Plugin {
  return new Plugin({
    key: new PluginKey("plumeRuleUndoStep"),
    filterTransaction(tr, state) {
      if ((tr.getMeta(plumeKey) as { tr?: Transaction } | undefined)?.tr === tr) {
        startUndoStep(state, tr);
      }
      return true;
    },
  });
}

// TipTap ran its rules on Enter as if a newline were typed ("```ts" then Return makes a code
// block); Plume runs rules on typed text only.
function enterRunsRules(view: EditorView): boolean {
  const { state } = view;
  const preset = plumeKey.getState(state)?.preset;
  if (!preset) return false;
  const { selection } = state;
  const { $from } = selection;
  if (!selection.empty || !$from.parent.isTextblock || $from.parent.type.spec.code) return false;
  const typed = state.apply(state.tr.insertText("\n"));
  const at = typed.selection.from;
  const before = typed.doc.textBetween(typed.selection.$from.start(), at, undefined, "\uFFFC");
  const fires = (preset.inputRules ?? []).some((rule) => {
    const match = rule.match.exec(before);
    return match !== null && rule.handler(typed, match, at - match[0].length, at) !== null;
  });
  if (!fires) return false;
  const plugin = plumeKey.get(state);
  const from = selection.from;
  return (
    plugin?.props.handleTextInput?.call(plugin, view, from, from, "\n", () =>
      view.state.tr.insertText("\n", from, from),
    ) ?? false
  );
}

export const Plume = Extension.create({
  name: "plume",
  // Below every other extension, so typing reaches the menus and block selection first. Keys come
  // in through the routers below.
  priority: 1,

  addProseMirrorPlugins() {
    const plugins = plumePlugins(editorPreset(this.editor.schema), { mac: isMacOS() });
    return [...plugins.map(asInstalled), foldForm(), ruleUndoStep()];
  },
});

// Ahead of TipTap's keymaps: Backspace right after one of the preset's rules takes it back, and
// Return runs the rules that end in a newline.
const ruleKey = new PluginKey<unknown>("plumeRuleKeys");

export const PlumeRuleKeys = Extension.create({
  name: "plumeRuleKeys",
  priority: 1000,

  addProseMirrorPlugins() {
    const mac = isMacOS();
    return [
      new Plugin({
        key: ruleKey,
        // A transaction appended to a rule's (the trailing paragraph) would make Plume forget the
        // rule, and Backspace would no longer take it back.
        state: {
          init: () => null as unknown,
          apply: (tr, ruled) =>
            tr.getMeta(plumeKey) ?? (tr.getMeta("appendedTransaction") ? ruled : null),
        },
        appendTransaction(_transactions, _old, state) {
          const ruled = ruleKey.getState(state);
          if (!ruled || plumeKey.getState(state)?.ruled) return null;
          return state.tr.setMeta(plumeKey, ruled).setMeta("addToHistory", false);
        },
        props: {
          handleKeyDown(view, event) {
            const name = keyNames(event, mac)[0];
            if (name === "Backspace" && plumeKey.getState(view.state)?.ruled) {
              return plumeHandles(view, event);
            }
            if (name === "Enter") return enterRunsRules(view);
            return false;
          },
        },
      }),
    ];
  },
});

const names = new WeakMap<Preset, Set<string>>();

function boundNames(preset: Preset, mac: boolean): Set<string> {
  let known = names.get(preset);
  if (!known) {
    known = new Set(Object.keys(preset.keymap ?? {}).map((key) => normalizeKey(key, mac)));
    names.set(preset, known);
  }
  return known;
}

// One of the preset's named commands as a TipTap command, so `editor.commands` and chains reach
// it. TipTap's chained state hands out the chain's transaction, as for ProseMirror's own commands.
export function plumeCommand(name: string, args?: unknown) {
  return ({ editor, state, dispatch }: CommandProps): boolean => {
    const factory = plumeKey.getState(editor.state)?.preset.commands?.[name];
    return factory ? factory(args)(state, dispatch, editor.view) : false;
  };
}

// The preset's bindings for `keys`, asked at `priority` as the TipTap bindings they replace were.
export function plumeKeys(
  name: string,
  priority: number,
  keys: (mac: boolean) => readonly string[],
) {
  return Extension.create({
    name,
    priority,

    addProseMirrorPlugins() {
      const mac = isMacOS();
      const bound = new Set(keys(mac).map((key) => normalizeKey(key, mac)));
      return [
        new Plugin({
          key: new PluginKey(name),
          props: {
            handleKeyDown(view, event) {
              const preset = plumeKey.getState(view.state)?.preset;
              if (!preset) return false;
              // The name Plume would act on, so Mod-Shift-B stays the preset's blockquote and is
              // not taken as Mod-b.
              const known = boundNames(preset, mac);
              const pressed = keyNames(event, mac).find((key) => known.has(key));
              return pressed !== undefined && bound.has(pressed) && plumeHandles(view, event);
            },
          },
        }),
      ];
    },
  });
}

const formats = new WeakMap<EditorState, FormatState>();

// What the preset reports for the selection (marks, block, containers, what its tracked commands
// can do), as a native toolbar gets it with every update. Read once per state.
export function editorFormat(editor: Editor): FormatState | null {
  const { state } = editor;
  const preset = plumeKey.getState(state)?.preset;
  if (!preset) return null;
  let format = formats.get(state);
  if (!format) {
    format = formatState(state, preset);
    formats.set(state, format);
  }
  return format;
}

// What moved to the preset is taken out of TipTap's extensions (`toPlume`): their typing rules,
// their bindings, and commands, which call the preset's instead.
const PLUME_RULES = new Set([
  "heading",
  "bulletList",
  "orderedList",
  "taskItem",
  "blockquote",
  "codeBlock",
  "horizontalRule",
  "bold",
  "italic",
  "strike",
  "code",
  "highlight",
]);

// TipTap bindings taken out, by extension: all of them, or the keys listed.
const PLUME_KEYS: Record<string, "all" | string[]> = {
  bold: "all",
  italic: "all",
  strike: "all",
  code: "all",
  highlight: "all",
  undoRedo: "all",
  hardBreak: "all",
  heading: "all",
  bulletList: "all",
  orderedList: "all",
  taskList: "all",
  blockquote: ["Mod-Shift-b", "Backspace"],
  codeBlock: ["Mod-Alt-c", "Enter", "Backspace"],
  listItem: ["Enter"],
  taskItem: ["Enter"],
  listKeymap: ["Backspace"],
};

const PLUME_COMMANDS: Record<string, Record<string, string>> = {
  bold: { toggleBold: "bold" },
  italic: { toggleItalic: "italic" },
  strike: { toggleStrike: "strike" },
  code: { toggleCode: "code" },
  highlight: { toggleHighlight: "highlight" },
  undoRedo: { undo: "undo", redo: "redo" },
};

// Asked where the TipTap bindings they replace were.
export const PlumeSimpleKeys = plumeKeys("plumeSimpleKeys", 100, () => [
  "Mod-b",
  "Mod-i",
  "Mod-Shift-s",
  "Mod-e",
  "Mod-Shift-h",
  "Mod-z",
  "Mod-Shift-z",
  "Mod-y",
  "Shift-Enter",
]);

// Notion's block types by digit and its other keys the preset has; Mod-Alt-9, Mod-Enter, Mod-d and
// Mod-Shift-Arrow stay NotionShortcuts'.
export const PlumeNotionKeys = plumeKeys("plumeNotionKeys", 110, (mac) => [
  ...[0, 1, 2, 3, 4, 5, 6, 7, 8].map((digit) => `Mod-Alt-${digit}`),
  // Off macOS, Notion's Ctrl+Shift digits; macOS keeps Cmd+Shift+3…5 for screenshots.
  ...(mac ? [] : [0, 1, 2, 3, 4, 5, 6].map((digit) => `Ctrl-Shift-${digit}`)),
  "Mod-Shift-7",
  "Mod-Shift-8",
  "Mod-Shift-9",
  "Mod-Shift-b",
  "Mod-Alt-c",
  "Mod-Alt-t",
  "Mod-a",
]);

// After the menus' keys and the table's (a selected table's Tab and Backspace), before every
// other block's: the preset's Enter, Backspace and Tab hold what lists, quotes, code blocks and
// toggles did with them.
export const PlumeBlockKeys = plumeKeys("plumeBlockKeys", 100, () => [
  "Enter",
  "Backspace",
  "Tab",
  "Shift-Tab",
]);

// After the list keymap's Delete, which joins the next item into this one.
export const PlumeDeleteKey = plumeKeys("plumeDeleteKey", 100, () => ["Delete"]);

export function toPlume<T extends AnyExtension>(extension: T): T {
  const name = extension.name;
  const commands = PLUME_COMMANDS[name];
  const keys = PLUME_KEYS[name];
  if (!PLUME_RULES.has(name) && !keys && !commands) return extension;
  return extension.extend({
    ...(PLUME_RULES.has(name) ? { addInputRules: () => [] } : {}),
    ...(keys
      ? {
          addKeyboardShortcuts() {
            if (keys === "all") return {};
            const bindings = { ...this.parent?.() };
            for (const key of keys) delete bindings[key];
            return bindings;
          },
        }
      : {}),
    ...(commands
      ? {
          addCommands() {
            const moved = Object.fromEntries(
              Object.entries(commands).map(([command, plume]) => [
                command,
                () => plumeCommand(plume),
              ]),
            );
            return { ...this.parent?.(), ...moved };
          },
        }
      : {}),
  }) as T;
}
