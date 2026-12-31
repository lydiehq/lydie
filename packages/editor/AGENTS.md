# AGENTS.md - @lydie/editor

TipTap 3 extensions whose schema is the contract with `@lydie/markdown`, plus a React `<LydieEditor>`.
Licence: MIT.

## May depend on

`@lydie/markdown`, `@lydie/plume` and `@lydie/plume-web` (the shared editing behaviour, see
"Plume" below). `client/scripts/check-boundaries.ts` is authoritative and runs in CI. Not
`@lydie/ui`: menus and toolbars are render slots the host fills with `@lydie/ui` components.

## Rules

- The schema is a contract. Node/mark names and attributes are pinned by `src/schema.test.ts` and its
  snapshot (`src/__snapshots__/schema.test.ts.snap`). Change them only together with
  `@lydie/markdown`, then update the snapshot (`bun test -u`) in the same change.
- Every node and mark must round-trip through `@lydie/markdown`. TipTap's own extensions are narrowed
  (`core-overrides.ts`) so no attribute exists that Markdown cannot store.
- The headless part (`createLydieExtensions`, `getLydieSchema`, everything in `src/extensions`) must
  not touch the DOM at import time; `getLydieSchema()` runs in Node and workers. React lives in
  `src/react`, and node views are injected through the `nodeViews` option.
