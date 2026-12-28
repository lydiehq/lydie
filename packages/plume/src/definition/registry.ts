// Everything a definition may name, each with its parameters. The registry is closed: a new entry
// is a new version of the format, since every engine that reads definitions must have it.
// SPEC.md says what each does.
import {
  createParagraphNear,
  deleteSelection,
  exitCode,
  joinBackward,
  joinForward,
  liftEmptyBlock,
  newlineInCode,
  selectAll,
  selectNodeBackward,
  selectNodeForward,
  wrapIn,
} from "prosemirror-commands";
import { redo, undo } from "prosemirror-history";
import type { MarkType, Node as PMNode, NodeType, Schema } from "prosemirror-model";
import { liftListItem, sinkListItem, splitListItem } from "prosemirror-schema-list";
import type { Command, EditorState, Plugin, Transaction } from "prosemirror-state";

import { blockKeys, extendBlocks, selectBlock } from "../block-selection";
import { deleteCurrentNode, keepingMarks, splitBlockOrLine } from "../commands/basics";
import { caretOutOfFolds, trailingParagraph } from "../commands/behaviours";
import { insertAtLine, switchList, toggleQuote, toggleTextblock } from "../commands/blocks";
import { lineAt, lineBelow, unusedLineBelow } from "../commands/caret-below";
import { cellText, editCell } from "../commands/cells";
import { insertReferences } from "../commands/files";
import {
  backspaceAfterFold,
  caretOutOf,
  command,
  deleteAtFoldEdge,
  indentIntoToggle,
  outdentFromToggle,
  setFold,
  toggleBackspace,
  toggleEnter,
} from "../commands/folds";
import { imageText, isImageTarget } from "../commands/images";
import {
  argsOf,
  insertBlock,
  insertColumns,
  insertNode,
  insertReference,
  insertTable,
  liftFrom,
  lineBreak,
  setBlock,
  setBlockClearing,
  setLink,
  switchMark,
  toggleBlock,
  toggleList,
  toggleWrap,
  toggleWrapWith,
} from "../commands/insert";
import {
  arrowPastFolds,
  clearFirstBlock,
  codeBlockArrowDown,
  codeBlockArrowUp,
  codeBlockBackspace,
  codeBlockExit,
  duplicateBlock,
  editLink,
  flipAround,
  hoistBranchingList,
  indent,
  listBackspace,
  listDelete,
  moveBlock,
  openNode,
  outdent,
  quoteBackspace,
  selectBlockText,
  tabOnBlocks,
  toggleAllFolds,
  toggleFoldAround,
  toggleToggle,
  turnIntoCommand,
  turnIntoText,
} from "../commands/keys";
import type { SelectedBlocks } from "../commands/keys";
import { insertPage, lineIntoPage, pendingPages, respond } from "../commands/pages";
import { headingIntoLine, linkOverSelection, pasteAndMark } from "../commands/paste";
import { TURN_INTO_TYPES } from "../commands/turn-into";
import type { TurnIntoType } from "../commands/turn-into";
import type { EventContext } from "../define";
import {
  arrowInTable,
  deleteCells,
  enterCells,
  goToCell,
  lineBreakInCell,
  pasteIntoTable,
  shiftArrowInTable,
  tabInTable,
} from "../grid";
import {
  autolinkRule,
  convertRule,
  linkRule,
  markRule,
  replaceBlockRule,
  replaceRule,
  ruleBlock,
  textblockTypeRule,
  wrappingRule,
} from "../input-rules";
import type { InputRule } from "../input-rules";
import type { Names, NodeRole } from "../names";
import type { ViewNode } from "../types";
import type { Attributes } from "./values";
import { referenced } from "./values";

// What a parameter is. "attributes" and "value" may read the command's arguments (`Given`), in a
// rule the match (`Matched`). A list is one of its words. A name that ends in "?" may be missing.
export type Kind =
  | "node"
  | "mark"
  | "attribute"
  | "boolean"
  | "integer"
  | "text"
  | "attributes"
  | "value"
  | readonly string[];
export type Params = Readonly<Record<string, Kind>>;

type Read<K> = K extends "node"
  ? NodeType
  : K extends "mark"
    ? MarkType
    : K extends "attribute" | "text"
      ? string
      : K extends "boolean"
        ? boolean
        : K extends "integer"
          ? number
          : K extends "attributes"
            ? Attributes
            : K extends readonly string[]
              ? K[number]
              : unknown;

