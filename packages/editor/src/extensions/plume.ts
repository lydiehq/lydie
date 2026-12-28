import { enterCells, firesOnReturn, normalizeKey } from "@lydie/plume";
import type { FormatState, Preset, Request, SelectedBlocks } from "@lydie/plume";
import { lydiePreset } from "@lydie/plume-lydie";
import { formatState, keyNames, plumeKey, plumePlugins, runCommand } from "@lydie/plume-web";
import { Extension, isMacOS } from "@tiptap/core";
import type { AnyExtension, CommandProps, Editor } from "@tiptap/core";
import type { Node as ProseMirrorNode, Schema } from "@tiptap/pm/model";
import { NodeSelection, Plugin, PluginKey } from "@tiptap/pm/state";
import type { EditorState } from "@tiptap/pm/state";
import { CellSelection, nextCell } from "@tiptap/pm/tables";
import type { EditorView } from "@tiptap/pm/view";

import { blockNode, BlockSelection } from "./block-selection";
import { slashCommandsPluginKey } from "./slash-commands";
import { wholeTable } from "./table-tools";
import type { WikiLinkAttrs } from "./wiki-link";
import {
  linkContent,
  pageSuggestionPluginKey,
  wikiLinkSuggestionPluginKey,
} from "./wiki-link-suggestion";
import type { CreateSubPage } from "./wiki-link-suggestion";

// Whole blocks selected the web's own way, a table with all its cells selected, so the preset's
// Mod-d, Mod-Shift-Arrow and Tab act on it and keep it.
const editorBlocks: SelectedBlocks = {
  range({ selection }) {
    if (!wholeTable(selection)) return null;
    const $cell = selection.$anchorCell;
    return { from: $cell.before($cell.depth - 1), to: $cell.after($cell.depth - 1) };
  },
  select(doc, from, to) {
    const table = doc.nodeAt(from);
    if (table?.type.spec.tableRole === "table" && from + table.nodeSize === to) {
      return CellSelection.create(doc, from + 2, to - 2 - lastCell(table).nodeSize);
    }
    return BlockSelection.create(doc, from, to);
  },
  // Escape selects the block as a node, whose own keys and ring the web has.
  selectOne: (doc, pos) => NodeSelection.create(doc, pos),
};

const lastCell = (table: ProseMirrorNode) => table.lastChild!.lastChild!;

