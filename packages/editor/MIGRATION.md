# The web editor on Plume's preset

The web editor is TipTap 3's view, schema and menus. What a key, a typed rule or a command does to
the document is `@lydie/plume`'s `lydiePreset`, the definitions the native editors run, installed
into TipTap's view by `@lydie/plume-web` (`src/extensions/plume.ts`). This file says what comes
from the preset, what stays here and why, and where the two editors differ.

## From the preset

- Typing rules, all of them, each its own undo step that Backspace right after it takes back.
- Keys: marks, undo and redo, Return, Shift-Return, Backspace, Delete, Tab, Shift-Tab, Escape, the
  arrows (out of a container's last block, past a closed toggle, out of code, on selected blocks),
  Notion's shortcuts, Mod-k with a host link editor.
- Commands, as thin calls (`plumeCommand`): every one the menus, toolbars and node views use to
  change blocks or marks, except links and tables (below). TipTap's `setParagraph`, `setHeading`,
  `toggleHeading`, `toggleBulletList`, `toggleOrderedList`, `toggleTaskList`, `toggleBlockquote`,
  `setCodeBlock`, `toggleCodeBlock`, `setHorizontalRule` and `insertTable` are the preset's too.
- Selected blocks: `BlockSelection` is Plume's class, with the keys on it and what a Shift-click
  selects (`extendBlocks`).
- The line below a container's last block, for arrows and clicks (`lineAt`, `closedEnds`), the
  trailing paragraph, and the caret kept out of a closed toggle.
- Markdown's marks and addresses in what is pasted (`markWritten`, `linkOverSelection`), instead of TipTap's
  paste rules and `linkOnPaste`.
- Plain-text paste, and a heading pasted into a list item's, to-do's, quote's or toggle's line
  (`headingAsLine`).
- Toolbar state (`editorFormat`), "Turn into", wiki link and embed text (`parseWikiLink`,
  `wikiLinkLabel`, `wikiLinkSource`), `isToggle`, `MAX_COLUMNS`, and which embeds are images
  (`isImageTarget`, which plugins/links gets through `@lydie/plugin-api/editor`).
- What the preset asks of the host: opening a wiki link, the link editor, a new sub-page (Mod-Alt-9,
  the `/` menu's Page and the `+` menu), answered through the command `respond`.

The preset is made with `lydiePreset(schema, { fold: "editor", mac, blocks })`: folds are written
`open`/`closed`, and `blocks` says how the web selects a whole table (all its cells) and what
Escape selects (the block as a node). TipTap runs keymaps by priority, then by place in the
extension list, so each family of keys has a router that hands the key to the preset at the place
the TipTap bindings it replaced had. An open menu gets the arrows, Return and Tab first.

## What stays here, and why

Needs the DOM:

- The mouse: hit-testing a Shift-click and a click below a block, the marquee (it measures blocks),
  the drag handle, drops and their line, column and table resizing.
- Drawing: node views, the tint on selected blocks and dragged ones (`prosemirror-view`
  decorations), code colours, KaTeX, collaborators' carets.
- The arrows into math. The web hides a formula's source until the caret is in it, so the browser
  would skip it; on the phone a formula is an object the caret never enters.
- Arrows, Home and End from a selected inline node: they set up a move the browser then makes.
- HTML paste: the browser's parser with the schema's parse rules.

Needs something the engine leaves out on purpose:

- The schema's TipTap nodes. The schema belongs to `@lydie/markdown`, which gives the phone
  `hostedSchema`; `schema.test.ts` holds the two equal. What the nodes here add is HTML.
- Tables beyond `insertTable`: moving between cells, selecting them and the row and column menu are
  `prosemirror-tables`, whose `CellSelection` its mouse handling, cell paste and repair of merged
  cells need. The preset's grid (`tables: "grid"`) has the same keys for the phone, tested against
  this schema in plume-web. Two implementations until the web draws tables without that package.
- Links: autolinking bare domains needs linkifyjs and its list of top-level domains (the preset
  links what starts with a scheme or `www.`), and `setLink` refuses unsafe schemes.
- The `/`, `[[` and `+` menus: TipTap's Suggestion and React.

A choice that differs on purpose:

- Typing with a block selected goes to its end (`EscapeSelectsBlock`), and with several selected
  does nothing; on the phone it replaces them.

## Could run on the engine, not moved

- Find in page (`plugins/editor-view/src/find.ts`): the engine's `Finder` has the same rules (any
  case, across marks, a wiki link by its label). It needs `Finder` exported and a plugin that turns
  its matches into `prosemirror-view` decorations. It also opens folds, which this one does not.
- Comment anchors (`plugins/threads/src/text.ts`): the engine's `readDocument`, `findQuote` and
  `quoteOf` do the same. The web uses `@lydie/contract`'s `findQuote` and `describeQuote`, which
  `@lydie/runtime` runs too, so moving would leave those two with different code. Better to test
  the engine's against the contract's.
- The placeholder: the engine's comes from the Session, which the web does not have. "Heading N" is
  written in both.
- Code colours (`highlightCode`): the web's highlighter guesses languages and works in the
  background, which `tokens` has no room for.

## Differences from the TipTap editor before

Covered by `src/extensions/plume.test.ts`, `block-selection.test.ts` and plume's
`lydie/blocks.test.ts` unless marked:

- Changing a list's kind keeps the selection; TipTap lost it for a selected item, and for text
  selected from a nested item to past its list.
- A divider put over a selection that ends in a list item or cell leaves one empty line there, not
  two (no test).
- An open menu gets Return, Backspace, Tab and the arrows before toggles and code blocks do (no
  test).
- Mod-Enter beside a wiki link in an editor without `onOpenWikiLink` does nothing; it used to fold
  the callout around it. Every host in the app passes one (no test).
- TipTap's `keyboardShortcut` command keeps only document steps, so a test that needs what a key
  asks of the host presses a real keydown.