type Given<P extends Params> = {
  [K in keyof P as K extends `${string}?` ? never : K]: Read<P[K]>;
} & { [K in keyof P as K extends `${infer Name}?` ? Name : never]?: Read<P[K]> };

export type Context = {
  schema: Schema;
  names: Names;
  // Selected blocks, a host's own first.
  blocks: SelectedBlocks;
  selectOne?: SelectedBlocks["selectOne"];
};

export type StepEntry = {
  params: Params;
  // What it reads of the command's arguments by itself, for the ones that are a protocol with the
  // host.
  reads?: readonly string[];
  // Roles without which it could never apply: a definition that has the step fills them.
  needs?: readonly NodeRole[];
  make: (context: Context, params: never, args: unknown) => Command;
};

function step<const P extends Params>(
  params: P,
  make: (context: Context, params: Given<P>, args: unknown) => Command,
  reads?: readonly string[],
  needs?: readonly NodeRole[],
): StepEntry {
  return {
    params,
    make: make as StepEntry["make"],
    ...(reads ? { reads } : {}),
    ...(needs ? { needs } : {}),
  };
}

const plain = (run: Command) => step({}, () => run);
const byNames = (make: (names: Names) => Command) => step({}, ({ names }) => make(names));
const edit = (make: (names: Names, state: EditorState) => Transaction | null) =>
  step({}, ({ names }) => command(names, make));

const UP_DOWN = ["up", "down"] as const;
const ARROWS = ["up", "down", "left", "right"] as const;
const onBlocks = blockKeys();

const positionOf = (args: unknown): number | null => {
  const { pos } = argsOf(args);
  return typeof pos === "number" ? pos : null;
};
// A position from the host may be of a document that has changed since: outside of this one the
// command declines. The nearest place inside would be another block's.
const inDocument =
  (positions: readonly number[], command: Command): Command =>
  (state, dispatch, view) =>
    positions.every((pos) => Number.isInteger(pos) && pos >= 0 && pos <= state.doc.content.size) &&
    command(state, dispatch, view);
const atPosition = (args: unknown, make: (pos: number | null) => Command): Command => {
  const pos = positionOf(args);
  return inDocument(pos === null ? [] : [pos], make(pos));
};
const isRange = (value: unknown): value is { from: number; to: number } =>
  typeof argsOf(value).from === "number" && typeof argsOf(value).to === "number";

const axisOf = (direction: (typeof ARROWS)[number]) =>
  direction === "up" || direction === "down" ? "vert" : "horiz";
const signOf = (direction: (typeof ARROWS)[number]) =>
  direction === "up" || direction === "left" ? -1 : 1;

