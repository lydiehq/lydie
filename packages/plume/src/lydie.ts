import { chainCommands, lift, setBlockType, wrapIn } from "prosemirror-commands";
import type { Node as PMNode, Schema } from "prosemirror-model";
import { liftListItem } from "prosemirror-schema-list";
import { TextSelection } from "prosemirror-state";
import type { Command } from "prosemirror-state";

import { blockSelection, deleteBlocks, enterBlocks, moveBlockSelection } from "./block-selection";
import {
  activateBlock,
  arrowPastFolds,
  blockquoteBackspace,
  clearFirstBlock,
  codeBlockArrowDown,
  codeBlockArrowUp,
  codeBlockBackspace,
  codeBlockExit,
  duplicateBlock,
  editLink,
  indent,
  lineBelowObject,
  listBackspace,
  listDelete,
  moveBlock,
  outdent,
  selectBlockText,
  tabOnBlocks,
  toggleAllCallouts,
  toggleFoldableCallout,
  turnIntoCommand,
  turnIntoText,
} from "./lydie/keys";
import type { SelectedBlocks } from "./lydie/keys";
import { lydiePaste } from "./lydie/paste";
import { caretOutOfFolds, trailingParagraph } from "./lydie/plugins";
import { lydieInputRules, parseWikiLink } from "./lydie/rules";
import {
  backspaceAfterCallout,
  command,
  deleteAtCalloutEdge,
  foldValue,
  indentIntoToggle,
  isClosed,
  isFoldable,
  isToggle,
  newFold,
  outdentFromToggle,
  toggleBackspace,
  toggleEnter,
} from "./lydie/toggles";
import type { FoldForm } from "./lydie/toggles";
import { TURN_INTO_TYPES } from "./lydie/turn-into";
import type { TurnIntoType } from "./lydie/turn-into";
import { standardPreset } from "./preset";
import type { PresetOptions } from "./preset";
import type { CommandFactory, Preset } from "./session";

const FILLS = { note: "info", tip: "success", warning: "warning", danger: "danger" } as const;

// More would leave each column too narrow for text.
const MAX_COLUMNS = 5;

const never: Command = () => false;

const first = (...commands: (Command | false | null | undefined)[]) =>
  chainCommands(...commands.filter((entry): entry is Command => !!entry));

const handled =
  (run: Command): Command =>
  (state, dispatch) => {
    run(state, dispatch);
    return true;
  };

const argsOf = (args: unknown) => (args ?? {}) as Record<string, unknown>;

const eitherBlocks = (first: SelectedBlocks, second: SelectedBlocks): SelectedBlocks => ({
  range: (state) => first.range(state) ?? second.range(state),
  select: (doc, from, to) => first.select(doc, from, to),
});

const isRange = (value: unknown): value is { from: number; to: number } =>
  typeof value === "object" &&
  value !== null &&
  typeof (value as { from?: unknown }).from === "number" &&
  typeof (value as { to?: unknown }).to === "number";

// Lydie's own nodes and the web editor's behaviour on top of the standard ones, by name: it works
// with any schema that has them. It moves out with the first adapter that is not Lydie's.
export type LydiePresetOptions = PresetOptions & {
  // How the schema keeps a fold: @lydie/markdown's "+"/"-" (the default) or the web editor's
  // "open"/"closed". Callouts and toggles the preset makes are written so.
  fold?: FoldForm;
  // A host's own selection of whole blocks (the web's block selection, a selected table), so
  // Mod-d, Mod-Shift-Arrow and Tab act on its blocks and keep it.
  blocks?: SelectedBlocks;
};