- No data access: the `[[` popup calls the host's `searchDocuments(query)`.
- Positioning: floating-ui only (TipTap's BubbleMenu/DragHandle and the suggestion popups). No tippy.
- Every user-visible action is an operation defined with `defineOperation` in `@lydie/contract`.

## Schema

Nodes: `doc, paragraph, text, heading(level), bulletList, orderedList(start), listItem, taskList,
taskItem(checked), blockquote, codeBlock(language), horizontalRule, hardBreak, image(src, alt,
title), table, tableRow, tableHeader, tableCell (both colspan, rowspan, colwidth, align),
callout(kind="note", title=null, fold=null|"open"|"closed"), wikiLink (inline atom: target,
heading, blockId, alias), embed (block atom: target, heading, blockId, alias), mathInline (inline, content text*), mathBlock
(block, content text*), footnoteReference (inline atom: label), footnoteDefinition (block+: label),
directive (block+: name, attrs: Record<string,string>), columnList (block, column+), column
(block+: width=null, percent of the row), rawBlock (block atom: source), rawInline (inline atom:
source)`. Marks: `bold, italic, strike, code, link(href, title), highlight`.

The code mark excludes only itself (TipTap's excludes every mark), as in @lydie/markdown, so
``[`x`](url)`` keeps its link. `embed` carries the same attributes as Markdown's; `embedSource(attrs)`
rebuilds the text between the brackets (what `renderEmbed` gets as `target`, and what embeds
stored before the split still hold whole in `target`); typed and `insertEmbed({ target })` embeds
are split with `parseWikiLink`.

Still different from @lydie/markdown (LYD-156; both need a migration of stored Yjs documents):
`image` is a block node, and table cells take `block+`, not one paragraph. Saving copes with the
first: @lydie/markdown writes a block image as a paragraph of its own (`normalizeForMarkdown`).

Choices the Markdown side must know: `image` is a block node (TipTap default, as in v1); math
source is the node's text content, not an attribute; footnotes carry `label` (not in the original
list, but needed); `callout.fold` maps `+` → "open", `-` → "closed"; `directive` and `callout` hold
`block+` (an empty directive gets one empty paragraph); `tableRow` content is
`(tableCell | tableHeader)*`; heading levels 1–6; `columnList`/`column` are `::::columns` /
`:::column{width="40%"}` (any other shape of that directive stays a `directive`).

## Public API (`src/index.ts`)

Headless:

- `createLydieExtensions(options)`: the full extension set. Options: `placeholder` (empty
  paragraphs; an empty heading shows "Heading N" instead),
  `collaboration: { document: Y.Doc, field?, awareness?, user?, renderCaret?, renderSelection?, onFit? }`
  (disables local undo; `awareness` adds collaboration carets), `slashItems` (array or getter),
  `slashRender`, `searchDocuments`, `wikiLinkRender`, `onOpenWikiLink`, `onOpenLink`,
  `createSubPage(title) => Promise<WikiLinkSuggestion | null>` (the host creates a child of the open
  document; enables Mod-Alt-9 and the `+` menu), `pageRender` (the `+` menu), `nodeViews`,
  `extensions` (extra, e.g. from plugins).
- `getLydieSchema()`, `describeSchema(schema)`, `LYDIE_NODE_NAMES`, `LYDIE_MARK_NAMES`.
- `parseHtml(node)` (`html.ts`): a DOM node as a Lydie document (JSON) through the editor's parse
  rules, as pasting reads HTML. Needs a DOM when called, not when imported.
- `htmlToMarkdown(html)` (`html.ts`, also `@lydie/editor/html`): HTML as Lydie Markdown, for the
  web clipper and importers (the host's `app.editor.fromHtml`). Parses into an inert `<template>`
  (needs `document`), then `normalizeHtml` (`html-normalize.ts`) rewrites web markup into what the
  parse rules read: MathML (Defuddle's `data-latex`, TeX annotations, KaTeX, MathJax, Wikipedia;
  `mathml.ts` rebuilds LaTeX when the page has only MathML) → math; Defuddle's, GitHub's and
  Pandoc's footnotes → footnotes without backrefs; `[data-callout]` and GitHub alerts → callouts;
  `<details>` → a foldable callout titled with its summary; `<dl>` → a list of `**term**: definition`;
  `<figcaption>`/`<caption>` → an italic line; spanned tables → full rows (layout and gallery tables →
  their content); iframes → a linked YouTube thumbnail or a link named by provider, `<video>`/`<audio>`
  → poster or link; lazy images → their real source; `sup`/`sub` → Unicode (x², H₂O), else `x^(…)`;
  checkbox lists → task lists; code language from `language-`/`lang-`/`highlight-source-`/`data-lang`.
  A picture inlined as `data:` leaves only its alt text. Images travel through the parse as placeholder text so they stay inline with their links
  (`[![alt](src)](href)`). Lydie's own HTML (`data-type` elements) passes through unchanged.
- `contentLineStart(fullWidth)`: the `--editor-content-line-start` value the editor sets (where
  the text column starts; collection embeds line up with it). Share pages set it on their body too.
- Extensions: Callout, WikiLink, WikiLinkSuggestions, Embed, MathInline, MathBlock,
  FootnoteReference, FootnoteDefinition, Directive, ColumnList, Column, RawBlock, RawInline,
  OrderedList, Image, Link,
  CodeBlock (TipTap's, highlighted with lowlight's `common` grammars in their own chunk,
  `loadGrammars()`, fetched when an editor first shows a code block or at idle; blocks are
  highlighted again when they arrive; `code-highlight.ts` rather than TipTap's lowlight extension: only the code blocks a transaction
  touches are highlighted again, results are cached by language and text, and an unlabelled
  block's language is guessed (highlightAuto) when it is first seen and again `GUESS_DELAY` after
  typing in it pauses, never per key; one of `LONG_BLOCK` characters or more is highlighted `LATE_DELAY` after a pause, and its
  colors move with the text until then; `code-highlight.test.ts` checks it against a full rebuild),
  KeyboardShortcuts, NotionShortcuts, SlashCommands,
  DragFeedback (`drag-feedback.ts`, in place of StarterKit's dropcursor: the drop line,
  `.lydie-drop-indicator` with `data-kind="block" | "inline"`, spans the block's content box,
  not its padded border box; the dragged blocks get `.lydie-drag-source`; beside a block, where a
  drop makes columns, the line stands upright, `data-kind="column"`; looks in `@lydie/ui`'s
  editor-content.css).
- What a drag from the block handle moves (`block-drag.ts`): `dragBlocks(view, range)` starts it
  (selects the blocks, sets `view.dragging`) and records the range in plugin state, mapped through
  changes during the drag, until `endBlockDrag(view)`; `draggedBlocks(view)` is what the drop, the
  drop line and the dimming read (or the block node ProseMirror drags by itself). Never the
  selection: prosemirror-tables turns a selected table into a `CellSelection` whose from/to are
  its last cell's content, so a table dragged by its selection moved only that.
- Blocks selected as blocks (`block-selection.ts`, Notion's): Plume's `BlockSelection`, whole
  sibling blocks of one parent (`create(doc, from, to, backward?)`; JSON type `plumeBlocks`;
  invisible, so no caret or text highlight), tinted through `.lydie-block-selected` decorations kept in plugin
  state (rebuilt only when the selection or document changes; a text block selected as a
  node, as the drag handle does, gets the tint too). The preset's keys (`PlumeSelectedBlockKeys`, priority 120), while
  blocks are selected: Shift-ArrowUp/Down grow the selection from its anchor block and shrink it back
  (also from a block selected as a node; past the first or last block of a list or other container
  the container becomes the selected block), ArrowUp/Down select the block next
  to the head alone, Enter and Shift-Enter put the caret at the end of the anchor block, Backspace/Delete, with Mod too, remove
  the blocks (`deleteRange`: a list left empty goes), Tab/Shift-Tab nest and lift selected list
  items and do nothing otherwise, typed text is dropped (none of these may replace the blocks),
  Escape goes to the host. Shift-click with blocks selected reaches to the clicked block
  (the preset's `extendBlocks`; `blocksBetween(doc, a, b)`: the sibling blocks covering a to b; rows, cells and columns stand
  for the block they are in). Mod-d, Mod-Shift-Arrow, copy and paste act on the blocks; the
  handle on one of them drags all. Not yet: blocks of different parents in one selection (an
  area over a paragraph and part of a list takes the whole list), and a collaborator's edit
  turns the selection into a text selection (y-tiptap restores selections as text).
- Area selection (`marquee.ts`): a press beside the text (left or right of the block on its row,
  in the page's margin or a top-level block's gutter, or below the last block) and a drag of 4 px
  draws `.lydie-marquee` in the editor's offset parent and selects the blocks it touches
  (`blocksInArea(view, area)`: top-level blocks; over a single list its touched items, an item by
  its own line, else the items nested in it; over a single row of columns the blocks of the one
  column touched; a quote, callout, toggle or table is one block); a press in text still selects
  text. The press is prevented (no text selection by the browser), so a click there sets the caret
  itself, through `posAtCoords`. One update per animation frame; the top-level boxes are read
  once per drag (per document) in page coordinates and searched by bisection, the pointer near
  the scroller's top or bottom edge scrolls it, and the area's corner stays on the page.
- Where dragged blocks land (`drop-target.ts`, Notion's rules, for drags from the block handle;
  ProseMirror's own choice follows the text position under the pointer, so the left half of a
  one-line block meant "above" and the right half "below"): `dropTargetAt(view, source, point)`
  takes the innermost block on the pointer's row, wherever the pointer is along it, and the gap
  above it over its upper half, below it over its lower half (between blocks, the nearer one);
  nothing over the dragged blocks themselves. Where that gap is the edge of several containers
  (below a list item's line: under the item or after it; at the end of a nested list: in it,
  after the item around it, after the whole list), how far right the blocks are held picks the
  level: the deepest whose left edge the blocks' own left edge has reached, as measured from
  where they were grabbed (`setDragGrab`), so a drag straight down keeps its level and one to
  the right nests. A target may `wrap` (list items outside a list of their kind go in a copy of
  their own list, and join a list of that kind beside the gap) or `split` (a block that is no
  item, between two items: the list is cut in two around it, an ordered one's numbering going
  on). `gapLine(view, pos)` is the line for a gap, starting at a list's markers for an item. The
  drop line and the drop (`blockDrops` in `columns.ts`, through `moveBlocks`) both ask it.
- Toggles and "Turn into" (`turn-into.ts`, headless; `toggle.ts`, the extension): a Notion toggle
  is a callout of kind `toggle` (`TOGGLE_KIND`, `isToggle`) whose first block is its line, a
  paragraph or a heading (a toggle heading): `> [!toggle]-` and the line inside it in Markdown, no
  schema change. `turnInto(tr, { from, to }, type)` turns sibling blocks into one of
  `TURN_INTO_OPTIONS` (text, H1–H3, bulleted/numbered/to-do list, toggle list, code, quote,
  callout, toggle heading 1–3) in one step: each block is read as its line and the blocks under
  it (a list item's nested blocks, a toggle's content), which come along; a list item leaves its
  list, which splits (an ordered list's numbering goes on), and a new list joins a list of its
  kind beside it. `canTurnInto`, `canTurnRangeInto`, `turnIntoTypeOf(node, parent)`,
  `turnIntoTargets(state)` (the selection's blocks; the caret in a list item's, toggle's or
  quote's line stands for it). Commands `turnInto(type, range?)`, `setFold(pos, fold)`. Keys
  (Notion's): Enter at the start of a toggle's non-empty line moves the whole toggle down below an
  empty toggle (a toggle heading below an empty paragraph), caret staying on the line; elsewhere in a closed toggle's line it starts the next toggle with the text after the
  caret (after a toggle heading, a paragraph), in an open one goes on inside it, in an empty
  toggle turns it into text; Backspace at the line's start unwraps the toggle; across a callout's
  edge (toggles included) Backspace and Delete join text to the line shown beside it, never two
  callouts into one or text into a closed toggle's hidden blocks: an empty line after a callout
  goes, a line after one joins its last visible line, the first line of a callout or quote after
  one is lifted out, Delete before a toggle unwraps it (Plume's preset, in place of
  ProseMirror's joinBackward/joinForward, which join the callout with the next one); Tab on blocks right
  after a toggle moves them into it, at the end, and opens it (a toggle nests; a list's first item
  goes in a list of its kind, joining one the toggle ends with; a later item still nests under the
  item above), Shift-Tab on blocks under a toggle's line moves them to just after it
  (Plume's preset; the caret, a selection of sibling blocks or a selected block, anywhere in the
  line; not in code, math or tables, never a row of columns); ArrowDown/Right at
  the end of a closed toggle's line skip its hidden blocks, and a caret that lands in them (arrowing
  up, closing the toggle it is in) goes to the end of the line. A new toggle with nothing under its
  line is closed, one with blocks under it open. The empty line's placeholder is "Toggle". A
  heading pasted or dropped into the line of a toggle, list item, to-do or quote goes in as text,
  so the block keeps its kind (`paste-into-line.ts`, Notion's rule); an empty paragraph still
  becomes the heading, as in Notion.
- Commands: `setCallout/toggleCallout/unsetCallout`, `insertWikiLink`, `insertEmbed`,
  `insertMathInline`, `setMathBlock`, `insertFootnoteReference`, `setDirective`, `openLinkEditor`,
  `turnIntoText`, `toggleFoldableCallout` (turns the block into a toggle, or unwraps the toggle or
  foldable callout around it), `toggleAllCallouts`, `duplicateBlock`,
  `moveBlock("up" | "down")`, `activateBlock` (Notion's Mod-Enter), `insertColumns(count)` (2 to
  `MAX_COLUMNS` = 5 empty columns, in place of an empty paragraph or after the caret's top-level
  block; caret in the first).
- `imageWidthOf(alias)`, `readImageAlias`/`writeImageAlias`, `splitImageAlt`/`joinImageAlt`,
  `withImageWidth(alt, width)`, `IMAGE_ALIGNS`, types `ImageAlign`, `ImageOptions`: an image's
  width and alignment in the file (`![[pic.png|right|300]]`, `![A cat|right|300](cat.png)`), from
  `@lydie/markdown/image-size`. `imageAlignOf(node)` (an `image`'s or embed's, "left" when the
  file says none, undefined for other nodes) and `setImageAlign(tr, pos, align)`
  (`extensions/image-align.ts`; left is written as nothing; an embed that holds its whole source
  in `target` is split first).
- Columns (`columns.ts`, transforms on a Transaction, see "Columns" below): `dropBeside(tr, source,
target)`, `moveBlocks(tr, source, insert, how?)`, `canDropBeside(doc, source, target)`; the geometry
  (`column-layout.ts`, plain numbers): `sideHit(blocks, point)`, `columnShares(widths)` (from
  `@lydie/markdown/columns`, which share pages and embeds use too), `resizeColumns(shares, index,
dx, total)`; stacking (`column-resize.ts`): `columnsStacked(state)`, `setColumnsStacked(view,
stacked)`, `STACK_BELOW_REM` (40).
- Table edits (`table-tools.ts`, by table position + row/column index, not by selection; what the
  table handles run): `editTable(state, target, edit)` → transaction or null, `canEditTable`, edits
  insert before/after, move before/after, duplicate, clear, delete, align (columns: every cell's
  `align`, Markdown's `:-:`). Markdown pins the header: row 0 cannot be moved, deleted, duplicated
  or have a row inserted above it, and nothing moves into it. `selectTableLine` (a row/column
  CellSelection), `tableSize`, `columnAlign`. A column inserted into a table with widths takes its
  neighbour's (`setTableColumnWidths(tr, tablePos, widths)`, internal, sets every cell's
  `colwidth`).
- A key reads where the browser has the caret before it acts (`caret-in-step.ts`): the browser tells of a move only
  with its next frame.
- Cells selected with the mouse stay selected after the release (`cell-drag.ts`): WebKit tells of its own selection
  late when the page is busy.
- Table column widths (`table-resize.ts`, the `TableResize` extension; Notion's): hovering a column
  border (5 px either side) shows `.lydie-table-resize` along it, which a drag moves: that column
  grows or shrinks (`resizeTableColumn(widths, index, dx)`, whole pixels,
  `MIN_TABLE_COLUMN_WIDTH` 48 to 9999) and the others keep theirs, so the table grows or shrinks
  and scrolls in its wrapper when wider than the text column. The first drag fixes every column
  at its width on screen. The drag only redraws the `<colgroup>`; release writes every cell's
  `colwidth` (`[px]`, prosemirror-tables' shape) in one transaction: one undo step, one sync. A
  double click on a border clears the whole table's widths (with only some columns sized, the
  browser spreads the space over all of them, so clearing one would move the rest). Pointer only,
  as in Notion; prosemirror-tables' own resizing stays off. Tables are drawn by `LydieTableView`
  (TipTap's TableView, which draws the `<colgroup>`, plus `data-column-widths` on a table whose
  every column has a width, laid out fixed by editor-content.css). In the file the widths are
  `:::table{widths="160 auto 240"}` around the table (`@lydie/markdown`).
- Helpers: `parseWikiLink`, `wikiLinkLabel`, `calloutLabel`, `parseFold`, `directiveLabel`,
  `filterSlashItems`, `suggestionToAttrs`, `blockTypeActions` (the "Turn into" kinds, then H4/H5),
  `markActions`, `getActiveBlockType` (the first selected block's kind, which Notion checks in its
  menu), `getBlockTypeLabel` ("Multiple types" when the selection covers blocks of different kinds,
  as Notion's toolbar says, otherwise the active kind's label),
  `setLinkHref` (ported from v1's formatting-actions), `defaultSlashItems`, `linkContent(suggestion)` (what a `[[`/`+` pick inserts),
  `pageSuggestionPluginKey`. Types: `CreateSubPage`; `WikiLinkSuggestion.create` marks the `+`
  menu's "new sub-page" entry.

React:

- `<LydieEditor>`: `content` (ProseMirror JSON; re-applied when it changes to something the editor did
  not emit, replacing only the blocks that differ: the selection, the undo history and the other
  blocks stay, and the change itself is no undo step), `undoName` (what can be undone outlives the editor for the next one
  of that name on the same page, in memory, `undo-memory.ts`; not with `collab`), `onUpdate(json, editor)` (the document is serialised per change only when this is
  set), `onCreate(editor)`, `editable`, `autofocus`,
  `collab: { ydoc, awareness?, readOnly?, field?, user?, renderCaret?, renderSelection? }` (hosted
  mode: binds the Yjs document, shows other people's carets through
  `@tiptap/extension-collaboration-caret` when `awareness` is given; the editor is rebuilt when the
  binding changes),
  `placeholder`, `fullWidth`, `className` (on a flex column down to the ProseMirror root, which
  grows: give the editor a height, e.g. `grow` in a flex column, and clicks anywhere below the
  text land in it), `aria-label`, `slashItems` + `renderSlashMenu`,
  `searchDocuments` + `renderWikiLinkMenu` (draws the `[[` and `+` menus), `createSubPage`,
  `onOpenWikiLink`, `onOpenLink`, `bubbleMenu(editor)`,
  `dragHandle` (a node, or `(block: DragHandleBlock | null) => node` for the block under the
  pointer, `{ type, label? }` with `label` "H1"…"H6" for headings; the function form sets
  `data-block-labels` on the content so `editor-content.css` drops its own heading hover label;
  the handle is on the innermost block on the pointer's row, wherever the pointer is along it
  (margin, indents and an embed's or divider's lower half included), as in Notion:
  `react/drag-handle-pointer.ts` re-aims TipTap's hit test into that block, keeps the handle while
  the pointer travels to it, and puts it back on that block after a change the editor did not type
  (TipTap moves it to the top-level block); a quote's, a footnote definition's and a toggle's first
  line is the block itself (as a list item's), a callout's and a directive's header row; in an
  editor too narrow for the margin it is pushed inside the scroller;
  the handle is as tall as the block's first line; for a bulleted or numbered item it is measured
  from the list's left edge, so it sits left of the marker as in Notion; a table's is measured
  from the text column (its wrapper, which scrolls a wide table inside the column), and a bare embed's (a collection, which the
  host also lays out across the full width) from a block padding left of it, as a paragraph's; a
  full-width page sets `--editor-text-width: none` (the host caps an embed's title and bar at the
  text column with it); a drag from it shows the
  blocks as a card, `.lydie-drag-preview`, lifted from where they were (`react/drag-preview.ts`,
  replacing TipTap's bare clone), dims them in place and hides the handle until it ends, then
  forgets the block it was on, so the next hover shows it (TipTap re-targets it on the drop and only
  shows it for a different block); a handle on a block inside a selection of several sibling
  blocks drags all of them, as in Notion (`selectedBlocksAt`, then `dragBlocks`; a selection ending at a block's very start leaves that block
  out), and a drop among the dragged blocks moves nothing; it never
  targets a table cell's content, the table moves as one block; blocks in a column have their own
  handles, a column and a row of columns none, as in Notion),
  `addBlockButton` (Notion's `+` left of the grip, 2 px apart: a click adds an empty block below the block,
  Option/Alt-click above, of the kind its parent takes (a new item in a list), with `/` typed in
  it so the `/` menu opens; an empty paragraph gets the `/` itself (`react/add-block.ts`); Alt
  held over the handle does not hide it, as other keys do), `renderHandleHint({ trigger, hints })`
  (wraps the `+` and the grip in the host's tooltip with Notion's hints, "Drag to move" / "Click to
  open menu" and "Click to add below" / "Option-click to add a block above"; `@lydie/ui`'s
  `BlockHandleHint`), `renderCodeBlockToolbar(props: CodeBlockToolbarProps)` (a code block's
  corner, `{ language, languages, onLanguageChange, isEditable, copy }`: the language picker,
  a label when read-only, and a copy button; `copy()` writes the node's text as it is when
  called to the clipboard, and changes nothing in the document; the editor shows it while the
  block is hovered, holds the caret or focus or its menu is open, always on screens without
  hover; `@lydie/ui`'s `CodeBlockToolbar`; a native select and a "Copy" button otherwise),
  `renderBlockMenu(props: BlockMenuProps)` (a click on the drag handle, Notion's ⋮⋮ menu: the
  block is selected and the handle stays on it while the menu is open; `blockMenuFor(editor, pos)`
  in `react/block-menu.ts` builds `{ label, embed, turnInto, align, actions }`: the kinds the block can
  turn into, the current one `isSelected`, an image's left/center/right (`align`: an `image`, or
  an embed whose view draws `[data-image-frame]`; empty otherwise), then duplicate, move up/down and delete, each acting on
  the block it was opened for, and doing nothing when that block changed meanwhile; a table, an
  embed or a divider has no "Turn into"; `trigger` is the grip to anchor to; `@lydie/ui`'s
  `BlockHandleMenu` draws it, `align` as an "Align" submenu), `renderTableHandle(props: TableHandleProps)` (Tiptap's Table Node, `react/TableControls.tsx`:
  while editable, hovering a table shows a grip on the hovered column's top edge and row's left
  edge, drawn by this slot (`@lydie/ui`'s `TableHandleMenu`; a plain fallback otherwise) with
  `{ axis, actions: TableHandleAction[], onOpenChange }`; opening it selects the line and keeps
  the controls in place; plus "+" bars along the right and bottom edges, `.lydie-table-add`, that
  add a column or row at the end and put the caret in its first cell; positioned against the
  editor's root, which is `relative`), `extensions`, `renderEmbed({ target, selected, onTargetChange? })`
  (installs a React node view for `embed`; without it embeds show as source; `onTargetChange(text)`
  rewrites the text between the brackets, as resizing an image does with its `|300`, and is absent
  when the editor is read-only; a drag the browser
  starts inside it, e.g. on an attachment's image, moves the embed as its block handle does:
  TipTap's node view keeps drag events from ProseMirror, so the browser's own drag used to drop
  a copy, an `image` with a `blob:` URL, beside it), `filterSlashItems(items,
query)` (replaces the default `/` filter). Renderers get `SuggestionMenuProps`
  (`items, query, loading, selectedIndex, onSelect, onHighlight`); keys and positioning are
  handled here. While the next results load the last ones stay on screen (the menu first shows
  once results arrive), and Enter or Tab waits for them and takes the first; Escape is TipTap's.
- Building blocks for plugin extensions (plugins reach TipTap/ProseMirror only through here):
  `Extension`, `getMarkRange`, `EditorState` (for headless tests), `Plugin`, `PluginKey`,
  `NodeSelection`, `TextSelection`, `Decoration`, `DecorationSet`, `Step`, `StepMap`, `Mapping`,
  `Fragment`, `Slice`, `dropPoint` (where a slice fits near a position), `Suggestion`, `SuggestionPopup`;
  `trackPosition(editor, pos)` (a position followed through later transactions, `get()` null once
  the content around it is deleted: for results that arrive asynchronously, an upload);
  `startUndoStep(state, tr)` (`undo-step.ts`: `tr` starts its own undo step, in ProseMirror's
  history and in Yjs's, which both merge changes made close together; the Vim plugin's commands); `changedRanges(tr)` and
  `changedTextblocks(tr)` (`changed-ranges.ts`: where a transaction changed the document, in its
  final positions, also for mark and attribute steps, which map nothing; the textblocks that
  touches, one position either side): a decoration plugin maps its set and redraws only those,
  instead of walking the whole document per keystroke.
- `onTextClick`, `onButtonPress` (`@lydie/plume-web`): what a click is, for every handler that opens or acts,
  here and in plugins.
- `createSuggestionStore`, `useEditorState` (re-exported from `@tiptap/react`), types `Editor`,
  `JSONContent`, `AnyExtension`.
- `@lydie/editor/styles.css`: only an `@source` so Tailwind scans the editor's components.

## Loading and open cost

- `collaboration` needs `loadCollaboration()` first (the Yjs binding is its own chunk);
  `<LydieEditor>` with a Y.Doc waits for it (an `aria-busy` placeholder), so local windows never
  load Yjs. TipTap's drag handle imports y-tiptap too: it is lazy (preloaded at idle).
- **Nothing is ever deleted from a shared page to make it fit**, as on the phone (`packages/plume-yjs/AGENTS.md`).
  y-tiptap deletes what it cannot place, for everyone, unless it has `onInvalidContent`: `Collaboration` always gives it one. Then the rest
  of the page shows, nothing is written, and the editor is read-only until the page fits; `collaboration.onFit` (`collab.onFit` on
  `LydieEditor`) is told, with the reason, null while updates are missing. `extensions/shared-content.ts` adds what y-tiptap
  lacks, around its binding's `createDocumentContent`: attributes the schema does not have (it drops them with the next change to the
  block), text outside any block (it throws), a page nothing is left of, and the empty line a container that two
  edits emptied is shown with (`emptyLineOf`), which is written once someone types in it. Look at that file when y-tiptap is updated;
  `shared-content.test.ts` has a case for each.
- **It has to be in place before y-tiptap sees such a page**: its plugin stands before `ySyncPlugin`, whose view converts the page as it is made. The
  conversion calls `mergeNextYText`, which joins two texts side by side in a line; with an element embedded in the second it fails halfway, after the
  first has changed, which starts it again, for ever (the tab hangs).
- **Two texts in one line stay two.** Two people who begin to type in the same empty line leave one each. y-tiptap joins them, and everyone's
  letters end up in the wrong place, or there twice; it does so too when blocks change elsewhere on the page. The guard turns the joining off. To y-tiptap such a
  line reads as if its texts were one, and at the moment it is to be written each letter goes into the text it is in (`keepTextsApart`; the phone's is `writeSeam`).
  What it writes has to go through y-tiptap's own walk, so that all the line is in gets its new node: one with its old node takes the letter away again.
  `shared-lines.test.ts` has three people at it in everything a line can be in (`ROUNDS`, `SEED`).
- **A caret in the line shown in an emptied container is not on the page** (`bareAround`): y-tiptap counts below zero for it, and Yjs throws when that is looked up, here
  and for everyone who is told of the caret. It is given the container's own place, and shown to others before it. A caret in an empty line stays before what
  someone else writes in it, as one in a text does.
  The caret undo brings back is noted by y-tiptap as the change is made, and corrected the same way (`correctUndoCaret`).
  A caret whose line is gone stays where the line was (`lineEnds`, Plume's `caretWhereLineWas`). y-tiptap would look for a line that says the same: it is not given the old place (`absAnchor`), without which it does not look.
- **A block that is still on the page keeps its Yjs item** (`kept-blocks.ts`, the same file as the phone's in `packages/plume-yjs`): the elements are put right before y-tiptap compares what blocks say (`_prosemirrorChanged` in
  `shared-content.ts`), and what arrives late in a line that was written again is carried over. `kept-text.test.ts`.
- **Selected blocks, cells and nodes stay so when someone else changes the page** (`hold`, `selectedNow`; the phone's is `packages/plume-yjs/src/tree.ts`): y-tiptap makes text of blocks and cells, and
  selects the next node when a selected one was deleted. In a test, press keys as the browser does: TipTap's `keyboardShortcut` makes each step again, moved by the ones before.
- **Nothing of ours throws in the middle of a Yjs change** (`safely` in Plume; `surviveErrors`). Yjs calls `beforeAllTransactions` outside its own `try`: an error there leaves
  the change open, and nothing typed is sent from then on, with nothing on screen to say so. An error costs the caret its place, or has the page read or written once more; a
  page that still cannot be shown is locked. A new hook, observer or callback goes in `safely`. What it catches is logged as "plume: ...", which is a fault: the random
  checks fail on it, and `shared-lines.test.ts` plants an error at every place there is.
- No node may be in the page twice as one object: y-tiptap takes one for the other, and what someone else types there at the same time is lost.
  A command that repeats content inserts Plume's `copyOf` it, and so does what is dragged or pasted (`extensions/separate-copies.ts`, for a drag
  with Alt). `separate-copies.test.ts` has every way there is; add one there with a new command that puts in something the page or a constant holds.
- An empty or half-loaded copy never writes over shared content: y-tiptap writes no empty page until
  a view update has shown it content. The content an editor opened with does not count there, so
  `Collaboration` (`collaboration.ts`) writes a first change that empties the page itself, unless
  the fragment has no children (nothing has arrived).
- Every lazily loaded chunk (the Yjs binding, the drag handle, KaTeX, the code grammars) is a
  `lazyChunk(load)` (`lazy-chunk.ts`: idle, loading, ready or failed, with `subscribe`): a failed
  load is never cached, the next `load()` tries again. The Yjs binding failing shows "Try again"
  in place of the placeholder; the drag handle is left out and retried by the next editor; math
  keeps its source and retries on the next change; grammars retry when the next editor opens.
- The view is created empty; the content goes in after `EditorContent` has installed the node views
  (a layout effect, before the host's `onCreate`), with `addToHistory: false` and `preventUpdate`:
  TipTap re-sets node views on mount and ProseMirror redraws everything when they change.
- Code blocks, callouts and raw sources (`rawBlockView`, `rawInlineView`: an MDX or HTML file is
  mostly these) are plain ProseMirror node views (`codeBlockView`, `calloutView`; the
  code block toolbar alone is React, a portal that `CodeBlockToolbars` in `<LydieEditor>` draws
  for every code block at once: TipTap's `ReactRenderer` copies its whole renderer map per
  toolbar mounted or destroyed): TipTap's React node views read the DOM selection in a ref
  callback on mount, a forced layout per block. A block's toolbar mounts only when it is first
  hovered, focused or holds the caret (LYD-664: React Aria's Select draws a hidden native
  `<select>` of every language), and in a read-only editor all of them at idle, so Tab reaches
  the copy buttons.
- Math (`react/node-views/math-view.ts`, also plain node views) is typeset with KaTeX, which is
  large: `react/node-views/katex.ts` is imported only by `loadKatex()`, the first time a document
  shows math, so it lands in its own chunk. Its stylesheet is imported as a URL (`?url`) and
  linked then, so it is in no page's stylesheets before; `loadKatex()` resolves once it has
  loaded, so math never shows unstyled. Until then the source stands in. The source shows while the caret is in the node: the math plugin (`math.ts`, headless)
  marks that node `data-editing` with a decoration, and `editor-content.css` swaps the two (a block
  keeps the typeset form under its source as a live preview). A click on the typeset form puts the
  caret at the end of the source; arrow keys that reach a math node from outside go into its
  source, since the browser would skip hidden text. `renderToString`, not `render`: the latter
  refuses quirks-mode documents (happy-dom's).
- Task items (`extensions/task-item.ts`) keep TipTap's node view and add @lydie/ui's
  CheckboxMark as plain DOM (`[data-checkbox-mark]`, the same SVG and `checkbox-checkmark`
  classes) after its input; the input lies on the mark, invisible, and `editor-content.css`
  draws the mark from `:checked`.

## Plume

The typing rules, most keys and most editing commands are not TipTap's: they are `@lydie/plume`'s
`lydiePreset`, the same definitions the phone's native editor runs, installed by
`@lydie/plume-web` (`extensions/plume.ts`; what moved, what did not and why is in
`MIGRATION.md`). `editorPreset(schema)` is `lydiePreset(schema, { fold: "editor", mac, blocks })`:
folds written `open`/`closed`, and the web's whole-table `CellSelection` handed to it, so Mod-d,
Mod-Shift-Arrow and Tab act on it and keep it. `@lydie/plume-lydie` is what this package's own
views and mouse handling share with it (labels, `parseWikiLink`, `closedEnds`, `headingAsLine`). `toPlume` takes the
rules, bindings and commands that moved out of TipTap's own extensions. The key routers
(`PlumeSimpleKeys`, `PlumeNotionKeys`, `PlumeBlockKeys`, `PlumeLinkKey` with `onOpenLink`,
`PlumeRuleKeys`) hand a key to the preset at the place in TipTap's order the bindings they
replace had, so menus, block selection and tables still get keys first; the preset's own plugin
is last and takes typed text and plain-text paste, after TipTap's paste handlers. `Plume`'s
options `onOpenWikiLink` and `onOpenLink` answer the preset's requests (Mod-Enter beside a wiki
link, Mod-k). The preset's plugins end the document in an empty paragraph (StarterKit's
TrailingNode is off) and keep the caret out of a closed toggle's hidden blocks.
`plumeCommand(name, args)` is a preset command as a TipTap command (`toggleBold`, `undo`,
`turnInto`, `duplicateBlock`, `moveBlock`, `activateBlock`, the insert commands and more are
these). `turn-into.ts` keeps the menu's labels, `isToggle` and `TOGGLE_KIND`; its functions are
the preset's. `editorFormat(editor)` is the preset's format state (marks covering the whole
selection, block, containers, tracked commands), read once per state; `markActions` and the
H4/H5 actions read it. A change to a moved behaviour goes in `@lydie/plume`, never back into a
TipTap extension here.

## Input rules and shortcuts

TipTap defaults as in v1 (`#`, `-`, `1.`, `[ ]`, `>`, ` ``` `, `---`, `**`, `*`, `~~`, `` ` ``,
`==`), plus: `[!kind]± ` (also inside `> `) → callout, `[[a#b|c]]` → wikiLink, `![[x]]` alone →
embed, `$x$` → mathInline (Pandoc rule: no space inside the dollars), `$$ ` → mathBlock, `[^1]` →
footnoteReference (not at block start), `[^1]: ` → footnoteDefinition, `:::name ` → directive.
Tab/Shift-Tab nest/lift list and task items or insert/remove a tab (v1 indent handler); Shift-Tab with
nothing to outdent returns false, so a host extension (or the browser) takes it. On a selected node
(a click on an image, the drag handle) Tab never types over it (LYD-378): a list or task
item indents (Shift-Tab outdents) and stays selected, an inline node gets the tab after it, any
other block is left alone (Shift-Tab passes to the host) unless a toggle takes it (Toggles, above); a selected table (all its cells, as
prosemirror-tables makes it) puts the caret in its first cell. Mod-k calls
`onOpenLink` when there is a selection or a link under the caret, otherwise bubbles up; without
`onOpenLink` it always bubbles and leaves the selection alone. From a selected inline node (a
clicked wiki link, inline math), End/Home/PageUp/PageDown, Up/Down and modified arrows first
collapse to the side they head to (the far side with Shift) and then let the browser move: the
browser alone kept the node selected, so typing replaced it (`keyboard-shortcuts.ts`).

Below a container's last block there is always somewhere to type, as in Notion (the
preset's, asked at priority 115, ahead of the table, code block, math and toggle bindings;
`caret-below.ts` has the click). A table, code or math
block, atom (embed, image, divider) or folded callout ends in no line that Enter leads out of, so
ArrowDown or ArrowRight out of it, when it is the last block of a toggle, callout, quote, column,
list item, footnote, directive or table cell, stops in an empty paragraph added at the container's
end instead of skipping past it; so does a click inside the container below that block. The
paragraph is no undo step and goes again when the caret leaves it unused (Markdown cannot store
it); once typed in, it stays. Lists, quotes and open callouts end in a line, and are left alone.

Notion's shortcuts (`PlumeNotionKeys` in `plume.ts`, priority 110, above TipTap's own bindings):

- Block types: Mod-Alt-0 text (also lifts out of lists), 1–3 H1–H3, 4 to-do, 5 bullet list,
  6 numbered list (these replace TipTap's H4–H6; type `####` for those), 7 toggle = turn into a
  toggle / unwrap the toggle (a foldable callout is lifted out of), 8 code block (Mod-Alt-c too),
  9 turn the line into a page (needs `createSubPage`; the paragraph or heading becomes a paragraph
  holding a link to the new child page titled with its text, in place of that text: what was
  typed around it meanwhile stays; pressed again before the page is in, nothing; the host
  reports a page it could not create and returns null). Off macOS also Notion's
  Mod-Shift-0…6; Mod-Shift-7/8/9 stay TipTap's ordered/bullet/task list (macOS reserves
  Cmd-Shift-3/4/5 for screenshots, Ctrl-Alt is AltGr on many Windows layouts).
- Mod-Enter: toggles the task the caret is in, else follows the wiki link at the caret
  (`onOpenWikiLink`), else folds/unfolds the foldable callout around it; never a hard break
  (Shift-Enter is), so it is always handled. Mod-d duplicates the block(s) below and moves into the
  copy; Mod-Shift-ArrowUp/Down move the block within its parent (a list item's first paragraph
  stands for the item; a selected table, all its cells, is the table, and blocks selected as
  blocks stay selected); Mod-Alt-t opens all foldable callouts, or closes all when any is open;
  Mod-a selects the block's text, then (second press, empty block) the document.
- Escape (the preset's, routed at priority 10 so suggestion menus and the links plugin get it
  first) selects the top-level block, a table too, as a `BlockSelection`; with blocks
  already selected it returns false. Typing with a block selected does
  nothing (the preset's, `plume-web`).
- Typing: `" ` (and `“ `) → blockquote besides `> `; `~s~` → strike besides `~~s~~` (no space
  inside the tildes); `[] ` → to-do is TipTap's own rule.
- `+` menu (`wiki-link-suggestion.ts`, with `createSubPage`): at the block start or after a space,
  once a letter follows, only in paragraphs and headings and not in inline code. Items: "new
  sub-page" (`create: true`, calls `createSubPage(query)` and inserts the link when it resolves,
  position mapped meanwhile), then `searchDocuments` hits.
- `insertSubPage(title)` (command, with `createSubPage`): the same new sub-page and link at the
  caret, for a host's `/` menu item; false outside paragraphs and headings. It and Mod-Alt-9 are
  the preset's: they ask for the page as a request, which `plume.ts` answers with the link (the
  command `respond`).

## Columns

Blocks side by side, as in Notion. `columnList` (a row) holds `column`s; a row lives at the top
level (no columns inside columns). Made with `insertColumns` (the `/` menu's "2/3/4 Columns") or by
dragging blocks with the handle beside another block:

- Where (`sideHit`): a band just inside a block's left edge, or its right edge and up to 96 px of
  margin beyond it (band 10% of the block, 24–48 px). Never left of the block, where the handle is:
  dragging down the gutter reorders. Candidates are the top-level blocks around the pointer and, for
  a row, the blocks in its columns.
- What (`dropBeside`): beside a top-level block, a new row of that block and the dragged ones;
  beside a block in a column, one more column in that row (widths reset to equal). List items are
  wrapped in a copy of their list. No target: beside the dragged blocks or around them, a row,
  a full row (`MAX_COLUMNS`), or a column's only content back where it is.
- Leaving (`moveBlocks`, which every drop between blocks from the handle goes through): a column
  whose blocks all moved goes, a row down to one column becomes its blocks, and a list or other
  container left empty goes too. A row is never dropped into a column (no line shows).
- Widths: `column.width` (percent, null = equal part of the rest) drawn as flex-grow by a
  decoration (`column-resize.ts`; renderHTML cannot see siblings). Hovering the gap between columns
  shows `.lydie-column-resize`; dragging it previews through plugin state and writes all widths
  of the row (rounded to 0.1) once on release: one undo step, one sync.
- From the keyboard: the bar is a separator (`aria-valuenow` = the left column's percent of the
  row, `aria-valuemin`/`max` from the 10% minimum, `aria-label` "Resize columns N and N+1"),
  `tabindex="-1"`, so typing never meets it. Tab on a selected row (Escape from inside it)
  focuses its first gap (a DOM keydown handler, ahead of the indent handler's Tab). Arrow keys
  move it by `COLUMN_RESIZE_STEP` (2%), Shift by `COLUMN_RESIZE_STEP_LARGE` (10%), Home/End to the
  minimum; Tab/Shift-Tab go to the next/previous gap and past the last/first back into the text;
  Escape returns to the end of the column left of the bar. The presses preview like a drag and
  are written once, when the bar loses focus: one undo step. The bar is in one mode at a time
  (hidden, hover, drag, keyboard): a press during a keyboard run writes the run and starts a
  drag, and an editor that turns read-only during a drag or run writes nothing (also for a
  table's column border).
- Narrow (LYD-373): below `STACK_BELOW_REM` (40rem) of the editor's own width (a ResizeObserver on
  the root, so a narrow pane stacks too, not only a phone) the root gets `data-columns="stacked"`
  and editor-content.css stacks every row, as share pages do below a 40rem viewport. Stacked,
  the gaps show no resize bar and refuse keyboard focus (Tab on a selected row does nothing rather
  than fall to the indent handler), and no block offers a drop beside it (`sideTargetAt` is null),
  so a drag only reorders, also into and out of columns. Widths stay in the document.

## Tests

`bun run test:e2e` (`BROWSER=webkit` for the other engine) replays the phone's recordings
(`packages/plume-lydie/conformance`) in this editor in a real browser, every extension of this package
around the preset, and compares document, selection and toolbar with the engine after each step. A
difference passes only if `e2e/ledger.json` has it with a reason (`accepted`, or `toFix` when one side is to
change) or `plume-web/e2e/ledger.json` (what prosemirror-view does in any editor), and an entry that no longer
differs fails too. Compositions left open and autocorrections run in Chromium only, whose input method DevTools
can drive. `e2e/shared.e2e.ts` has two tabs on one shared page (`e2e/room.tsx`), and `e2e/mouse.e2e.ts` a real mouse:
drags, clicks, cells, links and the block handle. Extensions the app's plugins add (links, mentions,
threads, vim, file drop) are not in it.

`bun test`; `extensions/notion-shortcuts.test.ts` (every Notion key and typing rule; presses keys
through `handleKeyDown`, since TipTap's `keyboardShortcut` command keeps only document steps, not
selection changes, and always returns true); `test/setup.ts` (preloaded via `bunfig.toml`) registers happy-dom, which is enough for
ProseMirror and React here. `schema.test.ts` (proves headless by importing the schema in a separate
`bun -e` process without the DOM preload), `extensions/extensions.test.ts` (input rules and
commands, typed through the input-rule plugin), `extensions/paste-into-line.test.ts` (headings pasted into a
toggle's, list item's, to-do's or quote's line, through `view.pasteHTML`, which runs the paste
props), `extensions/indent-handler.test.ts` (Tab and
Shift-Tab on a selected block of every kind never remove it), `extensions/toggle-indent.test.ts` (Tab into
and Shift-Tab out of toggles, Notion's Enter-Backspace-Tab flow), `extensions/callout-edges.test.ts`
(Backspace and Delete across a callout's edge), `extensions/shared-content.test.ts` (content the editor cannot place), `extensions/collaboration.test.tsx` (a shared
page emptied by its first change, and one whose text has not arrived), `extensions/plume.test.ts` (the preset's keys,
rules and paste getting past TipTap's own handlers, what it does as TipTap did, and each known
difference left, as `it.failing` asserting what TipTap did), `react/LydieEditor.test.tsx` (mount, update,
controlled content, editable, Yjs, the drag handle on an editor useEditor destroyed before its
effects ran (LYD-651), the drag handle after a drop and which block it is on, with
stubbed block boxes and `posAtCoords`, its `+`), `react/block-handle.test.ts` (headless: what the
`+` adds where, which blocks a selection drags), `extensions/columns.test.ts` (insert, drop beside, move out,
refusals, undo, HTML round trip, and `handleDrop` with stubbed block boxes since happy-dom has no
layout), `extensions/block-selection.test.ts` (selected blocks and the keys, that no key replaces them,
mapping and undo, which blocks an area touches, with stubbed boxes), `clipboard-html.test.ts` (every node and
mark through `@lydie/plume/html`, the phone's clipboard, and this schema's HTML, both ways), `extensions/drop-target.test.ts` (where a drop between blocks lands: halves, levels by how
far right, lists split and items wrapped, also with stubbed boxes), `extensions/column-layout.test.ts` (zones and widths), `extensions/column-resize.test.ts`
(the resize bar from the keyboard, with real keydown events on an editor mounted in the document;
stacking in a narrow editor). Note: TipTap 3 runs input-rule handlers after the typed character
is in the document; derive positions from `range`, not from "text not yet inserted".

## Diagrams (`src/diagram.ts`)

`mountDiagram(element, source)` draws Mermaid text into an element with Pele (`pele`, MIT, no
dependencies; the renderer Obsidian uses) and resolves `{ ok }` or `{ ok: false, message }`.
`isDiagramLanguage(language)` says whether a code block is a diagram (`mermaid`, `mmd`). Pele is
imported only inside `mountDiagram` (`pele/lazy`), so documents without diagrams never fetch it.
The mermaid plugin does the rest.