export const STEPS = {
  // Handled whatever happened: the key goes no further.
  take: plain(() => true),
  undo: plain(undo),
  redo: plain(redo),

  selectAll: plain(selectAll),
  selectBlockText: plain(selectBlockText),
  selectBlock: step({}, ({ selectOne, blocks }) => {
    if (!selectOne) return selectBlock;
    return (state, dispatch) => {
      const { selection } = state;
      if (blocks.range(state) || selection.$from.depth === 0) return false;
      dispatch?.(state.tr.setSelection(selectOne(state.doc, selection.$from.before(1))));
      return true;
    };
  }),
  extendBlocks: step({ direction: UP_DOWN }, (_, { direction }) => onBlocks.extend(direction)),
  extendBlocksTo: step(
    {},
    (_, __, args) => {
      return atPosition(args, (pos) => (pos === null ? () => false : extendBlocks(pos)));
    },
    ["pos"],
  ),
  moveBlockSelection: step({ direction: UP_DOWN }, (_, { direction }) => onBlocks.move(direction)),
  enterBlocks: plain(onBlocks.enter),
  deleteBlocks: plain(onBlocks.remove),

  deleteSelection: plain(deleteSelection),
  deleteEmptyBlock: plain(deleteCurrentNode),
  joinBackward: plain(joinBackward),
  joinForward: plain(joinForward),
  selectNodeBackward: plain(selectNodeBackward),
  selectNodeForward: plain(selectNodeForward),
  newlineInCode: plain(newlineInCode),
  exitCode: plain(exitCode),
  createParagraphNear: plain(createParagraphNear),
  liftEmptyBlock: plain(liftEmptyBlock),
  splitBlock: byNames((names) => keepingMarks(splitBlockOrLine, names.roles.link)),
  lineBreak: byNames(lineBreak),

  toggleMark: step({ mark: "mark" }, (_, { mark }) => switchMark(mark)),
  setLink: step({ mark: "mark", href: "value" }, (_, { mark, href }) => setLink(mark, href)),
  editLink: step({ mark: "mark" }, (_, { mark }) => editLink(mark)),

  setBlock: step({ node: "node", "attributes?": "attributes" }, (_, { node, attributes }) =>
    setBlock(node, attributes),
  ),
  setBlockClearing: step({ node: "node", "attributes?": "attributes" }, (_, given) =>
    setBlockClearing(given.node, given.attributes),
  ),
  toggleBlock: step({ node: "node", "attributes?": "attributes" }, ({ names }, given) =>
    toggleBlock(names, given.node, given.attributes),
  ),
  switchBlock: step({ node: "node", "attributes?": "attributes" }, ({ names, schema }, given) => {
    const paragraph = names.type(schema, "paragraph");
    return toggleTextblock(
      given.node,
      setBlockClearing(given.node, given.attributes),
      paragraph ? setBlockClearing(paragraph) : () => false,
      given.attributes,
    );
  }),
  toggleList: step({ list: "node", item: "node" }, ({ names }, { list, item }) =>
    toggleList(names, list, item),
  ),
  switchList: step({ list: "node", item: "node" }, ({ names }, { list, item }) =>
    switchList(names, list, item),
  ),
  toggleWrap: step({ node: "node" }, (_, { node }) => toggleWrap(node)),
  switchWrap: step({ node: "node" }, (_, { node }) => toggleQuote(node)),
  toggleWrapWith: step({ node: "node", "attributes?": "attributes" }, (_, given) =>
    toggleWrapWith(given.node, given.attributes),
  ),
  wrapIn: step({ node: "node", "attributes?": "attributes" }, (_, { node, attributes }) =>
    wrapIn(node, attributes),
  ),
  liftFrom: step({ node: "node" }, (_, { node }) => liftFrom(node)),

  insertNode: step(
    { node: "node", "attributes?": "attributes", "text?": "value" },
    ({ schema }, { node, attributes, text }) =>
      insertNode(
        node.create(attributes, typeof text === "string" && text ? schema.text(text) : null),
      ),
  ),
  insertBlock: step({ node: "node" }, (_, { node }) => insertBlock(node)),
  insertBlockAtLine: step({ node: "node" }, (_, { node }) => insertAtLine(node)),
  insertTable: step(
    {},
    ({ names }, _, args) => insertTable(names, args),
    ["rows", "columns", "cols", "header", "withHeaderRow"],
    ["table", "tableRow", "tableCell"],
  ),
  insertColumns: step(
    { count: "value", max: "integer" },
    ({ names }, { count, max }) => insertColumns(names, count, max),
    undefined,
    ["columnList", "column", "paragraph"],
  ),
  insertReference: step(
    { node: "node", "whole?": "boolean" },
    (_, { node, whole }, args) => insertReference(node, whole === true, args),
    ["target", "heading", "blockId", "alias"],
  ),
  insertReferences: step(
    { node: "node" },
    (_, { node }, args) => insertReferences(node, argsOf(args).targets),
    ["targets"],
  ),

  splitItem: step(
    { item: "node", "attributes?": "attributes" },
    ({ names }, { item, attributes }) =>
      keepingMarks(splitListItem(item, attributes), names.roles.link),
  ),
  sinkItem: step({ item: "node" }, (_, { item }) => sinkListItem(item)),
  liftItem: step({ item: "node" }, (_, { item }) => liftListItem(item)),
  listBackspace: step({}, ({ names, schema }) => listBackspace(names, schema)),
  listDelete: step({}, ({ names, schema }) => listDelete(names, schema)),
  hoistBranchingList: step({}, ({ names, schema }) => hoistBranchingList(names, schema)),
  indent: byNames(indent),
  outdent: byNames(outdent),
  indentBlocks: step({}, ({ names, blocks }) => tabOnBlocks(names, blocks, false)),
  outdentBlocks: step({}, ({ names, blocks }) => tabOnBlocks(names, blocks, true)),

  codeBlockExit: byNames(codeBlockExit),
  codeBlockBackspace: byNames(codeBlockBackspace),
  codeBlockArrowUp: byNames(codeBlockArrowUp),
  codeBlockArrowDown: plain(codeBlockArrowDown),
  quoteBackspace: byNames(quoteBackspace),
  clearFirstBlock: byNames(clearFirstBlock),
  lineBelow: step({ "atEnd?": "boolean" }, ({ names }, { atEnd }) => lineBelow(names, !atEnd)),
  lineAt: step({}, ({ names }, _, args) => atPosition(args, (pos) => lineAt(names, pos)), ["pos"]),

  toggleEnter: edit(toggleEnter),
  toggleBackspace: edit(toggleBackspace),
  backspaceAfterFold: edit(backspaceAfterFold),
  deleteAtFoldEdge: edit(deleteAtFoldEdge),
  indentIntoToggle: edit(indentIntoToggle),
  outdentFromToggle: edit(outdentFromToggle),
  arrowPastFolds: step({ direction: ARROWS }, ({ names }, { direction }) =>
    arrowPastFolds(names, signOf(direction), axisOf(direction) === "horiz"),
  ),
  setFold: step(
    {},
    ({ names }, _, args) =>
      atPosition(args, (pos) => setFold(names, pos, argsOf(args).open === true)),
    ["pos", "open"],
  ),
  toggleFold: byNames(toggleFoldAround),
  toggleAllFolds: byNames(toggleAllFolds),
  toggleToggle: byNames(toggleToggle),

  turnInto: step(
    { type: "value" },
    ({ names }, { type }, args) => {
      const { range } = argsOf(args);
      if (!TURN_INTO_TYPES.includes(type as TurnIntoType)) return () => false;
      const command = turnIntoCommand(names, type as TurnIntoType, isRange(range) ? range : null);
      return isRange(range) ? inDocument([range.from, range.to], command) : command;
    },
    ["range"],
  ),
  turnIntoText: byNames(turnIntoText),
  duplicateBlock: step({}, ({ names, blocks }) => duplicateBlock(names, blocks)),
  moveBlock: step({ direction: "value" }, ({ names, blocks }, { direction }) =>
    moveBlock(names, direction === "down" ? "down" : "up", blocks),
  ),
  toggleAttribute: step({ node: "node", attribute: "attribute" }, (_, { node, attribute }) =>
    flipAround(node, attribute),
  ),
  openNode: step({ node: "node", where: ["selected", "beside"] }, (_, { node, where }) =>
    openNode(node, where),
  ),

  lineIntoPage: step({ request: "text" }, ({ names }, { request }) => lineIntoPage(names, request)),
  insertPage: step({ request: "text", title: "value" }, ({ names }, { request, title }) =>
    insertPage(names, request, String(title ?? "")),
  ),
  respond: step({}, ({ names }, _, args) => respond(names, argsOf(args).id, argsOf(args).value), [
    "id",
    "value",
  ]),

  nextCell: plain(tabInTable),
  previousCell: plain(goToCell(-1)),
  lineBreakInCell: byNames(lineBreakInCell),
  enterCells: plain(enterCells),
  deleteCells: plain(deleteCells),
  arrowInTable: step({ direction: ARROWS }, (_, { direction }) =>
    arrowInTable(axisOf(direction), signOf(direction)),
  ),
  selectCells: step({ direction: ARROWS }, (_, { direction }) =>
    shiftArrowInTable(axisOf(direction), signOf(direction)),
  ),
} satisfies Record<string, StepEntry>;