export function lydiePreset(schema: Schema, options: LydiePresetOptions = {}): Preset {
  const { fold: form } = options;
  // A host's block selection first, then Plume's own.
  const blocks = options.blocks ? eitherBlocks(options.blocks, blockSelection) : blockSelection;
  const preset = standardPreset(schema, options);
  const n = schema.nodes;
  const standardKeys = preset.keymap ?? {};
  const standardCommands = preset.commands ?? {};
  const run = (name: string, args?: unknown): Command => standardCommands[name]?.(args) ?? never;

  const insert =
    (make: () => PMNode | null): Command =>
    (state, dispatch) => {
      const node = make();
      if (!node) return false;
      dispatch?.(state.tr.replaceSelectionWith(node));
      return true;
    };

  const toggleCallout = (attrs: Record<string, unknown>): Command => {
    if (!n.callout) return never;
    const callout = n.callout;
    return (state, dispatch) => {
      const { $from } = state.selection;
      for (let depth = $from.depth; depth > 0; depth--) {
        if ($from.node(depth).type === callout) return lift(state, dispatch);
      }
      return wrapIn(callout, attrs)(state, dispatch);
    };
  };

  const insertColumns =
    (count: number): Command =>
    (state, dispatch) => {
      const { column, columnList, paragraph } = n;
      if (!column || !columnList || !paragraph) return false;
      const total = Math.min(Math.max(Math.round(count), 2), MAX_COLUMNS);
      const row = columnList.create(
        null,
        Array.from({ length: total }, () => column.create(null, paragraph.create())),
      );
      const { selection } = state;
      const { $from } = selection;
      const from = $from.depth === 0 ? selection.from : $from.before(1);
      const block = state.doc.nodeAt(from);
      if (!block) return false;
      if (!dispatch) return true;
      const empty = block.type === paragraph && block.content.size === 0;
      const at = empty ? from : from + block.nodeSize;
      const tr = state.tr;
      if (empty) tr.replaceWith(from, from + block.nodeSize, row);
      else tr.insert(at, row);
      dispatch(tr.setSelection(TextSelection.create(tr.doc, at + 3)));
      return true;
    };

  const toggleIndent = command(indentIntoToggle);
  const toggleOutdent = command(outdentFromToggle);

  const commands: Record<string, CommandFactory> = {
    ...standardCommands,
    indent: () => first(toggleIndent, run("indent")),
    outdent: () => first(toggleOutdent, run("outdent")),
    // `{ type, range? }`, or the type alone; `range` is ProseMirror positions, for a web host.
    turnInto: (args) => {
      const { type, range } = typeof args === "string" ? { type: args } : argsOf(args);
      return TURN_INTO_TYPES.includes(type as TurnIntoType)
        ? turnIntoCommand(type as TurnIntoType, isRange(range) ? range : null, form)
        : never;
    },
    turnIntoText: () => turnIntoText,
    toggleFoldableCallout: () => toggleFoldableCallout(form),
    toggleAllCallouts: () => toggleAllCallouts,
    duplicateBlock: () => duplicateBlock(blocks),
    moveBlock: (args) => {
      const direction = typeof args === "string" ? args : argsOf(args).direction;
      return moveBlock(direction === "down" ? "down" : "up", blocks);
    },
    activateBlock: () => activateBlock,
    editLink: () => editLink,
    // The web editor's argument shapes too: a kind alone, a label alone, a target alone.
    callout: (args) => {
      const { kind, title, fold } = typeof args === "string" ? { kind: args } : argsOf(args);
      const open =
        fold === "+" || fold === "open" ? true : fold === "-" || fold === "closed" ? false : null;
      return toggleCallout({
        kind: typeof kind === "string" && kind ? kind : "note",
        title: typeof title === "string" ? title : null,
        fold: open === null ? null : newFold(form, open),
      });
    },
    insertWikiLink: (args) => {
      const attrs = typeof args === "string" ? parseWikiLink(args) : argsOf(args);
      if (!n.wikiLink || typeof attrs.target !== "string") return never;
      const link = n.wikiLink;
      return insert(() => link.create(attrs));
    },
    insertEmbed: (args) => {
      const attrs = typeof args === "string" ? { target: args } : argsOf(args);
      if (!n.embed || typeof attrs.target !== "string") return never;
      const embed = n.embed;
      // `target` alone may be the whole text between the brackets.
      const whole =
        attrs.heading === undefined && attrs.blockId === undefined && attrs.alias === undefined;
      return insert(() => embed.create(whole ? parseWikiLink(attrs.target as string) : attrs));
    },
    insertMathInline: (args) => {
      const latex = typeof args === "string" ? args : argsOf(args).latex;
      if (!n.mathInline) return never;
      const math = n.mathInline;
      return insert(() =>
        math.create(null, typeof latex === "string" && latex ? schema.text(latex) : null),
      );
    },
    mathBlock: () => (n.mathBlock ? setBlockType(n.mathBlock) : never),
    insertFootnoteReference: (args) => {
      const label = typeof args === "string" ? args : argsOf(args).label;
      if (!n.footnoteReference || typeof label !== "string") return never;
      const reference = n.footnoteReference;
      return insert(() => reference.create({ label }));
    },
    directive: (args) => {
      const name = typeof args === "string" ? args : argsOf(args).name;
      if (!n.directive || typeof name !== "string" || !name) return never;
      return wrapIn(n.directive, { name, attrs: {} });
    },
    insertColumns: (args) =>
      insertColumns(Number(typeof args === "number" ? args : (argsOf(args).count ?? 2)) || 2),
  };

  const liftItems = first(
    n.taskItem && liftListItem(n.taskItem),
    n.listItem && liftListItem(n.listItem),
  );

  // Notion's block types by digit; 4…6 replace H4–H6, which stay typed as `####`.
  const digits: Record<number, Command> = {
    0: turnIntoText,
    1: run("heading", { level: 1 }),
    2: run("heading", { level: 2 }),
    3: run("heading", { level: 3 }),
    4: handled(run("taskList")),
    5: handled(run("bulletList")),
    6: handled(run("orderedList")),
    7: toggleFoldableCallout(form),
    8: run("codeBlock"),
  };

  const keymap: Record<string, Command> = {
    ...standardKeys,
    Enter: first(enterBlocks, command(toggleEnter), codeBlockExit, standardKeys.Enter),
    Backspace: first(
      deleteBlocks,
      command(toggleBackspace),
      command(backspaceAfterCallout),
      codeBlockBackspace,
      listBackspace(schema),
      blockquoteBackspace,
      clearFirstBlock,
      standardKeys.Backspace,
    ),
    Delete: first(
      deleteBlocks,
      command(deleteAtCalloutEdge),
      listDelete(schema),
      standardKeys.Delete,
    ),
    Tab: first(tabOnBlocks(blocks, false), toggleIndent, indent),
    "Shift-Tab": first(tabOnBlocks(blocks, true), toggleOutdent, outdent, liftItems),
    ArrowDown: first(
      moveBlockSelection("down"),
      codeBlockArrowDown,
      lineBelowObject,
      arrowPastFolds(1, false),
    ),
    ArrowUp: first(moveBlockSelection("up"), codeBlockArrowUp, arrowPastFolds(-1, false)),
    ArrowRight: arrowPastFolds(1, true),
    ArrowLeft: arrowPastFolds(-1, true),
    "Mod-Enter": activateBlock,
    "Mod-k": editLink,
    "Mod-d": duplicateBlock(blocks),
    "Mod-Shift-ArrowUp": moveBlock("up", blocks),
    "Mod-Shift-ArrowDown": moveBlock("down", blocks),
    "Mod-Alt-t": toggleAllCallouts,
    "Mod-a": first(selectBlockText, standardKeys["Mod-a"]),
  };
  for (const [digit, bound] of Object.entries(digits)) {
    keymap[`Mod-Alt-${digit}`] = bound;
    // Notion's Ctrl+Shift digits off macOS; on a Mac the web leaves Ctrl-Shift alone.
    if (!options.mac && Number(digit) <= 6) keymap[`Ctrl-Shift-${digit}`] = bound;
  }

  return {
    ...preset,
    definitions: {
      ...preset.definitions,
      blocks: {
        ...preset.definitions.blocks,
        callout: {
          tier: "container",
          style: (node) => ({
            fill: FILLS[node.attrs.kind as keyof typeof FILLS] ?? "neutral",
            ...(node.attrs.title ? { title: String(node.attrs.title) } : {}),
          }),
          // A closed callout shows nothing of its content, a closed toggle its line.
          folded: isClosed,
          shownWhenFolded: (node) => (isToggle(node) ? 1 : 0),
          on: {
            toggle:
              ({ node, pos }) =>
              (state, dispatch) => {
                if (!isFoldable(node)) return false;
                dispatch?.(
                  state.tr.setNodeAttribute(
                    pos,
                    "fold",
                    foldValue(isClosed(node), node.attrs.fold),
                  ),
                );
                return true;
              },
            unfold:
              ({ node, pos }) =>
              (state, dispatch) => {
                dispatch?.(
                  state.tr.setNodeAttribute(pos, "fold", foldValue(true, node.attrs.fold)),
                );
                return true;
              },
          },
        },
        column: {
          tier: "container",
          style: (node, { index }) => ({
            column: {
              index,
              width: typeof node.attrs.width === "number" ? node.attrs.width : null,
            },
          }),
        },
        wikiLink: {
          tier: "atom",
          view: (node) => ({
            kind: "pill",
            text: String(node.attrs.alias ?? node.attrs.target),
            tone: "link",
          }),
          label: (node) => `Link to ${String(node.attrs.alias ?? node.attrs.target)}`,
        },
        embed: {
          tier: "atom",
          view: (node) => ({
            kind: "component",
            name: "embed",
            props: node.attrs,
            fallback: { kind: "pill", text: String(node.attrs.target), tone: "link" },
          }),
          label: (node) => `Embedded ${String(node.attrs.target)}`,
        },
        footnoteReference: {
          tier: "atom",
          view: (node) => ({ kind: "pill", text: String(node.attrs.label), tone: "neutral" }),
          label: (node) => `Footnote ${String(node.attrs.label)}`,
        },
        mathInline: {
          tier: "atom",
          view: (node) => ({ kind: "text", text: node.textContent, style: "mono" }),
          label: (node) => node.textContent,
        },
        rawBlock: {
          tier: "atom",
          view: (node) => ({ kind: "text", text: String(node.attrs.source), style: "mono" }),
          label: () => "Source",
        },
        rawInline: {
          tier: "atom",
          view: (node) => ({ kind: "text", text: String(node.attrs.source), style: "mono" }),
          label: () => "Source",
        },
      },
    },
    keymap,
    commands,
    inputRules: lydieInputRules(schema, form),
    plugins: [trailingParagraph(schema), caretOutOfFolds()].filter((plugin) => plugin !== null),
    paste: lydiePaste,
  };
}
