# Plume definitions, version 1

A definition is one JSON document that says what an app's blocks are and how they are edited. An
engine reads it and needs no code from the app. This file is the contract: `src/definition/format.ts`
has the same as TypeScript types, `definitions/schema.json` as a JSON Schema, and
`definitions/standard.json` is a whole one.

What a built-in does is described here to implement from. The recordings in `conformance/` are its
tests, and `conformance/COVERAGE.md` names the ones that run each built-in. Where this text and a
recording differ, the recording holds; where neither says, the JavaScript engine in `src/` is the
reference implementation. Version 1 may still change until Plume's public launch, and not after.

```jsonc
{
  "plume": 1, // the version of this format; an engine refuses another
  "name": "notes",
  "schema": { "topNode": "doc", "nodes": [{ "name": "doc", "content": "block+" }], "marks": [] },
  "roles": { "paragraph": "paragraph", "quote": "blockquote", "bold": "strong" },
  "toggle": { "node": "callout", "attributes": { "kind": "toggle" } }, // optional
  "blocks": { "callout": { "tier": "container" } },
  "rules": [
    { "name": "bold", "kind": "mark", "match": "(\\*\\*([^*]+)\\*\\*)$", "mark": "strong" },
  ],
  "commands": { "bold": [{ "do": "toggleMark", "mark": "strong" }] },
  "keys": [{ "key": "Mod-b", "do": [{ "do": "toggleMark", "mark": "strong" }] }],
  "track": ["bold"],
  "always": ["trailingParagraph"],
  "paste": ["linkOverSelection"],
  "decorations": [{ "group": "find", "by": "engine" }],
}
```

## What holds everywhere

- The document is plain JSON. There are no functions, expressions, conditions or plugins, and no way
  to add a built-in: the tables below are closed, and a new entry is a new version. What only the app
  can do goes through `requests` and the command `respond`; code colouring comes in as decorations.
- **Order.** What has an order is a list, and the order of a list always counts: `schema.nodes` and
  `schema.marks` (content is filled in and marks are sorted by it), `rules`, `keys`, every chain of
  steps, `track`, `always`, `paste`, `decorations`, a style's `marker`, a fold's `values`, a text's
  `join`, an `html`'s `attributes`. The members of an object never have one, wherever it is:
  `roles`, `blocks`, `commands`, `on`, `attrs`, `attributes`, `map`. A reader may keep them in any
  order.
- **Names.** A node, a mark or an attribute is named `[A-Za-z_][A-Za-z0-9_]*`. A name is there once in
  its list or object: a member written twice in the JSON text is an error, which a reader that parses
  text must notice (`readDefinition`), and so are two nodes, marks or rules of one name.
- **Text** is UTF-16. Lengths and offsets count code units.
- An empty text and null are "empty" below.
- An unknown member anywhere is an error. So is a name (of a node, a mark, an attribute, a command
  in `track`) that is not there. An engine reports every problem with its path, such as
  `commands.bold[0].mark: the schema has no mark "strong"`.
- An app may load a definition on a schema it has already instead of the document's. Then steps,
  rules and blocks that name what that schema lacks are left out, a chain left empty does nothing,
  and only the other problems are errors.

## `schema`

ProseMirror's node and mark specs (prosemirror-model 1.25), each with its `name`. For nodes:
`content`, `marks`, `group`, `inline`, `atom`, `attrs` (`default`, and `validate` as type names
joined by `|`), `selectable`, `draggable`, `code`, `whitespace`, `defining`, `definingAsContext`,
`definingForContent`, `isolating`, `linebreakReplacement`, `tableRole`; for marks `attrs`,
`inclusive`, `excludes`, `group`, `spanning`, `code`. Content expressions, and everything the model
and its transforms do with these, are ProseMirror's. `topNode` is `doc` when it is left out.

## `roles`

The built-ins know nodes and marks by what they are for. A role gives the schema's name for it. A
built-in whose role is not filled declines; `insertTable` and `insertColumns`, which could then never
apply, are errors in a definition without their roles. Some read or write attributes, by these names:

| Role                                                                         | Attributes                                         |
| ---------------------------------------------------------------------------- | -------------------------------------------------- |
| `paragraph`, `lineBreak`, `quote`, `rule`, `callout`, `columnList`, `column` |                                                    |
| `heading`                                                                    | `level`, 1 to 6                                    |
| `codeBlock`                                                                  | `language`, a text or null                         |
| `bulletList`, `taskList`, `listItem`                                         |                                                    |
| `orderedList`                                                                | `start`                                            |
| `taskItem`                                                                   | `checked`                                          |
| `image`                                                                      | `src`, `alt`, `title`                              |
| `table`, `tableRow`                                                          |                                                    |
| `tableCell`, `tableHeader`                                                   | `colspan`, `rowspan`, `colwidth` (a list), `align` |
| marks `bold`, `italic`, `strike`, `highlight`, `underline`, `code`           |                                                    |
| mark `link`                                                                  | `href`                                             |

A node whose spec has a `tableRole` (`table`, `row`, `cell`, `header_cell`) is that part of a table
without a role.

A **reference** is a node that names a page or file: it has the attributes `target`, `heading`, `blockId`
and `alias`, the last three null or a text. Its text is `target#heading|alias` or
`target#^blockId|alias`, read back by the first `|`, then the first `#`, each part trimmed. No role
says which node is one; the built-ins that work on references are given it.

## `blocks`

By node name. A node without one is text when it is a textblock, an object when it is a leaf or an
atom, and a container otherwise. `tier` says which; every tier may have `on` and `html`.

- `text`: `placeholder` (a text), what an empty one says while the caret is in it.
- `container`: `style` and `fold`.
- `atom`: `view` and `label` (a text for screen readers), both required. A node with content may be one:
  its content is then no text of the page.

**Texts** are a string or one of: `{ "attr": name }`, the attribute as text (with `"as": "capitalised"`
its first letter in upper case); `{ "content": true }`, the node's own text; `{ "join": [ … ] }`;
`{ "builtin": name }`. `attr` and `builtin` take `or`, the text when the result is empty; null is empty.

| Built-in text     |                                                                                         |
| ----------------- | --------------------------------------------------------------------------------------- |
| `referenceLabel`  | a reference's alias, else its other parts joined by `>` with spaces around it           |
| `referenceSource` | a reference's text                                                                      |
| `imageAlt`        | the attribute `attr` without a size and alignment after it (`A cat\|right\|300`)        |
| `fileEmbedLabel`  | for a reference to an image file its alias, else its name; else `Embedded` and the name |