export type RuleEntry = {
  params: Params;
  make: (match: RegExp, params: never, context: Context) => Omit<InputRule, "name">;
};

// In a rule, attributes and values are read from each match.
type FromMatch<T> = (match: RegExpExecArray) => T;
type GivenRule<P extends Params> = {
  [K in keyof Given<P>]: Given<P>[K] extends Attributes | undefined
    ? Given<P>[K] extends NodeType | MarkType | undefined
      ? Given<P>[K]
      : FromMatch<Attributes>
    : Given<P>[K];
};

function rule<const P extends Params>(
  params: P,
  make: (match: RegExp, params: GivenRule<P>, context: Context) => Omit<InputRule, "name">,
): RuleEntry {
  return { params, make: make as unknown as RuleEntry["make"] };
}

export const RULES = {
  textblock: rule({ node: "node", "attributes?": "attributes" }, (match, { node, attributes }) =>
    textblockTypeRule(match, node, attributes),
  ),
  // `continues`: joined to a list before it only when the number typed is the next one.
  wrap: rule(
    { node: "node", "attributes?": "attributes", "continues?": "attribute" },
    (match, { node, attributes, continues }) =>
      wrappingRule(
        match,
        node,
        attributes,
        continues === undefined || !attributes
          ? undefined
          : (found, before) =>
              before.childCount + Number(before.attrs[continues] ?? 1) ===
              attributes(found)[continues],
      ),
  ),
  mark: rule({ mark: "mark" }, (match, { mark }) => markRule(match, mark)),
  replace: rule(
    {
      node: "node",
      "attributes?": "attributes",
      "range?": "integer",
      "text?": "integer",
      "reference?": "integer",
    },
    (match, { node, ...given }) => replaceRule(match, node, given),
  ),
  replaceBlock: rule({ node: "node", reference: "integer" }, (match, given, { names }) =>
    replaceBlockRule(match, given.node, given.reference, names),
  ),
  // The block typed in becomes the node put before it.
  rule: rule({ node: "node" }, (match, { node }) => ruleBlock(match, node)),
  convert: rule(
    { node: "node", from: "node", "attributes?": "attributes" },
    (match, { node, from, attributes }) => convertRule(match, node, from, attributes),
  ),
  link: rule({ mark: "mark", "not?": "mark" }, (match, { mark, not }) =>
    linkRule(match, mark, not),
  ),
  autolink: rule({ mark: "mark", "not?": "mark" }, (match, { mark, not }) =>
    autolinkRule(match, mark, not),
  ),
} satisfies Record<string, RuleEntry>;

