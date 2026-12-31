# AGENTS.md - @lydie/plugin-document-tree

Built-in plugin: the document tree in the sidebar.

Licence: AGPL-3.0-only.

## May depend on

`@lydie/plugin-api` only (plus `react`, `react/jsx-runtime` and files inside this plugin).
`scripts/check-boundaries.ts` is authoritative and runs in CI.

## Rules

- Data only through the plugin API (`useQuery`, `useOps`, `backend.query`); no SQL, no filesystem.
- Every user-visible action is an operation defined with `defineOperation` in `@lydie/contract`.
- Select elements in tests by role, label or test id, never by styling classes.

## What it does

Rows as in v1 (`v1/packages/web/src/components/layout/DocumentTreeItem.tsx`, `TreeItemIcon.tsx`):
30 px rows in 32 px slots (`ROW_HEIGHT`; the gap still takes drags), `font-medium`, indented 8 px
per level. A page with pages inside has no separate chevron: its icon is the Expand/Collapse button
and turns into v1's caret (`CollapseArrow` from `@lydie/ui`) while the row is hovered, while its menu is open,
on touch screens, and on the keyboard-focused row. The "+" and "…" actions (`RowAction`, tooltips
"Add page inside" / "Document options") show on hover and stay while the row's menu is open, which
opens under the button. Dragged rows dim (`data-dragging`). The empty tree is v1's dashed "Seems
empty here." box, except while a hosted window's first sync is on its way
(`BackendStatus.awaitingFirstSync`): then an empty tree shows a few skeleton rows (`SyncingRows`,
"Syncing documents"), also in place of another plugin's `emptyState`. Tests: `SyncingRows.test.tsx`.

A virtualised tree (`tree-model.ts`): one live `doc.children` query per expanded folder, never the full tree; expanded folders are remembered per device, and until anything is remembered the Getting started page (`gettingStartedId`) starts open, so a new workspace shows its pages. Rows are links (`RowLink`: the title, an `<a href>` stretched over the row under its buttons; the row stays the `treeitem` and the tree keeps focus, taken back on click and drag end, never on the press, which would cancel a drag). A plain click opens the page here; Cmd/Ctrl- and middle-clicks are the browser's on the web (a browser tab) and open a tab in the desktop app (`linkMode`); "Open in new tab" is in the row's menu. A drag starts on the link: the row is the drag image, and the data is the tree's plus `text/uri-list` (the browser's link HTML is cleared, so a drop into an editor pastes titles as before). Create, rename inline (F2 or the menu; `useInlineEdit`, so Enter and the blur after it commit once, and ending one rename never ends another row's), move by drag and drop (before/after/inside; a drag resting on a closed folder opens it, and a drag that ends or is cancelled leaves no drop marker or folder waiting to open; drop markers are neutral grey, the line indented to the level it lands on), move to trash;
multiple selection (`selection.ts`): Shift+click and Shift+arrows select a range (from the last plainly clicked row),
Space toggles, Mod+A selects all, Escape clears. Mod+click opens (above), it does not select. Delete and "Move to trash" ask first when a document has content (`confirmMoveToTrash`: a body,
documents inside or a database; empty pages go at once). Delete, "Move to trash" and dragging a selected row act on the whole selection (the topmost
documents only: subtrees go along), in one `backend.transaction`, so one undo reverts it. The "moved to trash" toast names the undo
shortcut and has an Undo button, which restores those documents (`doc.restore`, one transaction)
instead of popping the undo stack, which may hold newer steps by then. While a tree has two or
more selected rows on screen it publishes them as the app's `documentSelection` (`selectionOf` in
`selection.ts`: every selected document, the topmost, the tree's tab as undo scope, a `clear`) and
withdraws it when the selection clears. The context menu on a row of that selection and the
command palette list the same actions, `selectionActions` from `@lydie/plugin-api`: open them in
new tabs, the `documentMenu` items with `many`, move them to the trash. A menu on a row outside
the selection clears it and is that row's own menu. A multi-drag carries
`application/x-lydie-doc-ids`; `DRAG_TYPES.doc` stays the grabbed row, so a tab group opens that one; keyboard per the ARIA tree pattern with aria-activedescendant (Shift+F10 or the menu key for the context menu). The open document is revealed: its folders open and its row scrolls into view (`model.reveal`, only when it lives in this tree). The marked row is where the tab is going (`TabInfo.opening ?? path`), so a press or a new page is marked at once while the page on screen waits for the next one's data; reveal follows the page on screen. New pages go through `createAndOpen`, so a new top row is the marked one from its first frame, not the page that was open, which just moved down a row (Favorites mark the same way). The focus ring shows only while the tree has keyboard focus. The empty state's button and the "+" beside the "Documents" title (shown on hover, as in v1) run `core.newDocument`, so the "New documents" setting applies. The palette command `document-tree.collapseAll` ("Collapse all documents") closes all folders in every tree on screen (`collapseAllTrees` in `tree-model.ts`); it has no sidebar button.

The collection a plugin keeps for this person (`config.owner`, LYD-712; `ownedBy`) is left out of the tree in a window where
that plugin is on, because the plugin's page is the way in; `owner.hidden: false` shows it, and so
does a window without the plugin. Only the tree leaves it out: its pages stay in search and links.

Collections (LYD-426): a collection stays in the tree where it lives (the tree matches the
folder), but it never lists its pages: a collection opens to its views (`database.get`, one live
query per open collection), drawn with `VIEW_ICONS`, and its pages are reached through them. Which
pages are collections comes from one live `database.list`; the tree shows no rows until it has
answered, so a collection's pages never flash. A collection can open even with no pages. A view row
(`kind: "view"` in `tree-model.ts`) opens the collection on that view through the collections
plugin's `databases.openView` (Cmd/middle-click: a new tab; without the plugin, the collection's
page); it takes no selection, menu, drag or drop. A page dropped "inside" a collection moves into
it, but the collection does not open, and a drag resting on it does not open it. Revealing a page
inside a collection stops at the outermost collection: its row is focused and scrolled to
(`model.reveal` returns the row's id). Tests: `tree-model.test.ts` (views not pages, kind swapped
when a page becomes a collection, reveal), `DocumentTree.test.tsx` ("collections in the tree").

