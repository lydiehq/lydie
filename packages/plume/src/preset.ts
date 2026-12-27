import {
  chainCommands,
  createParagraphNear,
  deleteSelection,
  exitCode,
  joinBackward,
  joinForward,
  lift,
  liftEmptyBlock,
  newlineInCode,
  selectAll,
  selectNodeBackward,
  selectNodeForward,
  setBlockType,
  splitBlock,
  toggleMark,
  wrapIn,
} from "prosemirror-commands";
import { redo, undo } from "prosemirror-history";
import { Fragment } from "prosemirror-model";
import type { Attrs, MarkType, Node as PMNode, NodeType, Schema } from "prosemirror-model";
import { liftListItem, sinkListItem, splitListItem, wrapInList } from "prosemirror-schema-list";
import { NodeSelection, Selection, TextSelection } from "prosemirror-state";
import type { Command, EditorState, Transaction } from "prosemirror-state";

import { blockKeys, selectBlock } from "./block-selection";
import { orAfterClearing } from "./clear-nodes";
import type { BlockDefinition, Token } from "./define";
import { everyChild, gridTables } from "./grid";
import { markRule, textblockTypeRule, wrappingRule } from "./input-rules";
import type { InputRule } from "./input-rules";
import type { CommandFactory, Preset } from "./session";

const never: Command = () => false;

const onBlocks = blockKeys();

// TipTap's keepMarks on Return: the new line types with the marks the caret had, but a link's
// (its `keepOnSplit: false`), which the web's schema makes inclusive and Markdown's does not.
function keepingMarks(command: Command): Command {
  return (state, dispatch, view) => {
    const { storedMarks, selection } = state;
    const marks = storedMarks ?? (selection.$to.parentOffset ? selection.$from.marks() : null);
    if (!marks || !dispatch) return command(state, dispatch, view);
    const kept = marks.filter(
      (mark) => mark.type.name !== "link" && mark.type.spec.inclusive !== false,
    );
    return command(state, (tr) => dispatch(tr.ensureMarks(kept)), view);
  };
}

// TipTap's deleteCurrentNode, in its Delete: an empty block goes as a whole.
const deleteCurrentNode: Command = (state, dispatch) => {
  const { $anchor } = state.selection;
  const current = $anchor.parent;
  if (current.content.size > 0) return false;
  for (let depth = $anchor.depth; depth > 0; depth--) {
    if ($anchor.node(depth).type !== current.type) continue;
    dispatch?.(state.tr.delete($anchor.before(depth), $anchor.after(depth)));
    return true;
  }
  return false;
};

export type PresetOptions = {
  // Whether keys are an Apple keyboard's: some shortcuts are bound only off one.
  mac?: boolean;
  // How tables reach the view: one object whose cells change through the event `editCell`
  // (the default), or a grid of cell containers whose paragraphs are blocks like any other,
  // for adapters that draw one.
  tables?: "object" | "grid";
};

