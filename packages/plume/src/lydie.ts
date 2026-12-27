import { chainCommands, lift, setBlockType, wrapIn } from "prosemirror-commands";
import type { Node as PMNode, NodeType, Schema } from "prosemirror-model";
import { liftListItem } from "prosemirror-schema-list";
import { TextSelection } from "prosemirror-state";
import type { Command, EditorState } from "prosemirror-state";

import { blockKeys, blockSelection, extendBlocks, selectBlock } from "./block-selection";
import { gridTables } from "./grid";
import { insertRule, toggleList, toggleQuote, toggleTextblock } from "./lydie/blocks";
import { closedEnds, lineAt, lineBelow, unusedLineBelow } from "./lydie/caret-below";
import { imageText, isImageTarget } from "./lydie/images";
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
  hoistBranchingList,
  indent,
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
import { insertSubPage, pendingPages, respond, turnIntoPage } from "./lydie/pages";
import { headingAsLine, lydiePaste } from "./lydie/paste";
import { caretOutOfFolds, trailingParagraph } from "./lydie/plugins";
import { lydieInputRules, parseWikiLink, wikiLinkLabel, wikiLinkSource } from "./lydie/rules";
import type { WikiLinkAttrs } from "./lydie/rules";
import {
  backspaceAfterCallout,
  command,
  deleteAtCalloutEdge,
  foldValue,
  indentIntoToggle,
  isCallout,
  isClosed,
  isFoldable,
  isToggle,
  newFold,
  outdentFromToggle,
  TOGGLE_KIND,
  toggleBackspace,
  toggleEnter,
} from "./lydie/toggles";
import type { FoldForm } from "./lydie/toggles";
import { TURN_INTO_TYPES } from "./lydie/turn-into";
import type { TurnIntoType } from "./lydie/turn-into";
import { standardPreset } from "./preset";
import type { PresetOptions } from "./preset";
import type { CommandFactory, Preset } from "./session";
import type { ViewNode } from "./types";

// For a host that runs the preset in its own editor and draws these blocks itself.
export {
  closedEnds,
  headingAsLine,
  isToggle,
  MAX_COLUMNS,
  parseWikiLink,
  TOGGLE_KIND,
  wikiLinkLabel,
  wikiLinkSource,
};
export type { WikiLinkAttrs };

const FILLS = { note: "info", tip: "success", warning: "warning", danger: "danger" } as const;

// More would leave each column too narrow for text.
const MAX_COLUMNS = 5;

const never: Command = () => false;

// `src` as the page has it: the adapter finds the file an embed names.
const imageView = (src: string, alt: string): ViewNode => ({
  kind: "image",
  src,
  ...(alt ? { alt } : {}),
});

const first = (...commands: (Command | false | null | undefined)[]) =>
  chainCommands(...commands.filter((entry): entry is Command => !!entry));

const handled =
  (run: Command): Command =>
  (state, dispatch) => {
    run(state, dispatch);
    return true;
  };

const argsOf = (args: unknown) => (args ?? {}) as Record<string, unknown>;

const setFold =
  (pos: number | null, open: boolean, form: FoldForm | undefined): Command =>
  (state, dispatch) => {
    const node = pos === null ? null : state.doc.nodeAt(pos);
    if (pos === null || !isCallout(node)) return false;
    dispatch?.(
      state.tr.setNodeAttribute(
        pos,
        "fold",
        foldValue(open, node!.attrs.fold ?? newFold(form, open)),
      ),
    );
    return true;
  };

// The page or file an embed names, whichever way its attributes hold it.
const embedded = (node: PMNode) => parseWikiLink(wikiLinkSource(node.attrs as WikiLinkAttrs));

const eitherBlocks = (first: SelectedBlocks, second: SelectedBlocks): SelectedBlocks => ({
  range: (state) => first.range(state) ?? second.range(state),
  select: (doc, from, to) => first.select(doc, from, to),
});

const positionOf = (args: unknown): number | null => {
  const { pos } = argsOf(args);
  return typeof pos === "number" ? pos : null;
};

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
  // A host's own selection of whole blocks besides Plume's (the web's selected table), so
  // Mod-d, Mod-Shift-Arrow and Tab act on its blocks and keep it.
  blocks?: SelectedBlocks;
};