**Views** are drawn by the adapter: `{ "kind": "rule" }`, `{ "kind": "icon", "name" }`,
`{ "kind": "text", "text", "style"? }` (`body`, `secondary`, `mono`, `title`),
`{ "kind": "image", "src", "alt"? }` (`alt` left out when empty), `{ "kind": "pill", "text", "tone"? }`
(`link`, `neutral`, `missing`), `{ "kind": "component", "name", "fallback" }` (a view the app draws, with
the node's attributes as `props`; `fallback` where it cannot), or a built-in:

| Built-in view |                                                                                                                                     |
| ------------- | ----------------------------------------------------------------------------------------------------------------------------------- |
| `table`       | the component `table` with `props.rows`, the text of each cell                                                                      |
| `fileEmbed`   | for a reference to an image file (`png`, `jpg`, `jpeg`, `gif`, `svg`, `webp`, `avif`, `bmp`) that image, else the component `embed` |

**Style** of a container: `indent` (a number); `bar: true`; `fill`, a word (`neutral`, `info`, `success`,
`warning`, `danger`) or `{ attr, map, else }` by an attribute's value; `title`, a text, left out when
empty; `column: { width }`, the attribute with the column's share; `table` (`grid`, `row`, `cell`), the
parts of a table drawn as a grid; and `marker`, a list of `{ "kind": "bullet" }`,
`{ "kind": "checkbox", "checked": attribute }` and `{ "kind": "number", "from": attribute of the parent }`,
each with an optional `in`. The first whose `in` is the parent's name, or that has none, is drawn.

**Fold**: `{ "attribute", "values": [[open, closed], …], "line"? }`. The attribute is null on a container that
does not fold. Every pair is read; a change keeps to the pair a node uses, and a new fold is written
in the first. `line: { attribute, is }` names the ones whose first child is their line, a **toggle**: closed,
it still shows. Any other shows nothing when closed.

`toggle` at the top says how a new toggle is made: the node, and its attributes besides the fold.

**Events** (`on`), by name; adapters send `toggle` (a marker tapped), `unfold` (the row of a closed fold) and
any the app's own views send.

| Event             | Parameters  |                                                                                                                               |
| ----------------- | ----------- | ----------------------------------------------------------------------------------------------------------------------------- |
| `toggleAttribute` | `attribute` | true becomes false, anything else true                                                                                        |
| `toggleFold`      |             | opens or closes; refused when it does not fold                                                                                |
| `unfold`          |             | opens                                                                                                                         |
| `editCell`        |             | on a table: the payload `{ row, column, text }` replaces that cell's text; refused for a cell that holds more than paragraphs |

**HTML** (`html`) is the element a node is on the clipboard, so that a block copied in one app with this
definition is the same block in another. A node with a role StarterKit has is written as HTML has it
and needs none.

- `tag` and `type`, written as `data-type`, by which the node is read back.
- `attributes`, a list: `attribute` of the node is written as `data-` and `data`. `as`: `json`; `number`
  (read back only above 0, else null); `fold`, `open` or `closed` whatever the node's words. An empty one
  is not written unless `always`. Read back, a missing or empty one is `or`, else null.
- `content`: the blocks are in a `<div>` of their own with this attribute, or `""` for a `<div>` without
  one; left out, they are in the element itself.
- `caption` (`{ data, text }`): a `<div>` with the attribute `data` before the content, for other apps, not
  for a toggle.
- `text`: what is in the element of a node without blocks; left out, the node's own text.
- `textAttribute`: the attribute that `data-source`, or else the element's text, is read into.

How HTML from **other** apps is read is not part of a definition, and an engine may read it its own way,
with the platform's parser if it has one. Plume's reader and writer are `src/html` and
`src/html/html.test.ts`; the recordings that paste HTML (their names start with "HTML pasted" or say
"pasted into") hold for what they contain.

## `commands` and `keys`

A command is a chain of steps by its name. The steps are tried in order and the first that **applies**
ends the chain; a step that **declines** has changed nothing. A command is asked whether it can run by
the same chain without changing anything. When every step declines, so does the command: an adapter
then lets the platform handle the key. A step is a built-in by name (`do`) with its parameters.

A key has `key`, a chain, and optionally `only`: `apple` or `other`, the keyboards it is bound on.
Names are any of `Mod-`, `Alt-`, `Ctrl-`, `Shift-` in any order, then the key as in
`KeyboardEvent.key` (`a`, `Enter`, `ArrowUp`), letters in lower case, `Space` for a space. `Mod` is Cmd on
Apple's keyboards and Ctrl elsewhere. A key may be bound once on each.

**Parameters** are names of nodes, marks and attributes, words, numbers, and **values**: any JSON, or
an argument of the command, `{ "arg": name, … }`:

- `alone: true`: when the command's argument is no object, it is this value itself.
- `type`: `string`, `number`, `integer` (a fraction is cut off; both take a decimal number written as
  text), or `fold` (any of the node's words for open and closed, written in the first pair; null
  stays). A value of another type counts as missing. Without a type it is taken as it is.
- `min`, `max`: a number is brought into them.
- `or`: used when it is missing; without it the attribute is left out and has its default.
- `required: true`: the step declines when it is missing; `"filled"`: also when it is empty.

An object that has a member `arg` (in a rule `group`) or `value` and is meant as it is, is written
`{ "value": … }`. `attributes` is an object of values by attribute. A built-in that "reads" members
takes them from the command's argument itself; positions there are ProseMirror's, for hosts that run
the engine in an editor of their own.

### Words used below

- **Block**: a textblock. **Caret**: a text selection with both ends in one place. "At the start" and "at
  the end" are of the caret's block. **Around**: an ancestor, the innermost first.
- **Line**: a node with the role `paragraph` or `heading`. **List**: `bulletList`, `orderedList` or
  `taskList`. **Item**: `listItem` or `taskItem`.
- **Folds**: a container whose `fold` attribute is not null. **Toggle**: one that `fold.line` names, whether it
  folds or not. **Closed**: the attribute is a word for closed.
- `prosemirror-commands` and `prosemirror-schema-list` functions are named as such; the versions are the ones
  in `package.json`.
- **Clearing**, `clearNodes` (`src/clear-nodes.ts`, TipTap's): every block in the selection becomes its parent's
  default block where that takes its content, and is lifted out of what is around it, again until nothing
  changes. "Where it applies, else after clearing": the command is tried; if it declines, clearing is done and
  the command tried on the result; what clearing changed stays even if the command declines again.
- **In a cell**: an ancestor is a table cell. No step or rule splits a table to make room: one that would put a
  block, or blocks, where the cell does not take them declines.

### Any schema

- **`take`** always applies and does nothing. It ends a chain so that a key goes no further.
- **`undo`**, **`redo`**: see "Undo". Decline when there is nothing to.
- **`selectAll`**: the whole document (ProseMirror's `AllSelection`). Always applies.
- **`selectBlockText`**: declines for a selected node, a selection over two blocks, an empty block, and when
  exactly the block's text is selected. Else selects the text of the block.
- **`selectBlock`**: declines when blocks are selected. Else selects as blocks the top-level blocks from the
  selection's start to its end.
- **`extendBlocks`** (`direction`: `up`, `down`): needs selected blocks, or a selected block node that is no
  atom. The head moves one sibling on, past the anchor too, so the selection grows or shrinks. When the
  head's container has no sibling there, the container becomes both anchor and head, and the head moves on
  from it. What `liftable` in `src/block-selection.ts` names (a table's parts, a column list, a list by
  itself) is not stopped at. With nowhere to go it applies and changes nothing.
- **`extendBlocksTo`** (reads `pos`): needs the same. Selects the sibling blocks that cover the anchor block
  and the position, the anchor staying where it is. Declines without a position.
- **`moveBlockSelection`** (`direction`): needs selected blocks. Selects only the block beside the head, or
  beside the container the head is the last (first) of; at the document's edge the head block itself.
- **`enterBlocks`**: needs selected blocks, or one selected as a node that is no atom. The caret goes to the end of the
  last text in the anchor block. It applies without a change when there is none, or when that text is in a closed
  container that is no toggle.
- **`deleteBlocks`**: needs selected blocks. Deletes them with `deleteRange`, so a container left empty goes too.
- **`deleteSelection`**, **`joinBackward`**, **`joinForward`**, **`selectNodeBackward`**, **`selectNodeForward`**,
  **`newlineInCode`**, **`exitCode`**, **`createParagraphNear`**, **`liftEmptyBlock`**: `prosemirror-commands`', without
  a view.
- **`deleteEmptyBlock`**: deletes the anchor's block when it is empty, else declines.
- **`splitBlock`**: `prosemirror-commands`'. The marks for text typed next are then the stored marks, or
  without any those at the caret when it was not at the block's start; without the mark that has the role
  `link`, and without marks that are not `inclusive`. When deleting the selection leaves none in a line (all of a
  container was selected, with a divider after it), an empty default block takes its place, with the caret, where
  the parent takes one.
- **`lineBreak`**: declines in a block with `code`. The role `lineBreak`'s node replaces the selection.
- **`toggleMark`** (`mark`): `prosemirror-commands`' with `removeWhenPresent: false` and `includeWhitespace: true`:
  the mark is removed only where all of the selection has it. At a caret it changes the stored marks.
- **`setLink`** (`mark`, `href`): declines at a caret. Takes the mark off the selection, then puts it on with
  `href` when that is a text that is not empty. Without one it declines where there was no such mark.
- **`editLink`** (`mark`): with a selection, asks the host `editLink` with `{ href }`, the first link's address in
  it or null. At a caret in the mark, selects all neighbouring text with that very mark and asks with its
  address. Else declines.
- **`setBlock`** (`node`, `attributes`?): `setBlockType` with exactly these attributes.
- **`setBlockClearing`** (`node`, `attributes`?): `setBlockType` where it applies, else after clearing. The
  attributes are the block's own (when the selection is in one block) with the given ones over them.
- **`toggleBlock`** (`node`, `attributes`?): `setBlock` of the role `paragraph` when the selection's first block is
  the node with these attributes, else `setBlock`.
- **`switchBlock`** (`node`, `attributes`?): when such nodes cover the selection (at a caret: one is around it),
  `setBlockClearing` to the paragraph; else `setBlockClearing`.
- **`toggleList`** (`list`, `item`): the innermost list around decides. None: `wrapInList(list)` where it applies,
  else after clearing. The same list: `liftListItem(item)`. Another: it is replaced by `list` with an `item`
  for each of its children, of the same content; positions in it stay.
- **`switchList`** (`list`, `item`): when the innermost list around is more than one level above the selected
  blocks' parent, or there is none, `wrapInList` as in `toggleList`. The same list: `liftListItem(item)`.
  Another: its items become `item`s and the lists nested in them `list`s; an item whose blocks one `item`
  does not hold together becomes several, and it declines when a block fits in none. A list made or changed
  joins a list of its type directly before it and after it.
- **`toggleWrap`** (`node`): `lift` when one is around the selection's start, else `wrapIn`.
- **`switchWrap`** (`node`): `lift` when such nodes cover the selection, else `wrapIn`.
- **`toggleWrapWith`** (`node`, `attributes`?): `lift` when a node around both ends has all the attributes given (the
  ones left out do not count), else `wrapIn` with them.
- **`wrapIn`** (`node`, `attributes`?): `prosemirror-commands`'.
- **`liftFrom`** (`node`): `lift` when one is around both ends, else declines.
- **`insertNode`** (`node`, `attributes`?, `text`?): the node, with `text` as its text when that is not empty,
  replaces the selection as `replaceSelectionWith` does.
- **`insertBlock`** (`node`): goes in after a selected node, else replaces the selection. Then the **caret after
  it**: where `Selection.near` finds text looking back from its end, there; else in the block that follows;
  else that node is selected; else a new default block is made after it for the caret.
- **`insertBlockAtLine`** (`node`): declines where no ancestor takes the node at the selection. After a selected
  node; in place of an empty block without `code`; before a block when the selection is at its start; else
  in place of the selection. The caret after it, as in `insertBlock`.
- **`toggleAttribute`** (`node`, `attribute`): the innermost such node around the selection gets the attribute's
  opposite (false, null and empty become true). Declines without one.
- **`openNode`** (`node`, `where`): asks the host `openLink` with the node's type and attributes. `selected`: the
  selected node; `beside`: at a caret, the node after it, else the one before.
- **`duplicateBlock`**: the **blocks acted on** once more after themselves, the selection moved into the copy as it
  was. They are the selected blocks; a selected block node; else the siblings the selection covers, or the
  whole item when they start with an item's first block.
- **`moveBlock`** (`direction`, a value: `down`, else up): the blocks acted on change places with the sibling beside
  them, the selection with them. Without one, or where the parent could not have them in that order (`canReplace`), it
  applies and changes nothing. Declines without blocks.

### Lists

- **`splitItem`** (`item`, `attributes`?): `splitListItem(item, attributes)`, the marks kept as in `splitBlock`.
- **`sinkItem`**, **`liftItem`** (`item`): `sinkListItem` and `liftListItem`.
- **`listBackspace`**: at a caret, for `listItem` (with bullet and numbered lists), then `taskItem` (with task
  lists). When no such item is around and the position two before the caret is directly in one of its lists,
  the caret's block goes and its text joins the end of the list's last item. In the item, only at the start
  of its first block, `liftListItem`.
- **`listDelete`**: at a caret at the end of an item, for `listItem`, then `taskItem`. With the next item deeper, that
  item leaves its list and its blocks become this item's, after its line (a second Delete joins the text); higher,
  `joinTextblockForward`; at the same depth, the two items are joined, and their lines with them. Declines without a
  next item.
- **`hoistBranchingList`**: at a caret at the end of a block whose next sibling, in the same item, is a list of that
  item's kind with an item of more than one child: that list's items move up to follow this item.
- **`indent`**: on a selected inline node a tab goes in after it; on a selected item it sinks, staying selected; on
  another selected block it only applies. Else, with an item around (`taskItem` before `listItem`) and the
  selection at its block's start, `sinkListItem` where it applies. Declines in a table. Else a tab replaces
  the selection.
- **`outdent`**: on a selected item it lifts; on another selected node it declines. Else as in `indent` with
  `liftListItem`; then, not in a table, it deletes a tab directly before the selection's start, or declines.
- **`indentBlocks`**, **`outdentBlocks`**: need selected blocks. A single selected table: `indentBlocks` puts the caret
  in its first cell. Else the item that holds the first selected text sinks or lifts with the others, and the
  same blocks stay selected. They apply when nothing can move too, so a tab never replaces blocks.

### Code, quotes and lines below

When the blocks end up with different parents (items of two depths lifted), the selection is the sibling blocks
that cover them all.

- **`codeBlockExit`**: at a caret at the end of a `codeBlock` whose text ends in two line ends: these go, then
  `exitCode`.
- **`codeBlockBackspace`**: at a caret in a `codeBlock` that is empty, or at the document's first position of text:
  the block is lifted one level where it can be and becomes a paragraph.
- **`codeBlockArrowDown`**: at a caret at the end of any block with `code`: the selection goes to what follows the
  block (`Selection.near`), or `exitCode` when nothing does.
- **`codeBlockArrowUp`**: at a caret at the start of a `codeBlock` that is the document's first block: a paragraph
  is put before it, with the caret.
- **`quoteBackspace`**: at a caret at the start of a block that is not the first of its parent. In a `quote`: `lift`.
  After a `quote` whose last child is a block: the text joins that block's end.
- **`clearFirstBlock`**: at a caret in an empty block that is no paragraph, at the start of the document or of an
  isolating node it is alone in: as `codeBlockBackspace`.
- **`lineBelow`** (`atEnd`?): from the selected block, or a caret in a block (with `atEnd` only at its end), going
  outwards while each is its parent's last child: the first parent, not closed, that takes a paragraph at its
  end and whose last child **ends in no line** gets one there, with the caret. A block ends in no line when it is a
  block with `code`, an atom, a table, a `columnList`, or closed. A table's row counts as the last (without
  `atEnd`), and so does a closed container's first child. The paragraph is no step to undo and goes when the
  caret leaves it empty (`unusedLineBelow`).
- **`lineAt`** (reads `pos`): such a paragraph at that position. Declines without one, or where the parent does not
  take a paragraph there.

### Folds and toggles

- **`toggleEnter`**: at a caret in a toggle's first child, a block without `code`. Empty, and the toggle's only child:
  the toggle becomes a paragraph. At the start of a line that is not empty: an empty **sibling** goes before the
  toggle and the caret stays. Closed: the text after the caret moves to a new sibling after the toggle, with the
  caret at its start. Open, elsewhere in the line: declines. A sibling is a closed toggle with a paragraph, or
  only the paragraph when the line is a heading.
- **`toggleBackspace`**: at a caret at the start of a toggle's first child: the toggle's children take its place.
- **`backspaceAfterFold`**: at a caret at the start of a block that follows a container that may fold (its type has a
  `fold`). First in a container that may fold or a `quote`: the block is lifted out of it. Else, when the block
  and the **last line shown** before it are lines and the one takes the other's content, they join; otherwise an
  empty block goes, and that line's end, or the container, is selected. The last line shown is a closed toggle's
  line, a closed container itself, or the last block in it.
- **`deleteAtFoldEdge`**: at a caret at the end of a block. What follows is looked for outwards, past what a closed
  toggle hides. Declines when nothing hidden was passed and the block before that place is in no container that
  may fold, unless a toggle follows and the block is not empty. A toggle that follows: its children take its place. A
  block: joined when both are lines, or taken when it is empty. A container that may fold, or a quote: its first
  block is lifted out. Anything else is selected. With nothing after what a closed toggle hides it only applies.
- **`indentIntoToggle`**: the selected sibling blocks (a caret in a line stands for its line; the first line of an
  item, a quote or a toggle for the whole) right after a toggle move to its end, and it opens. The first items of a
  list go into a toggle before the list, in a list of their kind. Declines in a table, in code, for columns.
- **`outdentFromToggle`**: such blocks directly in a toggle, but its first child, move to after the toggle.
- **`arrowPastFolds`** (`direction`): at a caret (`left`, `right`: only at the block's start or end). When the next text
  that way is hidden by a closed toggle: down and right go to the next text after the toggle, or only apply when
  there is none; up and left to the end of the toggle's line. Else declines.
- **`setFold`** (reads `pos`, `open`): opens the container at the position when `open` is true, else closes it; one that
  did not fold does from then on. Declines when its type has no `fold`.
- **`toggleFold`**: the innermost container around that folds opens or closes.
- **`toggleAllFolds`**: closes every container that folds, or opens all when all are closed. Declines without one.
- **`toggleToggle`**: the innermost container around that folds decides. A toggle: its children take its place.
  Another: `lift`. None: `turnInto` `toggle`.

### Turning blocks into others

- **`turnInto`** (`type`, a value; reads `range`, `{ from, to }`). The **targets** are the children of one parent in
  `range`, else a selected block node, else the siblings selected; a caret in the first child of an item, a quote
  or a toggle stands for the whole of it. Each target must be a paragraph, heading or code block, or an item,
  quote or container that may fold or is a callout whose first child is one; it declines otherwise, when all are
  of the type already, and when the schema lacks a role the type needs. Each target is taken as its **line** and
  the **rest** (what follows the line in it).
  - `paragraph`, `heading1` to `heading3`, `codeBlock`: the line as that block, the rest after it.
  - `bulletList`, `orderedList`, `taskList`: one list with an item for each target, the line as a paragraph and the
    rest in it. A task stays checked.
  - `blockquote`, `callout`: one container with all the lines as paragraphs and the rests.
  - `toggle`, `toggleHeading1` to `toggleHeading3`: a toggle for each, its line a paragraph or heading. A toggle keeps
    its fold; a new one is open when it has a rest, else closed.

  A code block's text becomes text with line breaks and back, without marks. Items turned leave their list: what
  was before and after them stays a list each, a numbered one going on from its number. A list made joins one of its
  type beside it. The caret goes to the end of the first line.

- **`turnIntoText`**: `liftListItem`, for `taskItem` else `listItem`, once for each ancestor or until it declines;
  then `setBlockType` to the paragraph. Applies when anything changed.

### References, pages and columns

- **`insertReference`** (`node`, `whole`?; reads `target`, `heading`, `blockId`, `alias`): the node in place of the
  selection. An argument that is a text is read as a reference; an object gives the attributes, and with `whole` one
  with only a `target` is read as text too. Declines without a text for `target`. A node in a line goes in as with
  `insertNode`. After a block, the caret goes in **the line after it**: in the text the insertion split off;
  else at the start of the block that follows when that is a textblock without `code`; else in a new default block
  made there. The node put in is never left selected, so the same command again adds a second one.
- **`insertReferences`** (`node`; reads `targets`): one node for each text in the list `targets` that is not empty, in order,
  with it as `target` as it is (not read as a reference: a file's name may have a `#`). Declines when none is left.
  They take no text's place, and leave a selected node where it is: they go in at the selection's end when that is
  between blocks that take them; else, from the innermost block around it outwards, in place of the block when it is an
  empty block of the document's default type and its parent takes them there, or else after it when its parent takes
  them there (so after a table whose cell does not). Declines without a place. The caret goes in the line after the
  last, as above. All of it is one transaction, so one undo.
- **`lineIntoPage`** (`request`): declines unless the selection's start is in a line. Asks the host for `request` with
  `{ title }`, the line's trimmed text, and an id (`page1`, `page2`, … in the order a session asks). Asked for the
  same line again while waiting, it only applies.
- **`insertPage`** (`request`, `title`): the same, for a page linked at the selection's start.
- **`respond`** (reads `id`, `value`): declines without a request of that id waiting. `value` null: forgotten. Else a
  node as ProseMirror JSON: after `insertPage` it goes in where the request was made, followed by a space, and a
  caret still there goes behind the space; after `lineIntoPage` it replaces what is left of the text the line had,
  and the line becomes a paragraph. The place follows every change meanwhile; one whose place was deleted is
  forgotten.
- **`insertColumns`** (`count`, `max`): a `columnList` of `count` columns (rounded, 2 to `max`, 2 when it is no number),
  each an empty paragraph, after the selection's top-level block, or in place of it when it is an empty
  paragraph. The caret goes into the first.

### Tables

Selected cells are a rectangle from an anchor cell to a head cell. A cell's row and column are its first.

- **`insertTable`** (reads `rows` and `columns` or `cols`, whole numbers above 0, else 3; `header` or `withHeaderRow`, false for
  none): a table of empty cells, the first row `tableHeader` where the role is filled, in place of the selection,
  with the caret in the first cell.
- **`nextCell`**, **`previousCell`**: select the content of the next or previous cell in reading order. After the last,
  `nextCell` adds a row (each cell of the type above it, but `tableCell` below a header row) and puts the caret in its
  first cell; before the first, `previousCell` declines. With every cell selected, `nextCell` puts the caret at the
  start of the first cell instead. Both decline outside a table.
- **`lineBreakInCell`**: in one block of a cell, without `code`, that cannot be split there: the role `lineBreak`'s node
  replaces the selection.
- **`enterCells`**: needs selected cells. The caret goes to the end of the text of the last of them (in the document),
  and nothing else changes. It applies without a change when that one has no text.
- **`deleteCells`**: needs selected cells. All of the table's: the table goes. Else each is left with its smallest
  content.
- **`arrowInTable`** (`direction`): with cells selected, the selection nearest the head cell's start, looking that way.
  Else only `up` and `down`, at a caret in the first or last block of a cell: into the cell above or below, or to the
  nearest selection outside the table. Declines otherwise.
- **`selectCells`** (`direction`): with cells selected, the head moves one cell that way. At a caret at the edge of a
  cell that way (its first or last block; `left` and `right`: also that block's start or end), the cell and its
  neighbour are selected. With cells selected and none that way, it applies without a change; a caret's cell with no
  neighbour makes it decline.

## `rules`

A rule turns typed text into something else.

**When.** After text was put in by typing or an autocorrection, after a composition ended, and for Return
(below); never while an input method composes. The selection is a caret in a block without `code`. A rule does
not run when the **character before the caret** has a mark with `code` or the role `code`; a code mark on the
character after the caret does not matter.

**What it matches.** The pattern is matched against the block's text before the caret, its last 500 code units, in
which an inline node is as many U+FFFC as it takes positions (1 for a leaf, its content's size and 2 for one with
content). So a place in that text is as many positions before the caret as there are code units after it. The
match is the leftmost one, as `RegExp.exec` finds it, and ends at the caret.

**The pattern** (`match`) is an ECMAScript regular expression (ECMA-262's `Pattern`), used with **no flags**: not `u` or `v`, so `.`, `[^x]` and quantifiers work on code units, and a
character outside the BMP is two; not `i`, so case counts; not `m`, so `^` and `$` are the text's start and end;
not `s`, so `.` does not match a line end; not `g` or `y`. `\w` is `[A-Za-z0-9_]`, `\d` is `[0-9]`, `\s` is ECMAScript's
white space and line ends (with U+00A0, U+FEFF and Unicode's space separators), `\b` goes by `\w`. It ends in `$`.
Lookahead **and lookbehind** are allowed and used (Lydie's definition has `(?<!!)`, `(?<!\s)` and `(?<=.)`), so an
engine whose regular expressions have none, or that match bytes or code points, needs an ECMAScript one.

**Which one.** The rules are tried in order. One applies when its pattern matches and its kind does not decline; no
later one is tried.

**Undo.** A rule's change is an undo step of its own. Until the next change or selection, Backspace takes it back
instead of deleting: the text typed is there again, and what `always` added after it is gone. The update names the
rule (`ruled`).

**Return.** Before a key's chain, Return is tried as a line end (U+000A) typed at the caret: when a rule then matches
and removes that line end, that is what Return does.

`attributes` are values by attribute, or taken from the match: `{ "group": n }` is the text of a group, or
`or` (null without it) when it is missing or empty; `as`: `length`, `integer`, `lowercase`, or `fold` (`+` open, else
closed, in the first pair of the node's words); `is`: true when the group is exactly this text, else false.

- **`textblock`** (`node`, `attributes`?): declines where the block's parent does not take the node. The match goes and
  the block becomes the node.
- **`wrap`** (`node`, `attributes`?, `continues`?): the match goes and the block is wrapped in the node, with what
  `findWrapping` adds around or inside; declines where it finds nothing. When the same node comes directly before
  and the two can be joined, they are; with `continues`, a numbering attribute, only when the number of children
  before plus that node's own number is the number given.
- **`mark`** (`mark`): group 1 is the text with its delimiters and must end the match; group 2 is the text. The opening
  delimiter is what is in group 1 before the **first place** group 2's text is found in it, the closing one what is
  after. Both go and the text gets the mark, over the marks it has. The mark is not on what is typed next. Declines
  where the block does not allow the mark, or a group is empty.
- **`replace`** (`node`, `attributes`? or `reference`?, `range`?, `text`?): the last part of the match, as long as the group
  `range` (or all of it), becomes the node: with its attributes, or those read from the group `reference` as a
  reference, and with the group `text` as its text. After a block, the caret goes as in `insertBlock`.
- **`replaceBlock`** (`node`, `reference`): declines unless the match is all of the block. The node, read from the trimmed
  group, takes the block's place; at the end of the document a paragraph follows it. The caret goes to the nearest
  place after it.
- **`rule`** (`node`): the node goes in before the block, which keeps what is after the match.
- **`convert`** (`node`, `from`, `attributes`?): the match goes. The innermost `from` around the block becomes the node;
  without one the block is wrapped in it, or the rule declines.
- **`link`** (`mark`, `not`?): the text of group 1, where it first is in the match, gets the mark with it as `href`,
  `https://` before one that starts with `www.`. Declines where some of it has the mark or the mark `not`, or the
  block does not allow it.

- **`autolink`** (`mark`, `not`?): the match is the last **word** and what is typed after it, and group 1 is the word.
  When the word is an address (below) and nothing else, or one in a single pair of `()` or `[]`, the address gets the
  mark. A word with anything more is none: `a.co.` and `a.co,b.co` stay text. Declines where some of the address has
  the mark or the mark `not`, the block does not allow the mark, or the word began before the text looked at. Also,
  the last character typed loses the mark when it ends the marked text (a space typed at the end of a link, in a
  schema where the mark is inclusive), whether or not the word is an address.
  Unlike the other rules it is **part of the typing**: no undo step of its own, Backspace deletes as always, and
  `ruled` is null. It is not tried as a line end typed for Return. Instead, after Return or Shift-Return changed the
  document in a block without `code` and left the selection further on, it runs on the text before the place where
  the caret (or the selection's start) was, with U+000A after it; what it does belongs to the key's undo step.

A rule that would put a block in a table's cell that does not take it declines.

## `track`, `always`, `paste`, `decorations`

`track` names the commands whose availability every update reports. Such a command must not depend on where in
its block the caret is.

`always` keeps something true after every change, in this order, again until nothing changes:

- **`trailingParagraph`**: after a change, a document whose last child is not the top node's default block gets an
  empty one at its end. A page that came without one
  gets it at the first change of anything, and then it is no step to undo.
- **`caretOutOfFolds`**: after a change or a new selection of the person's, a caret in a block that a closed toggle
  hides goes to the end of the toggle's line. Not after a change that is no undo step.
- **`pendingPages`**: keeps the places `respond` needs. Without it `lineIntoPage` and `insertPage` ask in vain.
- **`unusedLineBelow`**: the paragraph `lineBelow` or `lineAt` made goes when the selection leaves it and it is
  empty, unless it is its container's only child. Without it such paragraphs stay.

`paste` is tried in order before the default, which puts content in as `replaceSelection` does (one whole node, open
at neither end, as `replaceSelectionWith` without the caret's marks) and plain text as a paragraph for each line, with
the caret's marks. Before either, content on the clipboard is **put right**, bottom up, so that the document stays valid:

- What is no list of nodes, an empty text, and a mark the schema does not know or the parent does not allow, go.
- A node of an unknown type, of the top type, or without an attribute it must have, leaves its content.
- A node's content that fits stays as it is. At an open end it may stop anywhere, at an open start begin anywhere.
- Otherwise its children go in one after the other: where the type is expected next, after what `fillBefore` puts
  before it, or in the wrappers `findWrapping` gives, which the next child joins if it can. At the first that has no
  place the node is finished, and that child and the rest go after it, text among them in a default block.
- What is still missing at the end is filled in, unless that end is open. An open depth deeper than the content is
  as deep as the content. A node without children that is no textblock is not open: it is filled in.
- All of this again, with the depths that are left, until nothing changes: a node that left its parent is no longer as
  deep as it was cut open for.

If the document would still not fit the schema after the paste, or the content cannot be placed, it is refused.

With nothing left, or refused, the clipboard's text is pasted. The result is the document the web editor has after pasting the
same (`packages/editor/src/paste-parity.test.ts`). In HTML, a space that would begin a line goes, and so does one that
ends a block; one at the end of what was copied, after the last block, stays. Nothing after the comment `EndFragment` counts. HTML opens as `Slice.maxOpen`, but no deeper than to a table.

- **`cells`**: in a table. Pasted cells go in from the caret's cell on, the table growing for them; into selected cells
  they are repeated or cut to fill them, and other content goes into each, plain text as a paragraph for each line.
  Several lines go into a cell that holds one paragraph with line breaks between them, selected cells too. First, a row that is short gets empty cells at its end (of the kind of
  its first cell), as many as it has places without a cell. Rows without any cell paste nothing. A cell that reaches
  over places already taken by another leaves them to that one.
- **`headingIntoLine`**: a single heading pasted into a paragraph that is the first child of an item, a quote or a
  toggle goes in as its text.
- **`linkOverSelection`**: with text selected, a pasted text that is all one **address** (or `localhost`, with a port or
  path) puts the mark with the role `link` on the selection.
- **`markWritten`**: `headingIntoLine` or the default, and then, in the text that went into each block without `code`,
  first addresses get the mark with the role `link`, and then marks written as in Markdown become marks: what is
  between the signs keeps its text and gets the mark, the signs go. In this order, each on what the one before
  left, `\s` or the start of the pasted text before them (but for code): `==highlight==`, `` `code` ``, `~~strike~~`,
  `*italic*`, `_italic_`, `**bold**`, `__bold__` (the patterns are `WRITTEN` in `src/commands/paste.ts`). Not in content copied
  in a ProseMirror editor: a `fragment`, or HTML with `data-pm-slice`. All of it is one step to undo.

An **address** (`src/addresses.ts`) begins where no letter or digit is before it and is one of: `http`, `https`, `ftp`, `ftps`
with `://`, or `mailto:`, up to the next space; a mail address; a name with dots, whose last part is in
`src/top-level-domains.json`, with a port and what follows a `/`, `?` or `#`. It ends in no quote, bracket or
`. , : ; ! ?`, but for a closing bracket whose opening one is in it. Without a scheme the link is to `https://`, or
`mailto:`. A name with a port and no scheme (`a.co:80`) is none, but for `linkOverSelection`.

`decorations` lists the groups the page may have. `find` and `placeholder` are the engine's; the host sets the
others by name. `syntax` may name the `node` whose text is coloured and the attribute with its `language`. A
highlighter is the app's: it sends the tokens as decorations of that group.

## The editor around the definition

The same in every engine, and nothing a definition can change.

**Undo** is `prosemirror-history`'s, with its defaults as constants: at least 100 steps are kept (the oldest go
when there are more than 120, down to 100), and a change belongs to the step before it when it comes within 500
milliseconds and touches what that step changed. A composition is one step however long it takes, and a rule is
one of its own. A change of the selection alone ends no step; the selection before a step comes back with it. With
collaboration, undo is the Yjs binding's.

**A composition** (`edit` with `composing: true`) is over at `compositionEnd`, and also as soon as the selection is
anything but a caret or range inside its text: blocks or cells selected, the caret elsewhere. Its text stays, no rule
runs, and `composing` in the update is null; the view ends the native one. Over selected cells or a range of
blocks the first text of a composition takes their place, and `composing` says where it is, so that the next one
replaces it.

Someone else's change does not end it. A step from outside (`transact`, an update from Yjs) that puts one content in place of another
maps through what differs between the two (`differing`), since a binding replaces a whole block for one letter in it. If the change
sets the selection, a caret that was in the composed text says where that text is, as long as the text around it is the same. If it
does not, a caret in the composed text stays in it, also when something was put in right behind it. It is over when its text is gone.
What someone else puts in the middle of it becomes part of it, and goes with the next text the input method sends.

**Where a caret goes when someone else writes.** In a shared page: text put in before it moves it along, text put in right at it comes after it, also in
an empty line. The same for each end of a selection. The host's own `transact` maps as ProseMirror does, and moves a caret behind what is put in at it, but for one
in a composition.

**No place is inside a character** (`src/grapheme.ts`: Unicode's grapheme clusters, UAX 29, for surrogate pairs, combining marks, emoji and Hangul; an
object is no part of a character, and CR LF and Indic conjuncts are not looked at). A caret or an end of a selection that a view gives, or that someone
else's change leaves, inside one goes to its end. A decoration is drawn from the start of the character it begins in to the end of the one it ends in. A find has no match that
begins or ends inside one. A composition's range is what the input method shows, to the unit, and is not moved.

**`applied: true`** says that the view already changed its own text from `from` to `to`, so the engine answers only
with what it would have differently. It can be true of text inside one block alone. While whole cells or the
page are selected there is no caret and nothing a view could have changed rightly: the edit still replaces the
selection, exactly as with `applied: false`, and the blocks from `from` to `to` are sent again whole.

**While whole blocks are selected** (`plumeBlocks`, or a `node` selection of a block that is no atom) an `edit` does
nothing, composing or not, whatever its text: `handled` is false, `composing` null, the selection stays, and with
`applied: true` the blocks from `from` to `to` are sent again whole. Backspace, Delete and pasting still act on them.

**A position the host gives** to a command (`pos`, or `range`) that is no whole number from 0 to the document's size makes
the command decline, with `handled: false`. It is not moved to the nearest one: the document has changed since, and that
would be another block.

**What the tracked commands can do** (`format.can`) is true of the state it comes with. An engine may keep the last
answer while the selection is in the same kind of place, with attributes compared by value, but not for a range
once the document has changed.

**The host's changes** (`transact`) are steps like any other, on purpose: without collaboration the
person's undo takes them back too. A host that does not want that gives them with `undoable: false`
(`transact(id, steps, '{"undoable":false}')`, in ProseMirror's terms the meta `addToHistory: false`);
undo then leaves them alone and goes on with the person's own steps around them.

**A container made closed around the caret** (`[!note]- ` typed, a command, a wrap) is closed in the
document, as written, and open in the view for as long as an end of the selection is in it: its
`style.fold` is `open` and its blocks are there to type in. When the selection leaves, it is closed in the
view too. That is the view's state alone, as a find's is: no step, nothing to undo or save. Its marker
(`toggle`) closes it at once. A container that was there before and is closed
around the caret stays closed. This is the session's, not a built-in's: an editor that draws its own
folds does it itself (`plume-web` marks the container with a decoration, `isOpenForCaret`).

**The marker** (the event `toggle`) that closes a container other than a toggle with an end of the selection in it, and
not all of it selected, puts the caret in the nearest text in view after the container, or before it when there is
none: text in another closed container is passed over. In a toggle the caret goes to the line (`caretOutOfFolds`).
Commands that close one (`setFold`) leave the caret, and the next key selects the container.

**Typed text** has the stored marks, else the marks at its place (`ResolvedPos.marks`), or those of the text it
replaces (`marksAcross`), in each case only the ones the block allows. Text typed right after a deletion has the
marks of what was deleted. Typed over the whole page it takes the page's place; over selected cells it goes into the head cell and empties the others.

**Selections as JSON** (ProseMirror's `Selection.toJSON`; for steps, undo and the Yjs binding, not the view's
protocol). Besides ProseMirror's `text`, `node` and `all`:

- `{ "type": "plumeBlocks", "anchor", "head" }`: whole sibling blocks. The positions directly before the anchor block
  and the head block; the head is before the anchor when the selection was made upwards. It covers from the start of
  the first to the end of the last. Mapped, it stays on the blocks still there, or becomes the selection nearest its
  start when none are.
- `{ "type": "plumeCells", "anchor", "head" }`: the cells of the rectangle between two cells of one table, by the
  positions directly before the anchor cell and the head cell. Its ranges are the contents of the cells, the head's
  first, then the others in reading order. Mapped to where either is no cell of the same table, it becomes a text
  selection between the two.

## Shared pages: why one is read-only

An answer about a shared page (`packages/plume-yjs`) says with `code` why a page that was opened to be edited cannot be, for a
program, beside `reason`, the words for a person. Act on `code`: the words may change. Both are null while the page can be edited, or
was opened to be read. New codes may come: treat one you do not know as `does-not-fit`.

| `code`               | `reason`                      | Until                                                           |
| -------------------- | ----------------------------- | --------------------------------------------------------------- |
| `does-not-fit`       | what has no place             | it fits                                                         |
| `updates-missing`    | null, and `gap` is true       | the missing updates come: then as above                         |
| `changed-by-reading` | "reading the page changed it" | the page is opened again: nothing from this side may be written |

`checkYjs` answers with the same codes, and always with words.

## Changes

For engines that follow this one: what changed, newest first, with the recordings (in `conformance/` here and in
`packages/plume-lydie`) that show it. New ones are marked `+`. The Rust engine has everything up to the
entry "a caret goes with its line when lines change places" (4813bb00); whoever ports a later one says so here.

**2026-12-29, blocks that stay keep their text**

No recording changed. To port, for a shared page (`packages/plume-yjs/src/kept-blocks.ts`):

- **A block that is still on the page after a change keeps its Yjs item**, whatever it says and wherever it now stands (`keepBlocks`). What someone else is typing in it is in that item. Which block is which goes by the node itself,
  then by where the change's steps take its first and last place, and only then, among what this change took out and put in, by what it says. y-tiptap compares what blocks say: a list was written again when an item left it, and of
  two empty lines the other one went.
- **Of what cannot all stay, the most lines do**: Yjs can neither move an item nor put it into another. A list that is split in two goes on in the longer half. Of two lines that are joined or change places, the one the person is
  not in keeps its item.
- A line split by Return goes on in its first half, unless that is empty.
- **What arrives late in a line that was written again is carried over** by the engine that wrote it (`LateLetters`), while the page is open there: also after "# ", "- " and "> ". Its old line is kept from being collected. An empty line
  that was taken away was not deleted with what someone begins to type in it: that goes to the line in its place.
- **Marks put on a line of two texts are put on the letters there are** (`writeSeam`); the letters were written again, and what someone typed among them was moved to the end.
- **A change is shown also when a container inside another is left without any line** and something drawn moves out of it (`replaceWithin` in `src/model.ts`): where the outer one starts is to be looked up before its blocks go. It threw, and the update was not shown.
- **An undo asked of a block is applied as it is** (`onBlock` in `src/session.ts`): its steps were done again as the person's own, and the page had all of it twice.

**What is still lost**, and when: letters that reach the server after your change, in a line that had to be written again, if the server collects deleted lines at once: it then has nothing to pass on. That is 5 in 100 of the letters in
the test below, 9 in 100 before. None are, if it keeps the deleted lines of a page while that is open (`isForgotten` in `packages/sync/src/collab/collab.ts` is that rule for the app's own copy). A whole new line or item someone adds
to a list at the moment you convert that list is lost in any case.

Tests: `packages/plume-yjs/test/kept-text.ts`, a random change of blocks while someone types a letter in every other line, in every order the two can meet.

**2026-12-29, a caret goes with its line when lines change places**

No recording changed. To port, a correction of "a caret whose line someone deletes" below (`caretWhereLineWas`, `saysAnothers` in `src/held-selection.ts`). Lines that change places are written by the words that differ, each in the
line that was there: of "First item" and "Second item" only the first words are new.

- **The caret's own line is the one that says all its line said and did not before the change**: the change put something in it or took something out. That its last word is new is asked only of a line that ends in the caret's.
- **Also where the letter beside the caret is still there**, when its line now says exactly what another said before.

Test: "a caret goes with its line when lines change places" in `packages/plume-yjs/src/selected-blocks.test.ts`.

**2026-12-29, what is drawn stays on its line after an undo**

No recording changed. To port: **an undo on a shared page moves what is drawn as someone else's change does** (`REREAD` in `src/decorations.ts`, `mappingOf` in `src/session.ts`): only what differs between the two pages counts as replaced. The
undo puts all of a list in again, and by its steps other people's carets went to the list's first line and highlights on lines that were as before went out. A host's carets are set again unless they are where the session has
them now, not where they were last set. Tests: `packages/plume-yjs/src/drawn.test.ts`.

An engine that cuts only some decorations again also does so for each that lay inside what a step replaced, though its line did not change.

**2026-12-29, what is drawn over the text moves with it**

No recording changed. Nothing to port for an engine that cuts every decoration again. One that does so only near what changed (`Decorations.sync`) has to do it for **what was drawn in the changed blocks before**, too: a change that
puts all of a list in again takes a caret in it to the list's start, though one line is new. Highlights stayed on lines they had left, and other people's carets were not drawn. Test: "what is drawn after any change" in
`src/decorations.test.ts`.

**2026-12-29, a caret whose line someone deletes, and which of two equal blocks is deleted**

No recording changed. To port, all in `src/held-selection.ts`:

- **The caret stays where its line was** (`caretWhereLineWas`): after the nearest element before it that is left and was there before the change, in what it was in, or further out. It went to the next line that said the same, or to the
  end of the page.
- **It goes with its words only where the change brought them**: one line, and no more, whose last word is new and that says, or ends in, all the caret's line said. So a moved line keeps its caret, one made a heading, and one joined to
  the line before. Where the line in its place starts with what stood before the caret, the caret keeps its place in it.
- **What is deleted is what was selected** (`elementsGone`): a change that only takes children away takes those elements, by where they stood. By content the last of the equal ones went, with what someone else was writing in it. Without
  any error too: for the first of two equal items of a list.
- **A caret is found by where its line stands** when the mapping has lost it to an error (`lineAt`).

Tests: `packages/plume-yjs/src/selected-blocks.test.ts`, from "a caret whose line someone deletes" on.

**2026-12-29, what someone adds inside a selection is not selected**

No recording changed. To port, for the rule of the entry below (`whatIsLeft` in `src/held-selection.ts`):

- **Blocks**: when someone adds a block between selected ones, only the run of selected blocks that holds the anchor's stays selected. Backspace took what they had just written.
- **Cells**: when someone adds a row or a column inside them, the selection goes from the anchor's cell to the one that takes in the most cells with none that was not selected (`headOfOwn` in `src/grid.ts`).
- Where the anchor's own is gone, the selected one nearest to it stands for it.
- **Which block it is goes by its Yjs item, not by what it says** (`find`). Only where all its first and last letters are gone, and it says something else now, are its words looked for in another's place: a web editor may write
  a moved block so. One beside it that said the same before the change is not taken for it: it was there, and not selected.
- **An object in a line is held by its element too** (an image, a link to a page, a formula): when someone deleted it, or put one before it, the one beside it became selected. Where it is gone there is a caret in its place.

Tests: `packages/plume-yjs/src/selected-blocks.test.ts`, from "a block someone adds between selected ones" on.

**2026-12-29, what is selected after someone else's change**

No recording changed. The rule: **after any change from elsewhere, what is selected is the same blocks or cells as before, fewer if some are gone, or a caret; never another block.** `selectHeld` in `src/held-selection.ts` owns it. To port:

- **Everything that shows the page again goes through it**: a change that is read, a page read once more when a missing update came or it fits again (`settle`), one read from its start after an error (`rerender`), and an undo.
  The last two let the change move the selection before, and it moved to the object that was next.
- **A caret does not become an object** either, where its line is gone (`caretNear`).
- **On a page with no line of text there is no place for a caret, so the first object is selected**, as when such a page is opened. It stands in: what was selected before is remembered, and the next change is judged by that. Else
  the object stayed selected once the page had lines again.
- **Blocks are found by the elements that are shown** (`shownBy`). A page that does not fit may have text beside its blocks, or a block the schema does not know. Counted, another block became the selected one.

Tests: `packages/plume-yjs/src/selected-blocks.test.ts`, from "selected blocks beside what is not shown" on. The rooms make such pages with `--stray`.

**2026-12-29, the engine on long pages**

No recording changed, and no page, answer or caret but where it says so and in one more: where comments overlap, a comment is "on" in the toolbar only when all of the selection has it, where it was before when a part had none. An engine that is fast enough already has nothing to port but the first two.

- **Bold over many lines is one step** (`src/mark-steps.ts`), with a range for each line, which its undo keeps apart: what someone puts between two of them is not made bold by an undo. An
  engine may keep a step for each line; the page and the undo are the same. A formula keeps its marks, as in ProseMirror.
- **A caret whose line someone deletes inside a list or a quote may land in a nearer line** (`packages/plume-yjs/src/positions.ts` looks in the innermost node that is still there). Some
  updates from a shared page have fewer patches, as the binding no longer keeps outdated nodes. The page is the same.
- Same answers, found without going over the page: comments' quotes (`src/quote.ts`), the toolbar (`src/format.ts`), find (`src/find.ts`, `src/decorations.ts`), a letter in one long list
  (`src/model.ts`), attribute defaults (`src/commands/behaviours.ts`), many lines put in at once (`src/session.ts`), and what is written to and read from a shared page: only the innermost
  node that changed (`changedIn`, `changedElements` in `packages/plume-yjs/src/binding.ts`).

**2026-12-29, a caret in a formula**

No recording changed. To port: **no caret stays inside a character in a formula either** (`betweenCharacters` in `packages/plume/src/line-change.ts`): it looked only at lines, and a formula is text in a line. The next
letter cut an emoji in two. Test: "no caret stays inside an emoji in a formula" in `packages/plume-lydie/src/session.test.ts`; the room `caret-in-an-emoji-in-a-formula.json`.

**2026-12-29, Return in a ticked task**

Recordings: + "Return at the start, in the middle and at the end of a ticked task: the tick stays with the first words", + "Return at the start, in the middle and at the end of a task that is
not ticked". To port: **`splitItem` with `attributes` gives them to the new item, and the old item's stay with the first of its words** (`splitItem` in `packages/plume/src/commands/basics.ts`). In the
middle and at the end the second item gets `attributes`; at the start, where the first is left empty, the first does. prosemirror-schema-list 1.6.0 copied them into both at the start and
in the middle, and 1.6.1 gives them to the second everywhere, which takes the tick off the task and leaves it on an empty line.

**2026-12-29, blocks and cells stay selected when someone else changes the page**

No recording changed: a shared page has none. To port (`packages/plume/src/held-selection.ts`, called from `packages/plume-yjs/src/positions.ts`; tests in
`packages/plume-yjs/src/selected-blocks.test.ts`; the rooms `blocks-selected-while-someone-types.json`, `a-selected-block-someone-deletes.json`, `cells-selected-while-someone-types.json`):

- **Selected blocks, cells and nodes are remembered by the elements they are stored in**, before a change and with each step of undo, and selected again as what they were. They became a selection of
  the text in them: the next Backspace left an empty line, and the next letter replaced the words.
- **What someone deleted of them is no longer selected**: blocks are the siblings that are left, with what someone put between them; cells are the ones from the anchor's to the head's, each end that is
  gone being the first or last one left. **When none is left there is a caret where they were**, after what was before them and is still there. y-tiptap selects the node after a deleted
  one, which the next Backspace then deleted.
- A block whose first and last letters are both gone, with exactly one sibling that is as it was, is that sibling: someone moved it, and its words were written into another's place.
- The line shown in a container without children is held by the container.
- Undo selects the blocks it brings back (Yjs's `redone`).

**2026-12-29, a page that cannot be read again is locked**

No recording changed. To port, in `packages/plume-yjs/src/binding.ts`:

- **A page is unlocked only once it is shown** (`settle`; corrects "an error while a change goes to or from Yjs stays there", below, which said that such a page is locked). It was
  locked after the error, and unlocked at the end of the same change: whether a page fits is asked of the page alone, and says nothing of what is shown. The next letter then deleted
  what the others had written. Now the page is read first, then unlocked, then shown; when either fails it is locked again, with the reason "the page could not be shown", until a
  change is shown.
- **While it is locked nothing is written, whatever the embedder does** (`applied`).
- **After an error what was found of the blocks before is asked again** (`supported`, `verdicts`): it may be from before the change.

Test: "a page that cannot be read after someone's change is locked until it can be" in `src/errors.test.ts`, with every read failing and with showing it failing.

**2026-12-29, a caret in a deep list whose line someone deletes**

No recording changed. To port: **looking for where the caret's line went keeps what it found in each block** (`findAbsolutePositionAfterStructuralChange` in `packages/plume-yjs/src/y-tiptap`). It has
four ways of looking and each went into the same block again, at every level: seven levels of list held the engine up for most of a second, twelve for minutes. The answers are the
same. The web editor's is inside y-tiptap, and is not asked beyond four levels of list: its caret goes to the nearest place. Test: "a caret in a deep list does not hold the engine up when its line
goes" in `src/errors.test.ts`; the room `caret-in-a-deep-list.json`.

**2026-12-29, last: Return over the end of a list, a paste beside a cell that spans, errors in the middle of a change**

Recordings: + "Return over the last items of a list with no line after them leaves a line there", + "Return over all the items of a list with no line after them leaves a line there". To
port:

- **Return over a selection that takes the last line with it puts a line in the nearest place that can hold one** (`splitBlockOrLine` in
  `packages/plume/src/commands/basics.ts`): from where the selection was, outward, before what follows there, else after the container. It was only asked of the innermost container, and
  a list's last items with a divider or an image after the list threw. With no place at all Return does nothing. `packages/plume-lydie/src/any-selection.test.ts` has every
  key over every selection of six pages.
- **Pasted cells are selected afterwards only where both corners are cells** (`insertCells` in `packages/plume/src/grid.ts`): beside a cell over several rows or columns a row may
  be short, and the selection threw. The caret goes near the first instead.
- **A table put in has the caret in its first cell, also in the place of selected cells** (`insertTable` in `packages/plume/src/commands/insert.ts`): the caret was counted from
  where the selection began, and with cells emptied before it that place was elsewhere, or past the end of the page, where it threw.
- **An error while a change goes to or from Yjs stays there** (`safely`, in `packages/plume-yjs/src/binding.ts`). One while the caret is noted costs the caret. One while a change is
  shown has the page read again from its start; if that fails too the page is locked, since writing what is shown would take the others' changes back. One while the
  page is written has all of it compared and written once more. It is logged with "plume: " before it, and a test that sees that has found a fault.
  `packages/plume-yjs/src/errors.test.ts` plants one at every place there is.

**2026-12-29, later: a caret at the start of a line, a place that is none, Enter on selected blocks in a list**

Recordings: + "blocks selected in a list stay selected when it is made another kind, and Enter leaves them". To port:

- **A list made another kind keeps the selection it had, whatever its kind** (`toggleList` in `packages/plume/src/commands/insert.ts`): selected blocks became a text
  selection with ends between the items, and the next Enter threw.
- **A caret at the very start of a line goes with the line's first letter** (`firstLetters` in `packages/plume-yjs/src/positions.ts`; refines "a caret whose line is still there
  stays in it", below). A line moved past another is written as new text in the old places, so the old line is still there, with other words. A caret further in went with its
  words already. Test: "a caret goes with its line when someone moves that up, also from its very start".
- **Another editor's caret at a place below zero is no caret** (`toAbsolute` in `packages/plume-yjs/src/binding.ts`). Web editors until now told of such places for a caret in
  the line shown in an emptied container, and looking one up throws.

**2026-12-29, shared pages: a line of two texts, a caret's own line, an emptied list**

No recording changed. All three are in `packages/plume-yjs`, with tests in its `test/host-suite.ts`. To port:

- **A line of two texts is left alone, and written text by text, whatever else changes on the page** (`writeSeam` in `src/binding.ts`, which
  replaces `writeLine`; `textChange` in `packages/plume/src/line-change.ts`). A change in the number of blocks went through `updateYFragment` for the
  whole page, which compared the line with its node, found two texts where the node has one, and joined them: what someone else typed in the second
  meanwhile was lost. `updateYFragment` now asks `writeSeam` first for each element it is to write, and `preservePrependedTextblock` takes such a line for equal
  to its node. Tests: "what the other types in it meanwhile is kept" (Return below, above, at the end and at the start of the line; a line deleted; a list made).
- **A caret whose line is still there stays in it** (`isThere` in `src/positions.ts`). y-prosemirror also looks for a line that says what the caret's line did,
  and went to one further down when someone typed in the caret's. That search is now only for a caret beside what is gone. Test: "a caret stays in its line when
  someone types in it and another line says the same".
- **An emptied container shown while updates were missing is read again once none is** (`bare` and `readAgain` in `src/binding.ts`): it was shown without a line
  and stayed so until the page was opened again. Test: "shows its line once an update that was missing elsewhere has come"; the room
  `emptied-while-updates-were-missing.json`.

- **No caret inside a character, also when only the selection was set** (`selectingCharacters` in `packages/plume/src/line-change.ts`): it passed over a transaction that
  did not change the page, and the binding puts carets back with such ones after an undo or someone else's update. What was typed then cut an emoji in two. Test: "a caret
  put inside an emoji from elsewhere is behind it, also when the page did not change" in `src/grapheme.test.ts`; the rooms `caret-put-back-in-an-emoji.json` and `-2.json`.

Not solved, in either engine: a line made another kind of block, or put in a list or a quote, is a new Yjs element with a copy of the text (an element keeps the name and
the place it was made with), so what someone else types in it at that moment is lost. `test.failing` "typed at the start of a line" in `host-suite.ts`.

**2026-12-30, input methods, corrections and other people's changes**

Recordings: 34 in both packages, `INPUT` in `test/input-scripts.ts`, and 9 for Lydie alone in
`packages/plume-lydie/test/input-scripts.ts`. A recording may have `assumed`: what of its input nobody has seen a keyboard send yet.
The engine's answer to that input is held all the same. To port:

- **A composition goes on through someone else's changes** ("A composition", above). In a shared page any change in the same line ended
  it, and the text it was turned into came beside it: "twoかん感". Tests: "an input method on a shared page" in
  `packages/plume-yjs/test/host-suite.ts`; + "someone else writes inside, right before and right after what an input method shows", +
  "someone else splits the line an input method composes in, before and after its text".
- **`delete` with the unit `character` takes an emoji whole**, in both directions: `\p{Emoji}` with a skin tone, a variation selector and a
  keycap, or tags, and more of them joined by U+200D; two regional indicators, counted in pairs from the first (`emojiAt` in
  `src/session.ts`, which looks at 64 units). Everything else as before, one code point: + "emoji from the picker come whole and go whole".
- **No node is in the document twice as one object, after any step of any recording** (`twinsIn` in `test/twins.ts`; the recorder checks
  it). Beside `duplicateBlock` and repeated cells (the entry below): the empty cells that fill a short pasted row, and those of several rows a
  table grows by, are made one by one. For an engine whose nodes are shared.
- **Two people who begin to type in one empty line** (`packages/plume-yjs`): the two texts they leave are not joined, and a letter is written into the one
  it is in (`writeLine`; `lineChange` in `src/line-change.ts` finds the change). `mergeNextYText` is not called at all. The mapping of the line and of all it is in is set to the
  new nodes. Tests: "two people in the same line".
- **Updates Yjs keeps back though it has all they need** (yjs#851, 13.6.33) are applied once more after each batch (`takeWaiting` in
  `packages/plume-yjs/src/collab-host.ts`): only where updates come out of order. An engine whose Yjs has no such fault needs nothing. Test: "letters that all
  arrived are all shown, in whatever order they came".
- **Where a caret goes, and no place inside a character** (above). Tests: "no place is inside a character", `src/grapheme.test.ts`.
- `markWritten` looks at each part a paste put in by itself, not at all from the first to the last, and counts an object in the line as the places it takes: signs
  after a formula were taken from the wrong letters, half an emoji with them: + "a heading with an emoji in a formula copied and pasted
  back: Markdown's signs after it become marks, the formula stays".
- Recorded, and no change to the engine: all the others.

**2026-12-29, copies that stay the same**

To port:

- Null in a node's attribute whose default is another value becomes the default, in a transaction appended after any that changed the document
  (`nullsAsDefaults` in `src/commands/behaviours.ts`, the last of the plugins, on every definition). Yjs stores no null, so everyone
  else read the default: + "pasted attributes that say nothing have the schema's default", + "a callout asked for with a kind of nothing is a note".
  In `packages/plume-yjs`: "whoever writes one, whatever its value, holds what everyone else reads".
- A block and its duplicate were one node object, and `packages/plume-yjs` finds a block's Yjs element by its node: a change to one was written to, and shown
  in, the other. Two parts. `duplicateBlock` puts in new nodes, all the way down, and so do pasted cells that are repeated (`copyOf` in
  `src/copy-of.ts`). And the binding, for a node that is on the page twice all the same, goes by where it is (`isTwin`). An engine whose nodes are shared (an
  `Rc`, an `Arc`) needs both; one that goes by place needs neither. Tests: the rooms `duplicate-then-type` and
  `duplicate-then-the-other-types`, "a block that is in the page twice as one node" in `test/binding-suite.ts`, and "a block and its
  duplicate, which are one node object in the editor" in `packages/plume-lydie/src/yjs.test.ts`.
- `packages/plume-yjs`: an element without any children, of a type that needs a line, is shown with what `fillBefore` puts in it (`emptyLineOf` in `src/empty-line.ts`), and nothing is
  written until someone changes that. Not while updates are missing, not for the roles `table` and `tableRow`, not when the filling holds no
  textblock, and only where the type takes the filling twice. A position in it is the element's own (`RelativePosition` with its id alone). The page
  fits, so it is not locked: "a container two edits emptied" in `test/host-suite.ts`.
- `moveBlock` changes nothing, and is handled, where the parent could not have the blocks in the new order (`canReplace`): an item begins with its
  line. It used to throw or to add an empty line: + "blocks moved to where their item cannot have them stay, and stay selected".
- `packages/plume-yjs`: `code` beside `reason`, in every answer and in `checkYjs` ("Shared pages: why one is read-only", above).

**2026-12-28, a block selected by Escape, pages that fit again, and what a paste may leave**

To port:

- The standard keymap: `Shift-Enter` begins with `enterBlocks`, and `Mod-Backspace` and `Mod-Delete` are `deleteBlocks`: +
  "Shift-Return after Escape: the caret at the block's end, and nothing is replaced", + "Mod-Backspace and Mod-Delete after
  Escape delete the block, and undo brings it back". The generated definitions have it.
- Recorded, and no change to the engine (the web does the same now): + "Up and Down after Escape: the block beside is selected, and none past the
  first and last", + "a table selected by Escape: letters and an input method do nothing, the keys are a block's".
- Content on the clipboard is put right as "put right" above says it: a node cut open where it holds nothing is filled in,
  the whole is read again until it stays, and a paste that would leave a page that does not fit is refused: + "pasted
  content cut open where it holds nothing is closed, and one lifted out is whole", + "pasted cells and columns cut open where
  they hold nothing leave a page that fits".
- `packages/plume-yjs`: a page is not judged while updates are missing, and one that did not fit can be edited again once
  it does (its `AGENTS.md`, "A page that does not fit is locked, not repaired"). While updates are missing (Yjs's
  `pendingStructs` or `pendingDs`) a page that does not fit answers `editable: false`, `reason: null`, `gap: true`. After every
  Yjs transaction on a locked page it is asked again, of the shared fragment alone: when it fits, the session gets all of
  it, `editable` is what the page was opened with, `reason` is null, and `yjs` has what this side changed meanwhile, which is
  sent only now (an undo can leave a page unfit). `checkYjs` says "updates the page builds on are missing" for a page that does not fit yet. "reading the page changed it" stays for
  good. Tests: "a page that does not fit the schema for a while" in `test/host-suite.ts`, and "two people type in an
  empty cell, one turns its line into a list, and the list comes first" in `packages/plume-lydie/src/yjs.test.ts`.

**2026-12-28, the keys on selected cells**

To port: `enterCells` first in the chain of Shift-Return too (`withGrid`), `nextCell` with every cell selected, and
`selectCells` at the table's edge.

- Shift-Return with cells selected does as Return: + "cells selected and Shift-Return: their text stays, the caret at the
  end of the last of them".
- Tab with every cell selected goes to the first cell and adds no row: + "cells selected and Tab: every one of them goes
  to the first cell, some to the one after".
- A Shift-arrow with cells selected and no cell that way changes nothing, and is `handled: true`, where it was false: +
  "cells selected and Shift with an arrow, in each direction".
- Recorded, and no change to the engine: + "cells selected and Shift-Tab: the cell before", + "cells selected and an arrow,
  in each direction", + "cells selected and Escape selects
  the table, Mod-a the page", + "cells selected and Delete: some are emptied, with every one the table goes".

**2026-12-28, shared pages**

To port, all three from what the Rust port of `packages/plume-yjs` found; it has them as the JavaScript had. Each is a
test of `packages/plume-yjs/test/host-suite.ts`.

- A page's first change is written also when it empties the page: only while the fragment has no children is an empty page
  not written ("everything deleted right after opening is deleted, and undo brings it back", "a page nothing has arrived
  for writes nothing for an empty view, and takes what comes whole", "half a page that is emptied takes away only the
  half that was there").
- The Update a `transact` or `setDecorations` answers in the middle of a dispatch or a batch has no `find`: the one that
  ends it has ("with a find open, the page may get shorter than where its matches were").
- A selection whose place in the fragment is past the page's end, in text left out of it, counts as not found; one that is
  no text selection is then left where the change puts it ("content that spoils the block the selection is in stops
  editing, and throws nothing").

**2026-12-28, selected cells**

To port: the built-in `enterCells`, first in the chain of Return where tables are grids (`withGrid`), and the lines of
plain text in `cells`. The other three below held already.

- Return with cells selected no longer clears them: + "cells selected and Return: their text stays, the caret at the end
  of the last of them".
- Several lines of plain text pasted over selected cells stay lines, where they were joined with a space: + "every cell
  selected and something pasted: lines stay lines, cells fill the table", + "lines pasted over selected cells are
  paragraphs where a cell holds several".
- Recorded, and no change to the engine: + "every cell selected and a letter typed: it takes the place of their text, and
  undo gives it back", + "every cell selected and Backspace: the table goes, and undo gives it back", + "every cell
  selected and an input method: what it commits takes the place of their text".

**2026-12-28, Return on a selected block, and names every object has**

- `enterBlocks` also takes a block selected as a node (`node` selection of a block that is no atom), and leaves the
  selection when the text it would go to is in a closed container that is no toggle: + "Return after Escape: the caret
  at the block's end, in a list, code and a quote too", + "Return after Escape in a table: the caret at the end of its
  last cell", + "Return after Escape on a toggle goes to its line, on
  a closed callout does nothing".
- An entity in pasted HTML that is no known name stays as written, `&constructor;` too: + the cases in
  `src/html/cases/entity-named-as-an-object-property.json`.
- A command or event nobody defined is `handled: false`, whatever its name: + "commands named as what every object has
  are unknown".

**2026-12-28, the phone and the web agree**

- An `edit` with whole blocks selected does nothing: "blocks selected by their handles, and typing over them", "typing
  after Escape selected the block", "an input method over selected blocks", "a composition ends where it is when blocks
  are selected or the caret goes elsewhere", + "one block selected by its handle or by Escape: letters do nothing, Delete
  removes it".
- The marker that closes a callout around the caret moves the caret out: "a callout made closed is open in the view
  while the caret is in it", "a callout made closed: its marker closes it around the caret, Return twice leaves it", "a
  closed callout shows a fold row, tapping it unfolds, the marker folds again", "a callout folded around the caret:
  nothing it hides is typed in or deleted", + "a callout closed around the caret: past one that is closed, and a
  toggle", + "a callout closed by a command keeps the caret, and nothing it hides is typed in or deleted".
- The rule kind `autolink`, which Lydie's `link` rule is now (`link` stays in the format): "addresses typed, ended by a
  space or by Return", "links, math and notes typed in a line, and an address linked by the space after it", +
  "addresses typed: what the web refuses, brackets, and code", + "an address linked as it is typed is part of the
  typing: undo, Backspace, a line break", + "a space typed at the end of a link is not in it".
- Pasted text: a name with a port and no scheme is no address: "addresses pasted as text become links, but nothing that
  only looks like one".
- HTML ends at the comment `EndFragment`: + "HTML pasted: spaces at the edges of a phrase, of a line, and of the
  clipboard's fragment".

**2026-12-27, pasting as on the web**

- `markWritten` in `paste`, and `linkOverSelection` takes any address: "Markdown's marks pasted as text become marks, and
  undo takes all of it back", "addresses pasted as text become links, but nothing that only looks like one", "what is
  pasted into code or copied in the editor keeps its characters".
- `trailingParagraph` added without a change of the document is no step to undo (a test in
  `packages/plume-lydie/src/session.test.ts`).