// Blocks, keys, commands and input rules for the node and mark names TipTap's StarterKit
// uses. Names the schema lacks are left out.
export function standardPreset(schema: Schema, options: PresetOptions = {}): Preset {
  const n = schema.nodes;
  const m = schema.marks;
  const lists = [n.bulletList, n.orderedList, n.taskList].filter((type) => type !== undefined);
  const items = [n.listItem, n.taskItem].filter((type) => type !== undefined);

  const blocks: Record<string, BlockDefinition> = {
    heading: { tier: "text", placeholder: (node) => `Heading ${String(node.attrs.level)}` },
    bulletList: { tier: "container", style: () => ({ indent: 1 }) },
    orderedList: { tier: "container", style: () => ({ indent: 1 }) },
    taskList: { tier: "container", style: () => ({ indent: 1 }) },
    listItem: {
      tier: "container",
      style: (_node, { parent, index }) => ({
        marker:
          parent.type === n.orderedList
            ? { kind: "number", value: Number(parent.attrs.start ?? 1) + index }
            : { kind: "bullet" },
      }),
    },
    taskItem: {
      tier: "container",
      style: (node) => ({ marker: { kind: "checkbox", checked: node.attrs.checked === true } }),
      on: {
        toggle:
          ({ node, pos }) =>
          (state, dispatch) => {
            dispatch?.(state.tr.setNodeAttribute(pos, "checked", node.attrs.checked !== true));
            return true;
          },
      },
    },
    blockquote: { tier: "container", style: () => ({ bar: true }) },
    horizontalRule: { tier: "atom", view: () => ({ kind: "rule" }), label: () => "Divider" },
    image: {
      tier: "atom",
      view: (node) => ({
        kind: "image",
        src: String(node.attrs.src ?? ""),
        ...(node.attrs.alt ? { alt: String(node.attrs.alt) } : {}),
      }),
      label: (node) => String(node.attrs.alt || "Image"),
    },
    table: {
      tier: "atom",
      view: (node) => {
        const rows: string[][] = [];
        node.forEach((row) => {
          const cells: string[] = [];
          row.forEach((cell) => cells.push(cellText(cell)));
          rows.push(cells);
        });
        return {
          kind: "component",
          name: "table",
          props: { rows },
          fallback: {
            kind: "text",
            text: rows
              .map((row) => row.map((text) => text.replaceAll("\n", " ")).join(" | "))
              .join("\n"),
            style: "mono",
          },
        };
      },
      label: () => "Table",
      // A cell edited on its own (the phone's cell sheet): its content becomes `text`, plain, in
      // one transaction. The table stays an object, so this is how its cells change. Refused for
      // a cell that holds more than paragraphs (an image, a list): text would replace them.
      on: { editCell: ({ node, pos, payload }) => editCell(node, pos, payload) },
    },
  };

  const first = (...commands: (Command | false | undefined)[]) =>
    chainCommands(...commands.filter((command): command is Command => !!command));
  const mark = (name: string): Command => {
    const type = m[name];
    if (!type) return never;
    // TipTap's toggle: a selection only partly marked gets the mark all over, spaces included.
    const toggle = toggleMark(type, null, { removeWhenPresent: false, includeWhitespace: true });
    return checkedLocally(toggle, (state) => markApplies(state, type));
  };
  const block = (type: NodeType | undefined, attrs?: Record<string, unknown>): Command =>
    type
      ? checkedLocally(setBlockType(type, attrs), (state) => blockTypeApplies(state, type, attrs))
      : never;

  const lineBreak: Command = (state, dispatch) => {
    if (!n.hardBreak || state.selection.$from.parent.type.spec.code) return false;
    dispatch?.(state.tr.replaceSelectionWith(n.hardBreak.create()));
    return true;
  };

  const toggleList =
    (list: NodeType | undefined, item: NodeType | undefined): Command =>
    (state, dispatch) => {
      if (!list || !item) return false;
      const { $from, anchor, head } = state.selection;
      for (let depth = $from.depth; depth > 0; depth--) {
        const node = $from.node(depth);
        if (!lists.includes(node.type)) continue;
        if (node.type === list) return liftListItem(item)(state, dispatch);
        if (!dispatch) return true;
        const children: ReturnType<NodeType["create"]>[] = [];
        node.forEach((child) => children.push(item.create(null, child.content)));
        const pos = $from.before(depth);
        const tr = state.tr.replaceWith(pos, pos + node.nodeSize, list.create(null, children));
        // The new list has the same shape, so every position inside it still holds.
        dispatch(tr.setSelection(TextSelection.create(tr.doc, anchor, head)));
        return true;
      }
      return orAfterClearing(wrapInList(list))(state, dispatch);
    };

  const toggleWrap =
    (type: NodeType | undefined): Command =>
    (state, dispatch) => {
      if (!type) return false;
      const { $from } = state.selection;
      for (let depth = $from.depth; depth > 0; depth--) {
        if ($from.node(depth).type === type) return lift(state, dispatch);
      }
      return wrapIn(type)(state, dispatch);
    };

  // TipTap's setNode: the block's own attributes, then those given; out of its wrappers first
  // where the type cannot be set inside them (a heading in a list item).
  const setNode =
    (type: NodeType | undefined, attrs?: Record<string, unknown>): Command =>
    (state, dispatch) => {
      if (!type) return false;
      const { $anchor, $head } = state.selection;
      const own = $anchor.sameParent($head) ? $anchor.parent.attrs : {};
      return orAfterClearing(setBlockType(type, { ...own, ...attrs }))(state, dispatch);
    };

  const toggleBlock =
    (type: NodeType | undefined, attrs?: Record<string, unknown>): Command =>
    (state, dispatch) => {
      const parent = state.selection.$from.parent;
      const active = type && parent.type === type && (!attrs || sameAttrs(parent.attrs, attrs));
      return block(active ? n.paragraph : type, active ? undefined : attrs)(state, dispatch);
    };

  // TipTap's setHorizontalRule: the caret goes into the block after the rule, or a new line
  // made there when there is none.
  const insertRule: Command = (state, dispatch) => {
    if (!n.horizontalRule) return false;
    if (!dispatch) return true;
    const { selection } = state;
    const rule = n.horizontalRule.create();
    const tr =
      selection instanceof NodeSelection
        ? state.tr.insert(selection.$to.pos, rule)
        : state.tr.replaceSelectionWith(rule);
    dispatch(caretAfterBlock(tr));
    return true;
  };

  // TipTap's insertTable: a header row when asked, and the caret in the first cell.
  const insertTable =
    (args: unknown): Command =>
    (state, dispatch) => {
      const given = (args ?? {}) as Record<string, unknown>;
      const count = (value: unknown, fallback: number) =>
        Number.isInteger(value) && (value as number) > 0 ? (value as number) : fallback;
      const rows = count(given.rows, 3);
      const columns = count(given.columns ?? given.cols, 3);
      const header = (given.header ?? given.withHeaderRow) !== false;
      const { table, tableRow, tableCell, tableHeader } = n;
      if (!table || !tableRow || !tableCell) return false;
      const line = (type: NodeType) =>
        tableRow.createChecked(
          null,
          Array.from({ length: columns }, () => type.createAndFill()!),
        );
      const lines = Array.from({ length: rows }, (_, index) =>
        line(header && index === 0 && tableHeader ? tableHeader : tableCell),
      );
      if (dispatch) {
        const offset = state.selection.from + 1;
        const tr = state.tr.replaceSelectionWith(table.createChecked(null, lines));
        dispatch(tr.setSelection(TextSelection.near(tr.doc.resolve(offset))));
      }
      return true;
    };

  const insertImage =
    (args: unknown): Command =>
    (state, dispatch) => {
      const { src, alt, title } = (args ?? {}) as Record<string, unknown>;
      if (!n.image || typeof src !== "string" || !src) return false;
      const image = n.image.create({
        src,
        alt: typeof alt === "string" ? alt : null,
        title: typeof title === "string" ? title : null,
      });
      dispatch?.(state.tr.replaceSelectionWith(image));
      return true;
    };

  const sink = first(...items.map((item) => sinkListItem(item)));
  const raise = first(...items.map((item) => liftListItem(item)));
  const language = (args: unknown) => {
    const value = (args as { language?: unknown } | undefined)?.language;
    return typeof value === "string" ? { language: value } : undefined;
  };
  const level = (args: unknown) => {
    const value = Number((args as { level?: unknown } | undefined)?.level ?? 1);
    return { level: Math.min(6, Math.max(1, Math.trunc(value) || 1)) };
  };

  const commands: Record<string, CommandFactory> = {
    bold: () => mark("bold"),
    italic: () => mark("italic"),
    strike: () => mark("strike"),
    code: () => mark("code"),
    highlight: () => mark("highlight"),
    link: (args) => {
      const href = (args as { href?: unknown } | undefined)?.href;
      if (!m.link) return never;
      return (state, dispatch) => {
        const { from, to, empty } = state.selection;
        if (empty) return false;
        const tr = state.tr.removeMark(from, to, m.link);
        if (typeof href === "string" && href) tr.addMark(from, to, m.link!.create({ href }));
        else if (!state.doc.rangeHasMark(from, to, m.link!)) return false;
        dispatch?.(tr);
        return true;
      };
    },
    paragraph: () => block(n.paragraph),
    heading: (args) => toggleBlock(n.heading, level(args)),
    codeBlock: () => toggleBlock(n.codeBlock),
    // The `/` menu's: these set the block type, where the keys toggle it.
    setParagraph: () => setNode(n.paragraph),
    setHeading: (args) => setNode(n.heading, level(args)),
    setCodeBlock: (args) => setNode(n.codeBlock, language(args)),
    insertTable,
    insertImage,
    bulletList: () => toggleList(n.bulletList, n.listItem),
    orderedList: () => toggleList(n.orderedList, n.listItem),
    taskList: () => toggleList(n.taskList, n.taskItem),
    blockquote: () => toggleWrap(n.blockquote),
    horizontalRule: () => insertRule,
    indent: () => sink,
    outdent: () => raise,
    undo: () => undo,
    redo: () => redo,
    selectAll: () => selectAll,
  };

  const keymap: Record<string, Command> = {
    Escape: selectBlock,
    "Shift-ArrowUp": onBlocks.extend("up"),
    "Shift-ArrowDown": onBlocks.extend("down"),
    ArrowUp: onBlocks.move("up"),
    ArrowDown: onBlocks.move("down"),
    Enter: first(
      onBlocks.enter,
      newlineInCode,
      n.listItem && keepingMarks(splitListItem(n.listItem)),
      n.taskItem && keepingMarks(splitListItem(n.taskItem, { checked: false })),
      createParagraphNear,
      liftEmptyBlock,
      keepingMarks(splitBlock),
    ),
    // TipTap's hard break leaves a code block first.
    "Shift-Enter": first(exitCode, lineBreak),
    Backspace: first(onBlocks.remove, deleteSelection, joinBackward, selectNodeBackward),
    Delete: first(
      onBlocks.remove,
      deleteSelection,
      deleteCurrentNode,
      joinForward,
      selectNodeForward,
    ),
    Tab: sink,
    "Shift-Tab": raise,
    "Mod-b": mark("bold"),
    "Mod-i": mark("italic"),
    "Mod-Shift-s": mark("strike"),
    "Mod-e": mark("code"),
    "Mod-Shift-h": mark("highlight"),
    "Mod-z": undo,
    "Mod-Shift-z": redo,
    "Mod-y": redo,
    "Mod-a": selectAll,
    "Mod-Alt-0": block(n.paragraph),
    "Mod-Shift-7": toggleList(n.orderedList, n.listItem),
    "Mod-Shift-8": toggleList(n.bulletList, n.listItem),
    "Mod-Shift-9": toggleList(n.taskList, n.taskItem),
    "Mod-Shift-b": toggleWrap(n.blockquote),
    "Mod-Alt-c": toggleBlock(n.codeBlock),
  };
  for (let heading = 1; heading <= 6; heading++) {
    keymap[`Mod-Alt-${heading}`] = toggleBlock(n.heading, { level: heading });
  }

  const inputRules: InputRule[] = [];
  const add = (name: string, rule: InputRule) => inputRules.push({ ...rule, name });
  if (n.heading) {
    add(
      "heading",
      textblockTypeRule(/^(#{1,6})\s$/, n.heading, (match) => ({ level: match[1]!.length })),
    );
  }
  if (n.taskList) add("taskList", wrappingRule(/^\s*\[[ x]?\]\s$/, n.taskList));
  if (n.bulletList) add("bulletList", wrappingRule(/^\s*[-+*]\s$/, n.bulletList));
  if (n.orderedList) {
    add(
      "orderedList",
      wrappingRule(
        /^(\d+)\.\s$/,
        n.orderedList,
        (match) => ({ start: Number(match[1]) }),
        (match, before) => before.childCount + Number(before.attrs.start ?? 1) === Number(match[1]),
      ),
    );
  }
  if (n.blockquote) add("blockquote", wrappingRule(/^\s*>\s$/, n.blockquote));
  if (n.codeBlock) {
    add(
      "codeBlock",
      textblockTypeRule(/^```([a-z0-9+#-]*)\s$/i, n.codeBlock, (match) => ({
        language: match[1] || null,
      })),
    );
  }
  if (m.bold) add("bold", markRule(/(?:^|\s)(\*\*([^*\s][^*]*)\*\*)$/, m.bold));
  if (m.italic) add("italic", markRule(/(?:^|[^*])(\*([^*\s][^*]*)\*)$/, m.italic));
  if (m.strike) add("strike", markRule(/(?:^|\s)(~~([^~\s][^~]*)~~)$/, m.strike));
  if (m.highlight) add("highlight", markRule(/(?:^|\s)(==([^=\s][^=]*)==)$/, m.highlight));
  if (m.code) add("code", markRule(/(?:^|[^`])(`([^`]+)`)$/, m.code));

  const preset: Preset = {
    definitions: { blocks, lineBreak: "hardBreak" },
    keymap,
    commands,
    track: [
      "bold",
      "italic",
      "strike",
      "code",
      "highlight",
      "bulletList",
      "orderedList",
      "taskList",
      "blockquote",
      "codeBlock",
      "indent",
      "outdent",
    ],
    inputRules,
  };
  return options.tables === "grid" && n.table ? gridTables(preset) : preset;
}

function sameAttrs(attrs: Record<string, unknown>, wanted: Record<string, unknown>) {
  for (const name in wanted) if (attrs[name] !== wanted[name]) return false;
  return true;
}

// ProseMirror's mark and block-type checks walk the document's top level from the start
// (`nodesBetween`), and resolve the position before the block afresh. For a selection inside
// one textblock the answer follows from the selection alone; `check` gives it, or null when it
// cannot. Running the command is ProseMirror's.
function checkedLocally(command: Command, check: (state: EditorState) => boolean | null): Command {
  return (state, dispatch, view) => {
    if (!dispatch) {
      const answer = check(state);
      if (answer !== null) return answer;
    }
    return command(state, dispatch, view);
  };
}

function inOneTextblock(state: EditorState) {
  const { $from, $to } = state.selection;
  return (
    state.selection.ranges.length === 1 &&
    $from.depth > 0 &&
    $from.parent.isTextblock &&
    $from.sameParent($to)
  );
}

// The preset with its code blocks coloured: `highlight` gives the tokens of a text in a language
// (null when the block names none). An app brings its own grammars.
export function highlightCode(
  preset: Preset,
  highlight: (text: string, language: string | null) => readonly Token[],
): Preset {
  const codeBlock: BlockDefinition = {
    tier: "text",
    tokens: (node) => highlight(node.textContent, (node.attrs.language as string | null) ?? null),
  };
  const { definitions } = preset;
  return {
    ...preset,
    definitions: { ...definitions, blocks: { ...definitions.blocks, codeBlock } },
  };
}

// The caret after the block the last step put in, in the block that follows or in a new line.
export function caretAfterBlock(tr: Transaction): Transaction {
  // Right after what went in, as TipTap's insertContent leaves the selection.
  let end = tr.doc.content.size;
  tr.steps[tr.steps.length - 1]!.getMap().forEach((_from, _to, _newFrom, newTo) => (end = newTo));
  const { $to } = Selection.near(tr.doc.resolve(end), -1);
  const after = $to.nodeAfter;
  if ($to.parent.isTextblock) return tr.setSelection(TextSelection.create(tr.doc, $to.pos));
  if (after?.isTextblock) return tr.setSelection(TextSelection.create(tr.doc, $to.pos + 1));
  if (after) return tr.setSelection(NodeSelection.create(tr.doc, $to.pos));
  const line = $to.parent.type.contentMatch.defaultType?.create();
  if (!line) return tr;
  return tr.insert($to.pos, line).setSelection(TextSelection.create(tr.doc, $to.pos + 1));
}

// prosemirror-commands' `markApplies`, as `toggleMark` calls it.
function markApplies(state: EditorState, type: MarkType): boolean | null {
  const { selection } = state;
  if (selection.empty && !(selection as TextSelection).$cursor) return false;
  if (!inOneTextblock(state)) return null;
  const { $from, $to } = selection;
  if ($from.parent.type.allowsMarkType(type)) return true;
  let can = false;
  $from.parent.nodesBetween($from.parentOffset, $to.parentOffset, (node) => {
    if (can) return false;
    can = node.inlineContent && node.type.allowsMarkType(type);
  });
  return can;
}

// prosemirror-commands' `setBlockType` check.
function blockTypeApplies(state: EditorState, type: NodeType, attrs?: Attrs): boolean | null {
  if (!inOneTextblock(state)) return null;
  const { $from } = state.selection;
  const node = $from.parent;
  if (node.hasMarkup(type, attrs)) return false;
  if (node.type === type) return true;
  const index = $from.index($from.depth - 1);
  return $from.node($from.depth - 1).canReplaceWith(index, index + 1, type);
}

// A cell's text as `editCell` takes it back: a line for each paragraph and line break.
function cellText(cell: PMNode): string {
  return cell.textBetween(0, cell.content.size, "\n", (leaf) =>
    leaf.type.name === "hardBreak" ? "\n" : "",
  );
}

// The cell at `row` and `column` of the table at `pos`, holding `text` as its content allows:
// inline content or one paragraph, with hard breaks between lines, or a paragraph a line where
// the cell had several.
function editCell(table: PMNode, pos: number, payload: unknown): Command {
  return (state, dispatch) => {
    const { row, column, text } = (payload ?? {}) as {
      row?: unknown;
      column?: unknown;
      text?: unknown;
    };
    if (!Number.isInteger(row) || !Number.isInteger(column) || typeof text !== "string")
      return false;
    const line = table.maybeChild(row as number);
    const cell = line?.maybeChild(column as number);
    if (!line || !cell) return false;
    let at = pos + 1;
    for (let index = 0; index < (row as number); index++) at += table.child(index).nodeSize;
    at += 1;
    for (let index = 0; index < (column as number); index++) at += line.child(index).nodeSize;
    const { schema } = state;
    const lines = text.replace(/\r\n?/g, "\n").split("\n");
    const inline: PMNode[] = [];
    lines.forEach((part, index) => {
      if (index > 0) inline.push(schema.nodes.hardBreak?.create() ?? schema.text(" "));
      if (part) inline.push(schema.text(part));
    });
    let content: Fragment;
    if (cell.type.inlineContent) {
      content = Fragment.from(inline);
    } else {
      const block = cell.type.contentMatch.defaultType;
      if (!block?.isTextblock || !everyChild(cell, (child) => child.type === block)) return false;
      content =
        cell.childCount > 1
          ? Fragment.from(lines.map((line) => block.create(null, line ? schema.text(line) : null)))
          : Fragment.from(block.create(null, inline));
    }
    if (!cell.type.validContent(content)) return false;
    dispatch?.(state.tr.replaceWith(at + 1, at + cell.nodeSize - 1, content));
    return true;
  };
}
