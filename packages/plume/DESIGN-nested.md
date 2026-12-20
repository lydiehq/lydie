# Nested editable regions

Today a table is an atom block: the view draws it from `view`, and the phone edits one cell at a
time through the event `editCell`. Editing cells in place needs one of two shapes.

## A. A session rooted at a node

The host opens a second session over one cell's content, as ProseMirror's nested editors do. Intents
and updates carry a region id.

- Native adapters: one text view per open cell, each with its own session, caret and format bar.
- plume-web: a node view per cell running a second Plume binding inside ProseMirror's view.
- Breaks: one undo stack (two histories, or a shared one the outer session must own), the Yjs
  binding (one fragment, two sessions writing to it), decorations and presence that cross cells,
  selecting across cells, copy, find.

## B. A table as a container of cell blocks, with a grid hint

The text model stops treating a table as an atom: each cell's blocks join the block list in row
order, with `containers` ending table, row, cell, and the table container carrying a grid hint
(rows, columns, spans, widths). A selection over whole cells arrives as a `SelectionRange` with
`cells: true`, as block selection has `blocks: true`.

- Native adapters: lay the cell blocks out in a grid. TextKit 2 can do it with layout fragments
  per cell container; Android and Rune need a custom layout or a text view per cell fed from the
  same block list. Vertical arrows still follow the existing rule (sent from a block's first or
  last line); the preset moves to the cell above or below from the grid.
- plume-web: nothing new; ProseMirror's view draws tables already and ignores the hint.
- Breaks: code that assumes a table is one block (the line below a container's last block, Tab
  on a selected table, `editCell`).

## Recommendation

B. One session keeps one undo stack, one selection, one Yjs binding and decorations as they are. An adapter declares that it draws grids when it
opens a document; without that, a table stays an atom edited through `editCell`, so phones keep
working while each adapter learns the layout. An adapter may still use a native text view per
cell (a drawing choice).