Favorites (`favorites.ts`, `Favorites.tsx`): "Add to favorites" / "Remove from favorites", a
`documentMenu` contribution (label by state), so it shows in every document menu (the rows' menu,
Home's, the page's •••), and the document-scoped command `document-tree.toggleFavorite` (same id,
so the palette lists it once, titled by state through its `paletteTitle`). For a selection of
several (its `many`) it is "Add N documents to favorites", or "Remove N documents from favorites"
when every one is a favorite already; it changes them as one undo step (`setAll`) and says so in a
toast. They are the contract's
`favorite.add` / `favorite.remove` (on the window's undo scope), read through the live query
`favorite.list` (in the order added): synced per person in a hosted workspace, on this device
elsewhere. `favoritesOf(app)` keeps that query running for the app's life, so menus read `has` at
once. Favorites kept in `app.storage` before (`favorites:<workspaceId>`, also what a hand-off used
to copy) are added once, after a hosted window's first sync, and the key removed. The "Favorites" sidebar section (order 9, above the
documents; its title is the sidebar's) lists the ones that are live documents (a trashed one is left out and returns when
restored) and renders nothing while there are none, which hides the title too. A row opens like a tree row, shows a star on
hover that removes it, and has its own context menu. Tests: `favorites.test.ts`.

In a hosted workspace a page with a public link of its own has a grey globe after its title
("Published to web"; one live `workspace.publicPages` per tree). Subpages a link reaches show none.

Rows render only when their own props change: they share one `RowEvents` object for the life of
the tree (each call runs the latest render's handler), the window moves in bands of 8 rows
(`BAND`), so scrolling within one renders nothing, and a save (a new `updatedAt`) keeps the row
(`sameEntry` in `tree-model.ts`: only what rows show or act on counts). Test:
`DocumentTree.renders.test.tsx`.

Rows and favorites fetch their page ahead of the click (`useDocPrefetch`, `prefetchDoc` from the
plugin API: after a 60 ms rest and on the press), so it opens whole.

Hover card (`DocHoverCard.tsx`): each row has a `useHoverCard` from `@lydie/ui`
(React Aria's preview trigger). After 1.5 s on a row (twice the default, so crossing the tree
does not set it off), a card beside the sidebar fades in and shows
plugin-api's `DocCard` (also the link popover's card): the cover, emoji, title, the opening lines
(`summarizeDoc`: headings, text, lists, tasks, quotes, code; six lines at most, a title-repeating
first heading skipped) and edited / documents inside / words.
The pointer can move onto the card and it stays open there. While one is open (and briefly after),
the next row's card replaces it at once. Tooltips are timed apart: one that was just open does
not make a card instant, and no card opens while the pointer is on a row's buttons (toggle, "+",
"…"); back on the row the rest starts over. The card is the row's sibling, so events inside it never
reach the row. A press on the row, scrolling, Escape, typing, the context menu, renaming and
dragging put it away; touch never opens it. The open document's row has none (it would repeat the
page on screen), and a row that comes under a still pointer (a scroll, a folder opening, the open
document being revealed) waits until the pointer moves. Tests: plugin-api's `doc-summary.test.ts`, the "hover card" test in
`DocumentTree.test.tsx`. The context menu is plugin-api's `documentMenuItems` (shared with Home), with
`documentMenu` contributions (one with a `submenu` opens it beside the menu: page-decor's "Icon", the icon picker); "Move to trash" goes through its `moveToTrash`. Rows are draggable into tab groups (`DRAG_TYPES.doc`).

The same tree is offered to other plugins as the `documentTree` contribution (`<DocumentTreeView>` in
`@lydie/plugin-api`, props `DocumentTreeProps`): `space` (one hosted space's top level), `filterRoot`,
`dragKey` + `onForeignDrop` (a page dragged in from another tree: the handler, e.g. move to that
teamspace; without one the drop is refused), `createInput`, `expandedKey`, `scroll: "parent"`
(as tall as its rows, virtualised against the nearest `[data-scroll-root]` or scrolling ancestor),
`emptyState` (accepts drops). The hosted spaces sidebar (`plugins/team/src/SpacesTree.tsx`) is one
tree per group. Tests: `tree-model.test.ts`, `DocumentTree.test.tsx` (fake backend: space filter,
moves within a tree, foreign drops, refused drops).
