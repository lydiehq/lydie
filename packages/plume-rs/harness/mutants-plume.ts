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

// Those in the reader and writer of the clipboard's HTML, which `html.ts` finds.
export const clipboard: Mutant[] = [
  edit(
    "html: each thing loose in a list is an item",
    "html/read.ts",
    "if (stray) items.at(-1)!.blocks.push(...blocks);\n      else",
    "",
  ),
  edit(
    "html: a table is open to its last cell",
    "html/read.ts",
    "node && !node.type.spec.isolating && !isTable(node)",
    "node",
  ),
  edit(
    "html: items without a list are lines",
    "html/read.ts",
    "withItemsInLists(withLists(parseHTMLTree(html)))",
    "withLists(parseHTMLTree(html))",
  ),
  edit(
    "html: a dropped element's end is looked for in a lower-case copy",
    "html/parse.ts",
    "const end = ending.exec(html)?.index ?? -1;",
    "const end = html.toLowerCase().indexOf(`</${name}`, at);",
  ),
  edit(
    "html: a quote anywhere in a tag is an attribute's",
    "html/parse.ts",
    "/=\\s*$/.test(html.slice(Math.max(from, at - 8), at))",
    "true",
  ),
  edit(
    "html: a paragraph does not close another",
    "html/parse.ts",
    'if (CLOSES_P.has(tag) && isOpen("p")) close("p", ["td", "th", "li", "blockquote", "div"]);',
    "",
  ),
  edit(
    "html: an item closes the one around its list",
    "html/parse.ts",
    'if (tag === "li") close("li", ["ul", "ol"]);',
    'if (tag === "li") close("li");',
  ),
  edit(
    "html: Windows-1252's numbers are control characters",
    "html/parse.ts",
    "if (code >= 0x80 && code < 0xa0) return WINDOWS[code - 0x80]!;",
    "",
  ),
  edit(
    "html: Word's levels only go deeper",
    "html/lists.ts",
    "while (open.length && open[open.length - 1]!.level > level) open.pop();",
    "",
  ),
  edit(
    "html: a letter in brackets is no number",
    "html/lists.ts",
    "/^\\(?(\\d+|[a-z]{1,5})[.)]/i",
    "/^(\\d+|[a-z]{1,5})[.)]/i",
  ),
  edit(
    "html: an open fold is read as closed",
    "html/own.ts",
    "if (text === open) return names.foldValue(node, true);",
    "if (text === open) return names.foldValue(node, false);",
  ),
  edit(
    "html: any number is a width",
    "html/own.ts",
    "return Number(text) > 0 ? Number(text) : null;",
    "return Number(text);",
  ),
  edit(
    "html: a space at the end of a block stays",
    "html/read.ts",
    '!open && last?.isText && last.text!.endsWith(" ")',
    "false",
  ),
  edit(
    "html: an empty line is a paragraph",
    "html/read.ts",
    "const content = this.empty ? [] : this.finish(open);",
    "const content = this.finish(open);",
  ),
  edit(
    "html: a light weight does not take bold off",
    "html/read.ts",
    'else if (light && element.tag === "span") remove("bold");',
    "",
  ),
  edit(
    "html: marks go on into a block's children",
    "html/read.ts",
    "{ ...inner, marks: context.marks }",
    "inner",
  ),
  edit(
    "html: a list beside its item is an item",
    "html/read.ts",
    "if (LISTS.has(child.tag) && items.length) {",
    "if (false) {",
  ),
  edit(
    "html: a script is a link",
    "html/read.ts",
    'if (href && safeHref(href)) add("link", { href });',
    'if (href) add("link", { href });',
  ),
  edit(
    "html: an emoji is a picture",
    "html/read.ts",
    'classes(element).includes("emoji")) return null;',
    "false) return null;",
  ),
  edit(
    "html: a cell's lines are lost but one",
    "html/read.ts",
    "const line = asOneLine(content, type.schema);",
    "const line = content.firstChild?.content ?? Fragment.empty;",
  ),
  edit("html: a quote is not escaped", "html/write.ts", '.replace(/"/g, "&quot;")', ""),
  edit(
    "html: marks open anew for every piece",
    "html/write.ts",
    "active[keep]!.eq(node.marks[keep]!)",
    "false",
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
      "session: typing over the whole page is typing in a line",
      "session.ts",
      "if (selected instanceof CellSelection || selected instanceof AllSelection) {",
      "if (selected instanceof CellSelection) {",
    ),
    edit(
      "changes: nodes deleted between two that stay are not told",
      "changes.ts",
      "if (kept > matched + 1 || pending.length) {",
      "if (pending.length) {",
    ),
    edit(
      "format: what is inside the selection is not looked at",
      "format.ts",
      "if (!selection.empty) context.push(selection.anchor, selection.head, state.doc);",
      "",
    ),
    edit(
      "pages: a page asked for twice",
      "commands/pages.ts",
      'if (pending(state).some((page) => page.kind === "line" && page.start === start)) return true;',
      "",
    ),
  ],
  // The faults this port found in Plume, put back.
  mended: [
    edit(
      "fragment: a node nobody knows goes with its content",
      "paste.ts",
      "if (!type || type === schema.topNodeType) return children;",
      "if (!type || type === schema.topNodeType) return [];",
    ),
    edit(
      "fragment: what has no place is lost",
      "paste.ts",
      "[type.create(attrs, made.content, marks), ...made.after]",
      "[type.create(attrs, made.content, marks)]",
    ),
    edit(
      "fragment: marks stay where they may not be",
      "paste.ts",
      "child.mark(type.allowedMarks(child.marks))",
      "child",
    ),
    edit(
      "fragment: an open start is as closed as another",
      "paste.ts",
      "openStart ? placesIn(type) : [type.contentMatch]",
      "[type.contentMatch]",
    ),
    edit(
      "fragment: every wrapper is one of its own",
      "paste.ts",
      "if (within && last?.type === within) {",
      "if (false) {",
    ),
    edit(
      "edit: what a view did to whole blocks is not put back",
      "session.ts",
      "if (selectsBlocks(selected)) {\n      if (intent.applied) this.resend(intent);",
      "if (selectsBlocks(selected)) {",
    ),
    edit(
      "composition: goes on where the caret left it",
      "session.ts",
      "if (!inside || !(selection instanceof TextSelection)) this.composing = null;",
      "",
    ),
    edit(
      "composition: none begins over whole blocks",
      "session.ts",
      "      this.apply(tr);\n      this.composeBefore(intent);",
      "      this.apply(tr);",
    ),
    edit(
      "split: nothing left to split throws",
      "commands/basics.ts",
      "if (!selection.empty && !(selection instanceof NodeSelection)) {",
      "if (false) {",
    ),
    edit(
      "positions: any whole number is one",
      "definition/registry.ts",
      "Number.isInteger(pos) && pos >= 0 && pos <= state.doc.content.size",
      "Number.isInteger(pos)",
    ),
    edit(
      "autolink: a step of its own",
      "input-rules.ts",
      "if (tr && rule.partOfTyping) return partOfTyping(tr);",
      "",
    ),
    edit("autolink: not on Return", "session.ts", "made && breaks && this.canEdit", "false"),
    edit(
      "autolink: the space is in the link",
      "input-rules.ts",
      "tr.removeMark(end - 1, end, link).removeStoredMark(link);",
      "void 0;",
    ),
    edit(
      "autolink: a word with more beside the address is one",
      "addresses.ts",
      'return ["", "()", "[]"].includes(around) ? address : null;',
      "return address;",
    ),
    edit(
      "addresses: a port is part of a name",
      "addresses.ts",
      "if (href && !ports &&",
      "if (false &&",
    ),
    edit(
      "addresses: any ending is one",
      "addresses.ts",
      "if (dot > 0 && ENDINGS.has(part.slice(dot + 1).toLowerCase())) return part;",
      "if (dot > 0) return part;",
    ),
    edit(
      "addresses: a bracket at the end is always off",
      "addresses.ts",
      "if (open && count(held, open) >= count(held, text[end - 1]!)) break;",
      "",
    ),
    edit(
      "paste: marks from the first on",
      "commands/paste.ts",
      "pastedLines(tr).reverse()",
      "pastedLines(tr)",
    ),
    edit(
      "paste: what was copied here is marked too",
      "commands/paste.ts",
      "if (!tr || clip.own) return tr;",
      "if (!tr) return tr;",
    ),
    edit(
      "blocks: typing over them",
      "session.ts",
      "if (selectsBlocks(selected)) {",
      "if (false) {",
    ),
    edit(
      "folds: the caret stays in what a callout hides",
      "definition/registry.ts",
      "dispatch?.(open ? tr : caretOutOf(tr, pos));",
      "dispatch?.(tr);",
    ),
    edit(
      "trailing line: the first is a step to undo",
      "commands/behaviours.ts",
      'tr.setMeta("addToHistory", false)',
      "tr",
    ),
    edit(
      "blocks: items of two depths are siblings",
      "commands/keys.ts",
      "return from < to && $from.nodeAfter?.isBlock === true && $from.sameParent(doc.resolve(to));",
      "return true;",
    ),
    edit("grid: short rows stay short", "grid.ts", "  squareTable(tr, tablePos);\n", ""),
    edit(
      "grid: the last cell of a place has it",
      "grid.ts",
      "slots[r]![c] ??= at;",
      "slots[r]![c] = at;",
    ),
    edit(
      "format: a changed range is the same",
      "format.ts",
      "context.push(selection.anchor, selection.head, state.doc);",
      "context.push(selection.anchor, selection.head);",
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
      'if (intent.name === "toggle" && this.model.closeForCaret(intent.key)) {',
      "if (false) {",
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
