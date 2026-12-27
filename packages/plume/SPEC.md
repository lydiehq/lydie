# Plume definitions, version 1

A definition is one JSON document that says what an app's blocks are and how they are edited. An
engine reads it and needs no code from the app. This file is the contract; `src/definition/format.ts`
has the same as TypeScript types, `definitions/schema.json` as a JSON Schema, `definitions/standard.json`
is a whole one, and the recordings in `conformance/` say what an engine must do with it.

```jsonc
{
  "plume": 1, // the version of this format; an engine refuses another
  "name": "notes",
  "schema": { "topNode": "doc", "nodes": {}, "marks": {} },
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
- **Order counts** in `schema.nodes` and `schema.marks` (content is filled in and marks are sorted by
  it), in every chain of steps, in `rules`, `paste`, `always`, a style's `marker` and a fold's
  `values`. A reader must keep the order of an object's members in `schema.nodes`, `schema.marks` and an
  `html`'s `attributes`. It does not count anywhere else.
- **Text** is UTF-16. Lengths and offsets count code units.
- **Patterns** (`match`) are ECMAScript regular expressions without flags, so without `u`: `.` and
  `[^x]` match one code unit, `\w` is `[A-Za-z0-9_]`, `\d` is `[0-9]`, and `\s` is ECMAScript's white
  space and line ends (with U+00A0, U+FEFF and the Unicode space separators). Case counts.
  Lookahead and lookbehind may be used. A pattern ends in `$`, the caret.
- An unknown member anywhere is an error. So is a name (of a node, a mark, an attribute, a command
  in `track`) that is not there. An engine reports every problem with its path, such as
  `commands.bold[0].mark: the schema has no mark "strong"`.
- An app may load a definition on a schema it has already instead of the document's. Then steps,
  rules and blocks that name what that schema lacks are left out, a chain left empty does nothing,
  and only the other problems are errors.

## `schema`

ProseMirror's node and mark specs, by name: `content`, `marks`, `group`, `inline`, `atom`, `attrs`
(`default`, and `validate` as a type name), `selectable`, `draggable`, `code`, `whitespace`,
`defining`, `definingAsContext`, `definingForContent`, `isolating`, `linebreakReplacement`,
`tableRole`; for marks `attrs`, `inclusive`, `excludes`, `group`, `spanning`, `code`. Content expressions
are ProseMirror's.

## `roles`

The built-ins know nodes and marks by what they are for. A role gives the schema's name for it; a
built-in whose role is not filled does nothing. Some read or write attributes, by these names:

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

**HTML** (`html`) is the element a node is on the clipboard: `tag`, `type` (its `data-type`, by which it is read
back), `attributes` (by the node's attribute: `data`, the name after `data-`; `as`: `json`, `number` (above 0), or
`fold`, written as `open` and `closed`; `or`, for one that is missing; `always`, to write an empty one),
`content` (the blocks are in a `<div>` of their own with this attribute, or `""` for none), `caption` (`{ data,
text }`, shown by other apps before the content, not for a toggle), `text` (what other apps show; the
node's own text without it) and `textAttribute` (the attribute the element's text, or its `data-source`, is
read into). A node with a role StarterKit has is written as HTML has it and needs none.

## `commands` and `keys`

A command is a chain of steps, tried in order until one applies; each is a built-in by name (`do`) with its
parameters. A command is asked whether it can run, and run, by the same chain. A key has `key`, a chain, and
optionally `only`: `apple` or `other`, the keyboards it is bound on. Names are `Mod-Alt-Ctrl-Shift-`, then the
key (`a`, `Enter`, `ArrowUp`, `Space`); `Mod` is Cmd on Apple's and Ctrl elsewhere. A key may be bound once on each.

**Parameters** are names of nodes, marks and attributes, words, numbers, and **values**: any JSON, or
an argument of the command, `{ "arg": name, … }`:

- `alone: true`: the argument may be the command's whole argument instead of a member of it.
- `type`: `string`, `number`, `integer` (a fraction is cut off; both take a decimal number in a text),
  or `fold` (any of the node's words for open and closed, written in the first pair; null stays). One of
  another type counts as missing. Without a type it is taken as it is.
- `min`, `max`: a number is brought into them.
- `or`: used when it is missing; without it the attribute is left out and has its default.
- `required: true`: the step does not apply when it is missing; `"filled"`: nor when it is empty.

An object that has a member `arg` (in a rule `group`) or `value` and is meant as it is, is written
`{ "value": … }`. `attributes` is an object of values by attribute.

"Block" below is a textblock, "the caret" an empty selection. A step that does not apply changes nothing.

### Any schema

| Step                                                                                                                                                              | Parameters                            |                                                                                                       |
| ----------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------- | ----------------------------------------------------------------------------------------------------- |
| `take`                                                                                                                                                            |                                       | applies and does nothing: the key goes no further                                                     |
| `undo`, `redo`                                                                                                                                                    |                                       |                                                                                                       |
| `selectAll`                                                                                                                                                       |                                       |                                                                                                       |
| `selectBlockText`                                                                                                                                                 |                                       | the text of the caret's block, unless it is selected or empty                                         |
| `selectBlock`                                                                                                                                                     |                                       | the top-level block around the selection as a whole                                                   |
| `extendBlocks`                                                                                                                                                    | `direction`: `up`, `down`             | with blocks selected, moves the end of the selection by one                                           |
| `extendBlocksTo`                                                                                                                                                  | reads `pos`                           | with blocks selected, up to the one at a position                                                     |
| `moveBlockSelection`                                                                                                                                              | `direction`                           | with blocks selected, the block beside them alone                                                     |
| `enterBlocks`                                                                                                                                                     |                                       | with blocks selected, the caret at the end of the first                                               |
| `deleteBlocks`                                                                                                                                                    |                                       | with blocks selected, removes them                                                                    |
| `deleteSelection`, `joinBackward`, `joinForward`, `selectNodeBackward`, `selectNodeForward`, `newlineInCode`, `exitCode`, `createParagraphNear`, `liftEmptyBlock` |                                       | as in `prosemirror-commands`                                                                          |
| `deleteEmptyBlock`                                                                                                                                                |                                       | the caret's empty block                                                                               |
| `splitBlock`                                                                                                                                                      |                                       | as there; the new block types with the marks the caret had, but a link's                              |
| `lineBreak`                                                                                                                                                       |                                       | role `lineBreak`; not in code                                                                         |
| `toggleMark`                                                                                                                                                      | `mark`                                | a selection partly marked gets it all over                                                            |
| `setLink`                                                                                                                                                         | `mark`, `href`                        | on the selection; without an address the link is removed                                              |
| `editLink`                                                                                                                                                        | `mark`                                | asks the host (`editLink`, `{ href }`) about the selection or the link at the caret, which it selects |
| `setBlock`                                                                                                                                                        | `node`, `attributes`?                 | as `setBlockType`                                                                                     |
| `setBlockClearing`                                                                                                                                                | `node`, `attributes`?                 | keeps the block's own attributes, and lifts it out of what cannot hold the node                       |
| `toggleBlock`                                                                                                                                                     | `node`, `attributes`?                 | `setBlock`, or a paragraph when the first block selected is one already                               |
| `switchBlock`                                                                                                                                                     | `node`, `attributes`?                 | `setBlockClearing`, or a paragraph when such blocks cover the selection                               |
| `toggleList`                                                                                                                                                      | `list`, `item`                        | wraps in the list; another list around becomes it, the same is left                                   |
| `switchList`                                                                                                                                                      | `list`, `item`                        | the same, nested lists converted too and joined with neighbours of the kind                           |
| `toggleWrap`, `switchWrap`                                                                                                                                        | `node`                                | wraps, or lifts out when the caret is in one (`toggle`) or they cover the selection (`switch`)        |
| `toggleWrapWith`                                                                                                                                                  | `node`, `attributes`?                 | wraps, or lifts out of one with the attributes given                                                  |
| `wrapIn`                                                                                                                                                          | `node`, `attributes`?                 |                                                                                                       |
| `liftFrom`                                                                                                                                                        | `node`                                | lifts out, when the selection is in one                                                               |
| `insertNode`                                                                                                                                                      | `node`, `attributes`?, `text`?        | in place of the selection                                                                             |
| `insertBlock`                                                                                                                                                     | `node`                                | the caret goes into the block after it, made when there is none                                       |
| `insertBlockAtLine`                                                                                                                                               | `node`                                | the same; at the start of a line above it, in place of an empty one                                   |
| `toggleAttribute`                                                                                                                                                 | `node`, `attribute`                   | on the nearest such node around the caret                                                             |
| `openNode`                                                                                                                                                        | `node`, `where`: `selected`, `beside` | asks the host to follow it (`openLink`)                                                               |
| `duplicateBlock`                                                                                                                                                  |                                       | the selected blocks, or the caret's, once more below                                                  |
| `moveBlock`                                                                                                                                                       | `direction` (a value)                 | past the block beside; applies at an edge too                                                         |

### Lists

| Step                            | Parameters            |                                                                                |
| ------------------------------- | --------------------- | ------------------------------------------------------------------------------ |
| `splitItem`                     | `item`, `attributes`? | as `splitListItem`, marks kept as in `splitBlock`                              |
| `sinkItem`, `liftItem`          | `item`                | as `sinkListItem` and `liftListItem`                                           |
| `listBackspace`                 |                       | at an item's start lifts it; after a list joins its last line                  |
| `listDelete`                    |                       | at an item's end joins the next item's line                                    |
| `hoistBranchingList`            |                       | Delete before a nested list whose items have blocks of their own moves them up |
| `indent`, `outdent`             |                       | at an item's start sinks or lifts it; else types a tab, or removes one         |
| `indentBlocks`, `outdentBlocks` |                       | the same on selected blocks, which stay selected                               |

### Code, quotes and lines below

| Step                                     | Parameters  |                                                                                                                                                                                                    |
| ---------------------------------------- | ----------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `codeBlockExit`                          |             | Return after two empty lines at the end of a code block leaves it                                                                                                                                  |
| `codeBlockBackspace`                     |             | an empty one, or the document's first, becomes a paragraph                                                                                                                                         |
| `codeBlockArrowUp`, `codeBlockArrowDown` |             | out of one at the document's start, or at its own end                                                                                                                                              |
| `quoteBackspace`                         |             | a later block leaves the quote; one after a quote joins it                                                                                                                                         |
| `clearFirstBlock`                        |             | an empty first block becomes a paragraph                                                                                                                                                           |
| `lineBelow`                              | `atEnd`?    | a line at the end of a container whose last block has none after it (code, an object, a table, a closed fold); with `atEnd` only from the block's end. It is no undo step and goes when left empty |
| `lineAt`                                 | reads `pos` | the same at a position                                                                                                                                                                             |

### Folds and toggles

| Step                                     | Parameters                                 |                                                                                                |
| ---------------------------------------- | ------------------------------------------ | ---------------------------------------------------------------------------------------------- |
| `toggleEnter`                            |                                            | Return in a toggle's line: closed, another toggle; empty, a paragraph; at the start, one above |
| `toggleBackspace`                        |                                            | at the line's start: no toggle any more, its blocks stay                                       |
| `backspaceAfterFold`, `deleteAtFoldEdge` |                                            | join lines across the edge of a container that folds, never two containers                     |
| `indentIntoToggle`, `outdentFromToggle`  |                                            | blocks after a toggle into it, or out of it                                                    |
| `arrowPastFolds`                         | `direction`: `up`, `down`, `left`, `right` | past what a closed toggle hides                                                                |
| `setFold`                                | reads `pos`, `open`                        |                                                                                                |
| `toggleFold`                             |                                            | the nearest container around the caret that folds                                              |
| `toggleAllFolds`                         |                                            | closes all, or opens all when all are closed                                                   |
| `toggleToggle`                           |                                            | makes the block a toggle, or undoes the one around it                                          |

### Turning blocks into others

`turnInto` (`type`, a value; reads `range`, `{ from, to }`) makes the selected sibling blocks one of
`paragraph`, `heading1` to `heading3`, `bulletList`, `orderedList`, `taskList`, `toggle`, `codeBlock`,
`blockquote`, `callout`, `toggleHeading1` to `toggleHeading3`: each block's line becomes the new one's, what hangs
under it comes along. `turnIntoText` lifts the block out of every list and makes it a paragraph.

### References, pages and columns

| Step              | Parameters                                                      |                                                                                             |
| ----------------- | --------------------------------------------------------------- | ------------------------------------------------------------------------------------------- |
| `insertReference` | `node`, `whole`?; reads `target`, `heading`, `blockId`, `alias` | from attributes, or a text, read as a reference; with `whole` a `target` alone is read too  |
| `lineIntoPage`    | `request`                                                       | asks the host for a page (`request`, `{ title }`, with an id); the answer replaces the line |
| `insertPage`      | `request`, `title` (a value)                                    | the same, for a page linked at the caret                                                    |
| `respond`         | reads `id`, `value`                                             | the host's answer: a node as ProseMirror JSON, or null                                      |
| `insertColumns`   | `count` (a value), `max`                                        | two to `max` columns after the top-level block, or in place of an empty one                 |

### Tables

| Step                       | Parameters                                                                       |                                                                                              |
| -------------------------- | -------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------- |
| `insertTable`              | reads `rows`, `columns` (or `cols`), 3 each; `header` (or `withHeaderRow`), true |                                                                                              |
| `nextCell`, `previousCell` |                                                                                  | selects the cell's text; `nextCell` adds a row after the last                                |
| `lineBreakInCell`          |                                                                                  | in a cell that holds one paragraph                                                           |
| `deleteCells`              |                                                                                  | with cells selected, empties them, or removes the table when all are                         |
| `arrowInTable`             | `direction`                                                                      | `up`, `down`: the cell above or below, or out of the table; with cells selected, beside them |
| `selectCells`              | `direction`                                                                      | from a cell's edge, or growing the selection                                                 |

Positions (`pos`, `range`) are ProseMirror's, for hosts that run the engine in an editor of their own.

## `rules`

A rule runs after text was typed, on the text of the block before the caret, at most its last 500 code
units, with U+FFFC for an inline node without text. It does not run in code (a block with `code`, a mark with `code` or
the role `code`), with a selection, or while an input method composes. The first rule whose pattern matches and that
applies is the only one. It is an undo step of its own, and Backspace right after it takes it back. Return
runs the rules on a line end typed at the caret first; one that takes it in replaces Return.

`attributes` are values by attribute, or taken from the match: `{ "group": n }` is the text of a group, or
`or` (null without it) when it is missing or empty; `as`: `length`, `integer`, `lowercase`, or `fold` (`+` open, else
closed, in the node's words); `is`: true when the group is exactly this text.

| Kind           | Parameters                                               |                                                                                                                                                            |
| -------------- | -------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `textblock`    | `node`, `attributes`?                                    | removes the match; the block becomes the node                                                                                                              |
| `wrap`         | `node`, `attributes`?, `continues`?                      | removes the match and wraps the block, joined to the same node before it; with `continues`, a numbering attribute, only when the number goes on from there |
| `mark`         | `mark`                                                   | group 1 is the text with its delimiters and ends the match, group 2 the text: the delimiters go                                                            |
| `replace`      | `node`, `attributes`? or `reference`?, `range`?, `text`? | the group `range` (or all) becomes the node, with the group `text` as its text, or its attributes read from the group `reference`                          |
| `replaceBlock` | `node`, `reference`                                      | a block that is only the match becomes the node; the caret goes on after it                                                                                |
| `rule`         | `node`                                                   | puts the node before the block and removes the match                                                                                                       |
| `convert`      | `node`, `from`, `attributes`?                            | removes the match; the nearest `from` around becomes the node, else the block is wrapped                                                                   |
| `link`         | `mark`, `not`?                                           | group 1, an address, is linked (`https://` before `www.`), unless it holds the mark or `not`                                                               |

## `track`, `always`, `paste`, `decorations`

`track` names the commands whose availability every update reports. Such a command must not depend on where in
its block the caret is.

`always` keeps true after every change: `trailingParagraph` (the document ends in the schema's default block),
`caretOutOfFolds` (the caret does not stay in what a closed toggle hides), `pendingPages` (needed by
`lineIntoPage`, `insertPage` and `respond`), `unusedLineBelow` (needed by `lineBelow` and `lineAt`).

`paste` is tried in order before the default: `cells` (into a table's cells), `headingIntoLine` (a heading pasted
into the line of an item, quote or toggle is its text), `linkOverSelection` (an address links what is selected).

`decorations` lists the groups the page may have. `find` and `placeholder` are the engine's; the host sets the
others by name. `syntax` may name the `node` whose text is coloured and the attribute with its `language`. A
highlighter is the app's: it sends the tokens as decorations of that group.
