import type { PlumeEdit } from "./plume";

type Mutant = [name: string, edit: PlumeEdit];
const edit = (name: string, file: string, find: string, replace: string): Mutant => [
  name,
  { file, find, replace },
];

// Bugs a port of Plume could have, one per copy of its engine. Those in `loading` show in what a
// definition's loader says, the others in the work of `generate-intents.ts`.
export const loading: Mutant[] = [
  edit(
    "loader: a pattern need not end in $",
    "definition/load.ts",
    'if (!given.match.endsWith("$"))',
    "if (false)",
  ),
  edit(
    "loader: an optional parameter is needed",
    "definition/load.ts",
    "if (!optional) this.issue(at",
    "this.issue(at",
  ),
  edit(
    "loader: a key may be bound twice",
    "definition/load.ts",
    "if (bound.has(`${board} ${key}`))",
    "if (false)",
  ),
  edit(
    "loader: any mark is known",
    "definition/load.ts",
    "if (!has(this.schema.marks, name))",
    "if (false)",
  ),
  edit(
    "loader: any command may be tracked",
    "definition/load.ts",
    "if (!has(chains, name))",
    "if (false)",
  ),
];

export const working: { [step: string]: Mutant[] } = {
  text: [
    edit(
      "patch: equal text at the end is sent again",
      "patch.ts",
      "while (oldEnd > start && end > start && old.charCodeAt(oldEnd - 1) === text.charCodeAt(end - 1)) {",
      "while (false) {",
    ),
    edit(
      "patch: a block the view cannot know is not sent whole",
      "patch.ts",
      'if (stale) return { type: "update", block, whole: true };',
      "",
    ),
    edit(
      "patch: other containers are not looked at",
      "patch.ts",
      "if (a.containers[index] !== b.containers[index]) return false;",
      "",
    ),
    edit(
      "model: a point after an atom is before it",
      "model.ts",
      "return point.offset > 0 ? before + keyed.node.nodeSize : before;",
      "return before;",
    ),
    edit(
      "model: units after an inline node with content are not counted",
      "model.ts",
      "return before + 1 + sizeOfUnits(keyed.node, point.offset);",
      "return before + 1 + point.offset;",
    ),
    edit(
      "model: an unchanged end gets new keys",
      "model.ts",
      "while (oldEnd > start && newEnd > start && old[oldEnd - 1]!.node === nodes[newEnd - 1]) {",
      "while (false) {",
    ),
    edit(
      "model: changed nodes at the end are not paired",
      "model.ts",
      "while (oldTail > from && newTail > from && this.pairs(old[oldTail - 1]!, nodes[newTail - 1]!)) {",
      "while (false) {",
    ),
  ],
  session: [
    edit(
      "session: a stale revision goes on",
      "session.ts",
      "if (intent.rev !== undefined && intent.rev !== this.rev) this.lost = true;",
      "",
    ),
    edit(
      "session: an edit of an unknown block is only declined",
      "session.ts",
      "if (a === null || b === null) return this.lose();",
      "if (a === null || b === null) return false;",
    ),
    edit(
      "session: a reader may change the document",
      "session.ts",
      "if (tr === this.outside) return true;",
      "return true;",
    ),
    edit(
      "session: Backspace does not take a rule back",
      "session.ts",
      'return (name === "Backspace" && this.undoRule()) || this.key(intent.key);',
      "return this.key(intent.key);",
    ),
    edit(
      "session: typing over the whole page types at its start",
      "session.ts",
      "if (this.state.selection instanceof AllSelection && !intent.applied) {",
      "if (false) {",
    ),
    edit(
      "changes: nodes deleted between two that stay are not told",
      "changes.ts",
      "if (kept > matched + 1 || pending.length) {",
      "if (pending.length) {",
    ),
    edit(
      "format: the end of the selection is not looked at",
      "format.ts",
      "if (!selection.empty) around(selection.$to, context);",
      "",
    ),
    edit(
      "pages: a page asked for twice",
      "commands/pages.ts",
      'if (pending(state).some((page) => page.kind === "line" && page.start === start)) return true;',
      "",
    ),
  ],
  rules: [
    edit("rules: run with a selection", "input-rules.ts", "if (!selection.empty) return null;", ""),
    edit(
      "rules: the mark goes on after its text",
      "input-rules.ts",
      ".addMark(from, from + inner.length, type.create())\n        .removeStoredMark(type);",
      ".addMark(from, from + inner.length, type.create());",
    ),
    edit(
      "rules: a link over a link",
      "input-rules.ts",
      "if (to > end || state.doc.rangeHasMark(from, to, link)) return null;",
      "",
    ),
    edit(
      "rules: a wrapping that does not fit",
      "input-rules.ts",
      "if (!range || !wrapping) return null;",
      "if (!range || !wrapping || wrapping.length > 1) return null;",
    ),
  ],
  commands: [
    edit(
      "values: a number is not held to its least and most",
      "definition/values.ts",
      "return Math.min(given.max ?? Infinity, Math.max(given.min ?? -Infinity, number));",
      "return number;",
    ),
    edit(
      "blocks: a line of one is selected backwards",
      "block-selection.ts",
      "return backward ? new BlockSelection(doc, last, from) : new BlockSelection(doc, from, last);",
      "return new BlockSelection(doc, from, last);",
    ),
    edit(
      "wrap: does not join the wrapper above",
      "commands/blocks.ts",
      "if (made && tr.doc.resolve(made.pos).nodeBefore?.type === type && canJoin(tr.doc, made.pos)) {",
      "if (false) {",
    ),
    edit(
      "turn into: leaves the list after it apart",
      "commands/turn-into.ts",
      "if (after && lastNew && names.isList(after) && after.type === lastNew.type) {",
      "if (false) {",
    ),
    edit(
      "turn into: any targets go",
      "commands/turn-into.ts",
      "if (targets.length === 0 || !targets.every((node) => canTurnInto(names, node))) return null;",
      "if (targets.length === 0) return null;",
    ),
    edit(
      "quote: Backspace joins what is no line at its end",
      "commands/keys.ts",
      'if (!names.is(previous, "quote") || !previous.lastChild?.isTextblock) return false;',
      'if (!names.is(previous, "quote")) return false;',
    ),
    edit(
      "code: Return leaves it at once",
      "commands/keys.ts",
      'if (!$from.parent.textContent.endsWith("\\n\\n")) return false;',
      "",
    ),
    edit(
      "paste: a heading stays one inside a line",
      "commands/paste.ts",
      "if (!inLine(names, $from) || !$to.sameParent($from)) return null;",
      "if ($to.sameParent($from)) return null;",
    ),
    edit(
      "insert table: the caret's line may have none",
      "commands/insert.ts",
      "!takesBlock(state.selection.$from, table)) return false;",
      "false) return false;",
    ),
  ],
  folds: [
    edit(
      "folds: the caret goes into a closed one",
      "commands/folds.ts",
      "if (names.isClosed(node)) {",
      "if (false) {",
    ),
    edit(
      "folds: an emptied line stays",
      "commands/folds.ts",
      "if (block.content.size === 0) tr.delete(start, start + block.nodeSize);",
      "",
    ),
    edit(
      "folds: one opened for the caret is closed in the document",
      "session.ts",
      'if (intent.name === "toggle" && this.model.closeForCaret(intent.key)) return true;',
      "",
    ),
    edit(
      "folds: one made around the caret hides it",
      "session.ts",
      'if (!known) model.reveal(selection.head, "caret");',
      "",
    ),
  ],
  decorations: [
    edit(
      "decorations: a deletion before a range takes from it",
      "decorations.ts",
      "if (deleted < from) return deleted;",
      "",
    ),
    edit(
      "decorations: an emptied range stays",
      "decorations.ts",
      "if (from >= to) {",
      "if (from > to) {",
    ),
    edit(
      "find: goes past the last match",
      "find.ts",
      "this.matches[(this.current + direction + length) % length]!",
      "this.matches[Math.min(this.current + direction + length, length - 1)]!",
    ),
    edit(
      "find: a match that stays gets a new id",
      "find.ts",
      "match.id = ids.get(`${match.from} ${match.to}`) ?? match.id;",
      "match.id = match.id;",
    ),
    edit(
      "find: matches after a change keep their old places",
      "find.ts",
      "      match.to += shift;\n",
      "",
    ),
    edit(
      "quote: spaces are not squeezed",
      "quote.ts",
      'if (space && out.endsWith(" ")) continue;',
      "",
    ),
    edit(
      "quote: what follows is not weighed",
      "quote.ts",
      "while (right < after.length && hay.text[end + right] === after[right]) right++;",
      "",
    ),
  ],
  grids: [
    edit(
      "grid: a span is always one",
      "grid.ts",
      "return Number.isInteger(value) && value > 0 ? value : 1;",
      "return 1;",
    ),
    edit(
      "grid: Tab in the last cell makes no row",
      "grid.ts",
      "if (goToCell(1)(state, dispatch)) return true;",
      "return goToCell(1)(state, dispatch);",
    ),
    edit(
      "grid: cells of two tables",
      "grid.ts",
      "if (other >= $cell.before(-1) && other <= $cell.after(-1)) return null;",
      "",
    ),
    edit(
      "grid: open cells are pasted as they are",
      "grid.ts",
      "if (left || right) cells = fitSlice(row, new Slice(cells, left, right)).content;",
      "",
    ),
    edit(
      "grid: arrows leave a cell with a selection",
      "grid.ts",
      'if (axis === "horiz" || !selection.empty) return false;',
      'if (axis === "horiz") return false;',
    ),
  ],
};