export function lydiePreset(schema: Schema, options: LydiePresetOptions = {}): Preset {
  const { fold: form } = options;
  // A host's block selection first, then Plume's own.
  const blocks = options.blocks ? eitherBlocks(options.blocks, blockSelection) : blockSelection;
  const onBlocks = blockKeys();
  const preset = standardPreset(schema, { ...options, tables: "object" });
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

  // Whether the selection is in a callout with these attributes (any callout for none given).
  const inCallout = (state: EditorState, attrs: Record<string, unknown>) => {
    const { $from, $to } = state.selection;
    for (let depth = $from.sharedDepth($to.pos); depth > 0; depth--) {
      const node = $from.node(depth);
      if (node.type !== n.callout) continue;
      if (Object.keys(attrs).every((key) => node.attrs[key] === attrs[key])) return true;
    }
    return false;
  };

  // The attributes a callout command was given: a kind alone, or any of kind, title and fold
  // (written in the schema's form).
  const calloutArgs = (args: unknown): Record<string, unknown> => {
    const given: Record<string, unknown> =
      typeof args === "string" ? { kind: args } : { ...argsOf(args) };
    const { fold } = given;
    if (fold === "+" || fold === "open") given.fold = newFold(form, true);
    else if (fold === "-" || fold === "closed") given.fold = newFold(form, false);
    return given;
  };

  // TipTap's toggleWrap: out of a callout with the given attributes, else into a new one.
  const toggleCallout = (attrs: Record<string, unknown>): Command => {
    if (!n.callout) return never;
    const callout = n.callout;
    return (state, dispatch) =>
      inCallout(state, attrs)
        ? lift(state, dispatch)
        : wrapIn(callout, { kind: "note", title: null, fold: null, ...attrs })(state, dispatch);
  };

  // `Escape` selects the top-level block: as the host selects one block when it says how
  // (`SelectedBlocks.selectOne`), else as Plume's block selection.
  const selectOne = options.blocks?.selectOne;
  const escape: Command = selectOne
    ? (state, dispatch) => {
        const { selection } = state;
        if (blocks.range(state) || selection.$from.depth === 0) return false;
        dispatch?.(state.tr.setSelection(selectOne(state.doc, selection.$from.before(1))));
        return true;
      }
    : selectBlock;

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
      dispatch(tr.setSelection(TextSelection.create(tr.doc, at + 3)).scrollIntoView());
      return true;
    };

  const heading = (args: unknown): Command => {
    const level = Math.min(6, Math.max(1, Math.trunc(Number(argsOf(args).level ?? 1)) || 1));
    return n.heading
      ? toggleTextblock(n.heading, run("setHeading", { level }), run("setParagraph"), level)
      : never;
  };
  const codeBlock = n.codeBlock
    ? toggleTextblock(n.codeBlock, run("setCodeBlock"), run("setParagraph"))
    : never;
  const list = (type: NodeType | undefined, item: NodeType | undefined): Command =>
    type && item ? toggleList(type, item) : never;
  const bulletList = list(n.bulletList, n.listItem);
  const orderedList = list(n.orderedList, n.listItem);
  const taskList = list(n.taskList, n.taskItem);
  const blockquote = n.blockquote ? toggleQuote(n.blockquote) : never;

  const toggleIndent = command(indentIntoToggle);
  const toggleOutdent = command(outdentFromToggle);

  const commands: Record<string, CommandFactory> = {
    ...standardCommands,
    heading,
    codeBlock: () => codeBlock,
    bulletList: () => bulletList,
    orderedList: () => orderedList,
    taskList: () => taskList,
    blockquote: () => blockquote,
    horizontalRule: () => (n.horizontalRule ? insertRule(n.horizontalRule) : never),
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
    // For a web host, by ProseMirror positions: a click under a container's last block (`pos` one
    // of `closedEnds`), a Shift-click with blocks selected, a fold button drawn by the host.
    lineAt: (args) => lineAt(positionOf(args)),
    extendBlocks: (args) => {
      const pos = positionOf(args);
      return pos === null ? never : extendBlocks(pos);
    },
    setFold: (args) => setFold(positionOf(args), argsOf(args).open === true, form),
    editLink: () => editLink,
    // The web editor's argument shapes too: a kind alone, a label alone, a target alone.
    callout: (args) => toggleCallout(calloutArgs(args)),
    setCallout: (args) => (n.callout ? wrapIn(n.callout, calloutArgs(args)) : never),
    unsetCallout: () => (state, dispatch) => inCallout(state, {}) && lift(state, dispatch),
    turnIntoPage: () => turnIntoPage,
    insertSubPage: (args) =>
      insertSubPage(typeof args === "string" ? args : String(argsOf(args).title ?? "")),
    respond: (args) => respond(argsOf(args).id, argsOf(args).value),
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
      // The attributes it is given, as the web's setDirective keeps them.
      const given = typeof args === "string" ? { name: args } : argsOf(args);
      if (!n.directive) return never;
      return wrapIn(n.directive, { attrs: {}, ...given });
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
    1: heading({ level: 1 }),
    2: heading({ level: 2 }),
    3: heading({ level: 3 }),
    4: handled(taskList),
    5: handled(bulletList),
    6: handled(orderedList),
    7: toggleFoldableCallout(form),
    8: codeBlock,
  };

  const keymap: Record<string, Command> = {
    ...standardKeys,
    Enter: first(onBlocks.enter, command(toggleEnter), codeBlockExit, standardKeys.Enter),
    Backspace: first(
      onBlocks.remove,
      command(toggleBackspace),
      command(backspaceAfterCallout),
      codeBlockBackspace,
      listBackspace(schema),
      blockquoteBackspace,
      clearFirstBlock,
      standardKeys.Backspace,
    ),
    Delete: first(
      onBlocks.remove,
      command(deleteAtCalloutEdge),
      hoistBranchingList(schema),
      listDelete(schema),
      standardKeys.Delete,
    ),
    Tab: first(tabOnBlocks(blocks, false), toggleIndent, indent),
    "Shift-Tab": first(tabOnBlocks(blocks, true), toggleOutdent, outdent, liftItems),
    ArrowDown: first(
      onBlocks.move("down"),
      lineBelow(true),
      codeBlockArrowDown,
      arrowPastFolds(1, false),
    ),
    ArrowUp: first(onBlocks.move("up"), codeBlockArrowUp, arrowPastFolds(-1, false)),
    "Shift-ArrowDown": onBlocks.extend("down"),
    "Shift-ArrowUp": onBlocks.extend("up"),
    ArrowRight: first(lineBelow(false), arrowPastFolds(1, true)),
    ArrowLeft: arrowPastFolds(-1, true),
    "Mod-Shift-7": orderedList,
    "Mod-Shift-8": bulletList,
    "Mod-Shift-9": taskList,
    "Mod-Shift-b": blockquote,
    "Mod-Alt-c": codeBlock,
    "Mod-Enter": activateBlock,
    "Mod-k": editLink,
    "Mod-Alt-9": turnIntoPage,
    Escape: escape,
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

  const lydie: Preset = {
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
          foldable: isFoldable,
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
            text: wikiLinkLabel(node.attrs as WikiLinkAttrs),
            tone: "link",
          }),
          label: (node) => `Link to ${wikiLinkLabel(node.attrs as WikiLinkAttrs)}`,
        },
        embed: {
          tier: "atom",
          view: (node) => {
            const { target, alias } = embedded(node);
            if (isImageTarget(target)) return imageView(target, imageText(alias, 0));
            return {
              kind: "component",
              name: "embed",
              props: node.attrs,
              fallback: { kind: "pill", text: target, tone: "link" },
            };
          },
          label: (node) => {
            const { target, alias } = embedded(node);
            if (!isImageTarget(target)) return `Embedded ${target}`;
            return imageText(alias, 0) || target;
          },
        },
        image: {
          tier: "atom",
          view: (node) => imageView(String(node.attrs.src ?? ""), imageText(node.attrs.alt, 1)),
          label: (node) => imageText(node.attrs.alt, 1) || "Image",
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
    plugins: [
      trailingParagraph(schema),
      caretOutOfFolds(),
      pendingPages(),
      unusedLineBelow(),
    ].filter((plugin) => plugin !== null),
    paste: lydiePaste,
  };
  if (options.tables !== "grid" || !n.table) return lydie;
  // The web's line below: ArrowDown from a table's last row, the table ending its container,
  // stops in a new line there before the grid's ArrowDown leaves the table.
  const grid = gridTables(lydie);
  const keys = grid.keymap ?? {};
  return {
    ...grid,
    keymap: { ...keys, ArrowDown: chainCommands(lineBelow(true), keys.ArrowDown ?? never) },
  };
}