export type EventEntry = {
  params: Params;
  make: (names: Names, params: never) => (context: EventContext) => Command;
};

function event<const P extends Params>(
  params: P,
  make: (names: Names, params: Given<P>) => (context: EventContext) => Command,
): EventEntry {
  return { params, make: make as EventEntry["make"] };
}

const foldTo =
  (names: Names, { node, pos }: EventContext, open: boolean): Command =>
  (state, dispatch) => {
    const { attribute } = names.foldOf(node)!;
    const value = names.foldValue(node.type.name, open, node);
    const tr = state.tr.setNodeAttribute(pos, attribute, value);
    dispatch?.(open ? tr : caretOutOf(tr, pos));
    return true;
  };

export const EVENTS = {
  toggleAttribute: event(
    { attribute: "attribute" },
    (_, { attribute }) =>
      ({ node, pos }) =>
      (state, dispatch) => {
        dispatch?.(state.tr.setNodeAttribute(pos, attribute, node.attrs[attribute] !== true));
        return true;
      },
  ),
  toggleFold: event({}, (names) => (context) => {
    const { node } = context;
    return names.isFoldable(node) ? foldTo(names, context, names.isClosed(node)) : () => false;
  }),
  unfold: event({}, (names) => (context) => foldTo(names, context, true)),
  editCell: event(
    {},
    () =>
      ({ node, pos, payload }) =>
        editCell(node, pos, payload),
  ),
} satisfies Record<string, EventEntry>;

const imageView = (src: string, alt: string): ViewNode => ({
  kind: "image",
  src,
  ...(alt ? { alt } : {}),
});

export const VIEWS: Record<string, (node: PMNode) => ViewNode> = {
  // The component "table" with its cells' text; as text, a line a row.
  table: (node) => {
    const rows: string[][] = [];
    node.forEach((row) => {
      const cells: string[] = [];
      row.forEach((cell) => cells.push(cellText(cell)));
      rows.push(cells);
    });
    const text = rows
      .map((row) => row.map((cell) => cell.replaceAll("\n", " ")).join(" | "))
      .join("\n");
    return {
      kind: "component",
      name: "table",
      props: { rows },
      fallback: { kind: "text", text, style: "mono" },
    };
  },
  // `src` as the page has it: the adapter finds the file an embed names. Anything but an image is
  // the component "embed".
  fileEmbed: (node) => {
    const { target, alias } = referenced(node);
    if (isImageTarget(target)) return imageView(target, imageText(alias, 0));
    return {
      kind: "component",
      name: "embed",
      props: node.attrs,
      fallback: { kind: "pill", text: target, tone: "link" },
    };
  },
};

export const ALWAYS: Record<string, (context: Context) => Plugin | null> = {
  trailingParagraph: ({ names, schema }) => trailingParagraph(names, schema),
  caretOutOfFolds: ({ names }) => caretOutOfFolds(names),
  pendingPages: () => pendingPages(),
  unusedLineBelow: ({ names }) => unusedLineBelow(names),
};

export type Clip = Parameters<typeof pasteIntoTable>[1];

export const PASTE: Record<
  string,
  (state: EditorState, clip: Clip, names: Names) => Transaction | null
> = {
  cells: pasteIntoTable,
  headingIntoLine: (state, { fragment }, names) =>
    fragment && headingIntoLine(names, state, fragment),
  linkOverSelection: (state, { text, fragment }, names) => {
    const link = names.mark(state.schema, "link");
    return link ? linkOverSelection(link, state, text, fragment) : null;
  },
  markWritten: (state, clip, names) => pasteAndMark(names, state, clip),
};