// Lydie's editing behaviour as every surface has it (@lydie/plume-lydie), written in this
// schema's form ("open"/"closed" folds), run inside this editor's view by @lydie/plume-web.
export function editorPreset(schema: Schema): Preset {
  return lydiePreset(schema, { fold: "editor", mac: isMacOS(), blocks: editorBlocks });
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

function routedKeysOnly(plugin: Plugin): Plugin {
  const own = plugin.props.handleKeyDown;
  if (!own) return plugin;
  return new Plugin({
    ...plugin.spec,
    props: {
      ...plugin.spec.props,
      handleKeyDown(view, event) {
        return routing && own.call(this, view, event);
      },
    },
  });
}

export type PlumeOptions = {
  onOpenWikiLink: ((attrs: WikiLinkAttrs) => void) | null;
  onOpenLink: ((editor: Editor) => void) | null;
  createSubPage: CreateSubPage | null;
};

export const Plume = Extension.create<PlumeOptions>({
  name: "plume",
  // Below every other extension, so typing and pasting reach the menus, block selection and
  // TipTap's paste handlers first. Keys come in through the routers below.
  priority: 1,

  addOptions() {
    return { onOpenWikiLink: null, onOpenLink: null, createSubPage: null };
  },

  addProseMirrorPlugins() {
    const { editor, options } = this;
    // What the preset's commands ask of the host: Mod-Enter on a wiki link, Mod-k, a new page
    // (Mod-Alt-9, `insertSubPage`), which is answered with the link to it, or null.
    const onRequest = (request: Request) => {
      if (request.type === "openLink" && request.node === "wikiLink") {
        options.onOpenWikiLink?.(request.attrs as WikiLinkAttrs);
      } else if (request.type === "host" && request.name === "editLink") {
        options.onOpenLink?.(editor);
      } else if (request.type === "host" && request.name === "createSubPage" && request.id) {
        const { id } = request;
        const { title } = request.payload as { title: string };
        const answer = (value: unknown) => {
          if (!editor.isDestroyed) runCommand(editor.view, "respond", { id, value });
        };
        const create = options.createSubPage;
        if (!create) return answer(null);
        create(title).then(
          (created) => answer(created ? linkContent(created) : null),
          () => answer(null),
        );
      }
    };
    const plugins = plumePlugins(editorPreset(editor.schema), { mac: isMacOS(), onRequest });
    return plugins.map(routedKeysOnly);
  },
});

// Ahead of TipTap's keymaps: Backspace right after one of the preset's rules takes it back, and
// Return runs the rules that take in a newline ("```ts" then Return).
export const PlumeRuleKeys = Extension.create({
  name: "plumeRuleKeys",
  priority: 1000,

  addProseMirrorPlugins() {
    const mac = isMacOS();
    return [
      new Plugin({
        key: new PluginKey("plumeRuleKeys"),
        props: {
          handleKeyDown(view, event) {
            const plume = plumeKey.getState(view.state);
            if (!plume) return false;
            const name = keyNames(event, mac)[0];
            const takes =
              (name === "Backspace" && plume.ruled !== null) ||
              (name === "Enter" && firesOnReturn(view.state, plume.preset.inputRules ?? []));
            return takes && plumeHandles(view, event);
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
  asked: (state: EditorState) => boolean = () => true,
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
              if (!preset || !asked(view.state)) return false;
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
  "image",
]);

// Marks and links in pasted text are the preset's too (`markWritten`): run after it, TipTap's own rules
// would find more in what it left.
const PLUME_PASTES = new Set(["link", "bold", "italic", "strike", "code", "highlight"]);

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
  listKeymap: ["Backspace", "Delete"],
};

const PLUME_COMMANDS: Record<string, Record<string, string>> = {
  bold: { toggleBold: "bold" },
  italic: { toggleItalic: "italic" },
  strike: { toggleStrike: "strike" },
  code: { toggleCode: "code" },
  highlight: { toggleHighlight: "highlight" },
  undoRedo: { undo: "undo", redo: "redo" },
  paragraph: { setParagraph: "setParagraph" },
  heading: { setHeading: "setHeading", toggleHeading: "heading" },
  bulletList: { toggleBulletList: "bulletList" },
  orderedList: { toggleOrderedList: "orderedList" },
  taskList: { toggleTaskList: "taskList" },
  blockquote: { toggleBlockquote: "blockquote" },
  codeBlock: { setCodeBlock: "setCodeBlock", toggleCodeBlock: "codeBlock" },
  horizontalRule: { setHorizontalRule: "horizontalRule" },
  table: { insertTable: "insertTable" },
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

// Notion's keys the preset has; Mod-Alt-9 is asked only with a host that makes pages (PlumePageKey).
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
  "Mod-Enter",
  "Mod-d",
  "Mod-Shift-ArrowUp",
  "Mod-Shift-ArrowDown",
]);

// Tab on a selected table (all its cells) is the preset's, ahead of the table's own Tab, which
// would add a row: it goes into the first cell. Return with cells selected is Plume's too, which this
// preset, whose tables are objects, does not bind.
const SHIFT_ARROWS: Record<string, [axis: "horiz" | "vert", direction: 1 | -1]> = {
  "Shift-ArrowUp": ["vert", -1],
  "Shift-ArrowDown": ["vert", 1],
  "Shift-ArrowLeft": ["horiz", -1],
  "Shift-ArrowRight": ["horiz", 1],
};

export const PlumeTableTab = Extension.create({
  name: "plumeTableTab",
  // Before PlumeSimpleKeys, which has Shift-Return for text.
  priority: 105,

  addProseMirrorPlugins() {
    const mac = isMacOS();
    return [
      new Plugin({
        key: new PluginKey("plumeTableTab"),
        props: {
          handleKeyDown(view, event) {
            const { state } = view;
            const name = keyNames(event, mac)[0];
            if (name === "Enter" || name === "Shift-Enter") return enterCells(state, view.dispatch);
            // At the table's edge its own key declines, and prosemirror-view moves the caret out.
            const grows = SHIFT_ARROWS[name ?? ""];
            if (grows && state.selection instanceof CellSelection)
              return nextCell(state.selection.$headCell, ...grows) === null;
            return name === "Tab" && wholeTable(state.selection) && plumeHandles(view, event);
          },
        },
      }),
    ];
  },
});

const ON_BLOCKS = new Set(["ArrowUp", "ArrowDown", "Enter", "Backspace", "Delete"]);
const EXTENDS_BLOCKS = new Set(["Shift-ArrowUp", "Shift-ArrowDown"]);

// Selected blocks' keys, above the menus' and every list, table and Notion binding of the same
// keys: those act on text.
export const PlumeSelectedBlockKeys = Extension.create({
  name: "plumeSelectedBlockKeys",
  priority: 120,

  addProseMirrorPlugins() {
    const mac = isMacOS();
    return [
      new Plugin({
        key: new PluginKey("plumeSelectedBlockKeys"),
        props: {
          handleKeyDown(view, event) {
            const name = keyNames(event, mac)[0] ?? "";
            const { selection } = view.state;
            const blocks = selection instanceof BlockSelection;
            const takes =
              (blocks && ON_BLOCKS.has(name)) ||
              (blockNode(selection) && (name === "Enter" || EXTENDS_BLOCKS.has(name))) ||
              (blocks && EXTENDS_BLOCKS.has(name));
            return takes && plumeHandles(view, event);
          },
        },
      }),
    ];
  },
});

// Mod-Alt-9, with a host that makes pages: the line becomes a link to a new one.
export const PlumePageKey = plumeKeys("plumePageKey", 110, () => ["Mod-Alt-9"]);

// Escape selects the block the caret is in, below every other extension so menus and popovers
// that close on Escape get it first.
export const PlumeEscapeKey = plumeKeys("plumeEscapeKey", 10, () => ["Escape"]);

const menuOpen = (state: EditorState) =>
  [slashCommandsPluginKey, wikiLinkSuggestionPluginKey, pageSuggestionPluginKey].some(
    (key) => (key.getState(state) as { active?: boolean } | undefined)?.active,
  );

// The arrows out of a container's last block, past a closed toggle's hidden blocks and out of a
// code block, ahead of the table's own; up and down reach the preset only from a block's first or
// last line (plume-web asks the view). An open menu has them instead.
export const PlumeArrowKeys = plumeKeys(
  "plumeArrowKeys",
  115,
  () => ["ArrowUp", "ArrowDown", "ArrowLeft", "ArrowRight"],
  (state) => !menuOpen(state),
);

// Mod-k, where KeyboardShortcuts had it, only with a host link editor: otherwise it goes on to
// the host's command palette.
export const PlumeLinkKey = plumeKeys("plumeLinkKey", 100, () => ["Mod-k"]);

// After the menus' keys and the table's (a selected table's Tab, Backspace and Delete), before
// every other block's: the preset's Enter, Backspace, Delete and Tab hold what lists, quotes,
// code blocks, toggles and selected blocks did with them.
export const PlumeBlockKeys = plumeKeys("plumeBlockKeys", 100, () => [
  "Enter",
  "Backspace",
  "Delete",
  "Tab",
  "Shift-Tab",
]);

export function toPlume<T extends AnyExtension>(extension: T): T {
  const name = extension.name;
  const commands = PLUME_COMMANDS[name];
  const keys = PLUME_KEYS[name];
  if (!PLUME_RULES.has(name) && !PLUME_PASTES.has(name) && !keys && !commands) return extension;
  return extension.extend({
    ...(PLUME_RULES.has(name) ? { addInputRules: () => [] } : {}),
    ...(PLUME_PASTES.has(name) ? { addPasteRules: () => [] } : {}),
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
                (args?: unknown) => plumeCommand(plume, args),
              ]),
            );
            return { ...this.parent?.(), ...moved };
          },
        }
      : {}),
  }) as T;
}
