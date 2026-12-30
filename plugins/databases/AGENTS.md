# AGENTS.md - @lydie/plugin-databases

Built-in plugin "Collections" (called databases in the code, contract and folders): a collection is a
page whose sub-pages share properties and views. A collection is made as one ("New collection", the
slash item "Collection", a CSV import) and stays one: nothing in the UI turns a page
into a collection or a collection back into a page (decided Nov 2026, LYD-489). The operations
`database.create { documentId }` and `database.delete` remain for agents and the API, and the open
page follows them. Its views show on its own page (under the page's text) and inline
(`![[Name.base]]` / `![[Name.base#View]]`, or `![[<id>.base]]`, in any document).

User-facing words: collection (never "database"), page (never "row"), properties, views, filter,
sort, group / sub-group, summary. One exception, so people who look for a database find it: the
slash item's description starts "A database:", and "database", "table", "board", "kanban",
"spreadsheet" and "tracker" are keywords of the slash items and of the palette's "New collection"
and "Import CSV as collection…" (`COLLECTION_WORDS`). "New collection" is also in the menu on the sidebar's "New document" row (`newMenu`), and a page's menu has "New
collection inside" (`databases.newInside`, not on a collection). Code names (`database.*` operations, `data-testid`s,
component names) stay as they are.

Licence: AGPL-3.0-only.

## May depend on

`@lydie/plugin-api` only (plus `react`, `react/jsx-runtime` and files inside this plugin).
`scripts/check-boundaries.ts` is authoritative and runs in CI.

## Rules

- Data only through the plugin API: `useDatabase`, `useDatabaseView` (`@lydie/plugin-api/databases`),
  `useQuery`, `useOps`, `backend.transaction` for multi-operation steps (paste). No SQL.
- Every change to data is an operation (undoable). View settings go through
  `ViewContext.updateView` (a patch: only the given config fields change), which is personal: see
  "Personal view changes" below. Creating, renaming, duplicating, reordering, retyping and deleting
  views are operations right away.
- Value editors and value rendering are the shared ones in `@lydie/plugin-api/databases`
  (`PropertyEditor`, `PropertyValueView`); do not fork them here.
- Lists that can grow are virtualised (`virtual.ts`, re-exported from `@lydie/plugin-api/grid`):
  windows of the view are fetched as the user scrolls (`windowFor`, pages of 100, at most 1,000
  rows per window). Which window is `dataWindow` in the contract, shared with
  the phone's driver; `useNextWindow` moves to it once per frame, since the total or groups it goes by may be old.
- Select elements in tests by role, label or test id.

## Contributions

- `documents` body slot `database` (`CollectionPage.tsx`): a collection's page shows its own text
  (the slot's `fallback` editor) above `DatabaseScreen` when it has any, with "Hide description"
  / "Show description" per tab; without one the views follow the title, and "Edit description"
  in the page's menu (`databases.describe`, tab state `DESCRIBING_KEY`) opens it (and goes to
  the top). A collection's own page is laid out as a sheet, not as a page of text: full width
  unless its frontmatter says `full-width: false` (`pageFullWidthOf(properties, true)`), and the
  doc view gives it a smaller title 12 px under the page's bar (page-decor's "Add icon" / "Add
  cover" show on hover at the right of the title's line) and 3rem of padding (`--page-pad`,
  which the insets below follow). The editor is rendered in the same place for plain pages and
  collections (wrappers with `contents`), so an agent turning a page into a collection or back
  (`database.create { documentId }`, `database.delete`) never remounts it: keep it that way, a
  remount shows a stale body.
- The page scrolls as one (`useDocumentScroller` from the plugin API, `page-scroll.tsx`): the doc
  view's title and decor, the description and the views (`data-testid="collection-views"`) are in
  its scroll container, in both directions, so the title leaves with the rows as on any page. The
  bar of views and the chips (`views-bar`) are `position: sticky` at the top, the table's header
  under them (`--view-top`, the bar's height, measured by `usePageBar`). Never resize a scroller or
  animate a height as it scrolls: the head used to fold away (LYD-489), which laid the table out on
  every frame and made the scrollbar jump. While the bar is pinned the collection's icon and name
  show at its left (`FoldedTitle.tsx`); pressing it scrolls back to the top. Once pinned, the view is
  kept at least as tall as the room under the bar until the page is back at its top (`data-held`),
  so a search or another view with few pages does not pull the title in; another view starts at
  its own top. What is pinned sideways is `100cqw` wide (`--page-width`), as the page itself is as
  wide as its table. `usePageScroll()` tells a view whether it scrolls with the page or (null:
  embedded) inside itself: a virtualised view reads its place with `scrolledBehind`. A
  board's columns still scroll inside themselves, at most as tall as the room under the bar, and
  leave the wheel to the page until its title is gone (`data-page-moves`). Where the doc view does
  not offer its scrolling, the views fill the page (at least 70vh under a description) and scroll
  inside themselves.
- On its own page the bar of views (tabs and toolbar) and the chips keep to the title's column
  (`pageColumnClass(fullWidth)`: as wide as the text, or the full-width page's), so the bar never
  stretches past the title; the views start at the column's left edge and run to the right edge
  of the window (the views' own insets in `DatabaseScreen.tsx`, `pageInset` for the skeleton's
  rows in `skeleton.tsx`; they mirror the title column for normal and full-width pages
  (read by `CollectionPage.tsx`): change them together). Views that scroll
  sideways (table, board) span the whole width and take the inset inside their own scrolling
  (`--table-inset`, `--view-inset` with `BOARD_SCROLL`), so they bleed left instead of being cut
  at the column's edge; list and calendar never scroll sideways and are padded.
- One left edge: what is _in_ a control starts on the page's column (the title, the open tab's icon
  and line, the chips, the header's icons, the pages' names) and its fill on hover reaches out past
  it (`-ml-*` by the control's padding). Icons take a small negative margin for the room around their drawing.
- Loading shows skeletons, never a spinner (`skeleton.tsx`, outside the lazy chunk; bars are the
  shared `Skeleton`, hidden for the first 150 ms so a quick load shows none). Before the
  collection or the views' code is there: `ScreenSkeleton` (the page shows it as soon as
  `database.list` says the page is a collection; embeds use it `compact`). Before a view's first
  result: the view's own rows and cards as placeholders (`placeholderItems`, `PLACEHOLDERS`; the
  board `BoardSkeleton`), so nothing moves when the pages arrive. Rows and cards scrolled to
  before their window loads draw the same bars.
- `links` embed renderer `database-embed` (`*.base` targets): `InlineDatabase`, compact, with
  "Open as page". It shows the collection the source page's embed link resolved to (`doc.links`;
  a path such as `Reading list 2/Books.base` tells two "Books" apart), else the first with the
  name; unboxed (`data-embed-bare`: the editor's embed border and padding are dropped and it
  spans the editor's whole width: the title and the bar of views keep to the text column
  (`data-embed-column`, max width in editor-content.css), a board, list or calendar starts there
  (`data-embed-inset`) and runs on to the right, and a table spans the whole width with the text
  column's start as its inset (`--embed-start`, `EMBED_TABLE_INSET`), so its names line up with
  the text and it scrolls sideways from edge to edge). A table and a list in an embed are as
  tall as their pages and scroll with the page around them, with no box of their own (`flow`,
  `flow-scroll.ts`): they render what that page's scroll container shows of them, keys and drags
  scroll that container, and a hit is tested against where the table is now. The header does not
  stay in view there. A board keeps a height (420 px), since its columns scroll inside themselves;
  events kept inside the embed (Cmd+Z runs the app's undo). A collection that is gone shows as a
  one-line card in the text column (`MissingCollection`): in the trash (with "Restore"), no
  longer a collection ("Open"), deleted for good, or no collection by that name.
- Commands: "New collection" (`databases.new`, bound to `database.create`: blank, right away, as in
  Notion; top level, unique titles, opened with its title selected for naming); "New collection
  from template…" (`databases.newFromTemplate`: the same from a starter, see "Starters"); "Import CSV as collection…" (`databases.importCsv`: a
  file picker for .csv/.tsv/.txt, then a top-level collection titled after the file, unique, made
  by `database.create`, `database.changeSchema` and `database.writeRows` in one
  `backend.transaction`, one undo step, and opened); "Export view as CSV" (`databases.exportCsv`,
  only while a tab shows a collection's own page: the view it shows, registered by the screen in
  `export-target.ts` because the command cannot read tab state).
- Importer `csv` (Settings → Import and export, `.csv`/`.tsv`, `table-plan.ts`): each file a
  collection under the import's page "CSV" (`runImport` always writes under a root page).
- `databases.openView` (hidden, args `{ databaseId, viewId, mode? }`): opens the collection on a
  view by setting its page's tab state (`COLLECTION_STATE_KEY` + `:view`, `CollectionPage.tsx`); in
  the active tab when it already shows the collection. The sidebar tree's view rows run it.
- A page an agent made in the last 15 s fades in on a green tint (`fresh-row.ts`: `useFreshRow`,
  `--animate-row-in` in @lydie/ui), decided when the row first mounts so scrolling does not
  replay it. Pages that arrive together land one after another (`freshDelay`: 70 ms apart, a
  new wave after a pause, capped), so a collection an agent fills is seen being filled. There is
  no line above the views about an agent's run (removed as noise): Settings → Activity lists runs
  and undoes them.
- No sidebar section of its own: collections are found in the tree, where they are pages
  (a "Collections" list beside it was removed as redundant).
- Document menu: "Edit description" (`databases.describe`) on a collection of pages. No "Turn
  into collection" / "Turn back into page" (removed: collections are made, not converted).
- Slash items (`slash.ts`): "Collection" (a blank child collection of this page, embedded here),
  "Collection from template…" (the same from a starter) and "View of a collection…" (overlay `databases.pick`, then an embed). "database" still finds them,
  as do "kanban", "calendar", "spreadsheet" and "tracker".
  The embed they write (`embed-target.ts`, tested) names the collection by title in a folder window
  (`services.vault`, hence the `vault` permission: the file bridge rewrites embeds on rename, and
  Obsidian reads names) and by id elsewhere (`![[<id>.base]]`): a name only stays tied to the
  collection once the page's links are indexed, and a rename before that (a hosted page's body is
  saved seconds after the edit) would leave it matching nothing. An export writes the name again
  (contract `planFolder`'s `databaseLink`). New collections still get a title no other page has
  (`unique-titles.ts`), since `X.base` matches any page titled X.
- Templates for a collection's new pages (LYD-499): pages of the collection listed in
  `config.templateIds`, left out of every view, count and relation picker; one may be
  `config.defaultTemplateId`. The UI says "Templates for {Collection}". `NewButton.tsx` is the
  toolbar's split "New": the main part makes a page, the chevron lists "Empty page" and the
  templates under "Templates for {Collection}" (with none, the heading stays with a line saying
  what a template is, as in Notion), then "New template" and "Edit templates…" (open, rename, duplicate, default, delete).
  `ctx.createRow` applies the default everywhere the UI adds a page (toolbar, table, board, list,
  calendar; what the group, filter or day implies wins over the template's values); pass
  `templateId: null` for an empty page. `ctx.rowInput` (paste) and API/MCP calls apply none.
  The model is `@lydie/contract/collection`'s `templates-model.ts`, `templates.ts` the operations, each one undo step. A
  template is made with `doc.create`, so it takes no unique id. Deleting the default clears it; the
  page stays in `templateIds`, so restoring it from the trash brings back a template.
  A template's page shows `TemplateBanner.tsx` (documents slot `top`, before page-decor's cover):
  "Template for {Collection}", the default switch, and "Done", which closes the panel it is in or
  opens the collection. The sidebar tree never lists a collection's pages, so templates are not in
  it either; search and the quick switcher do find them.
- In a folder a template is an ordinary Markdown file in the collection's folder, and Obsidian's
  Bases list it as a row (a known difference). A native filter by file name is not written: it
  would go stale when a template is renamed, and be read back as a filter the user set.
- Starters (LYD-499): "New collection from template…" and the slash item "Collection from
  template…" open `StarterPicker.tsx` (overlay `databases.starters`). Never put the picker in front
  of "New collection" or "Collection": making a collection is one step, blank. `starters.ts` is the data (pure, tested: names
  only, 3 to 8 properties, 2 or 3 views, at most 3 pages and 2 templates per collection);
  `start-collection.ts` makes it from existing operations in one `backend.transaction`.
- The collection-wide filter (`database.update({ filter })`) has no UI on purpose: it exists for
  `.base` files.

## Automations and buttons (LYD-501)

Rules a collection keeps, which @lydie/runtime carries out as operations inside the change that
sets them off (one undo step, for whoever made the change, also on the hosted core and for agents;
see the runtime's AGENTS.md, "Automations"). Edits made outside operations (a file changed in
Obsidian and read by the file bridge) set nothing off.

- Overlay `databases.automations` (`AutomationsDialog.tsx`, loaded lazily through `lazy.tsx`),
  props `AutomationsProps { databaseId, propertyId?, buttonId? }`. Opened from the page's menu
  ("Automations…", document menu, any collection), from a stored property's column menu ("Add
  automation when this changes": a new automation on that property) and from a button's settings.
  Not on the views' toolbar: automations are the collection's, not a view's.
- The list: each automation with its on/off switch, name and sentence ("When Status changes to
  Done, set Completed to today"); a row opens the editor; delete on hover. Each change is one
  `database.update { automations }` (the whole list), one undo step.
- The editor: name (default: the sentence), "When" (a page is added, or a stored property
  changes / changes to / is cleared / is filled in, the value edited with the shared
  `PropertyEditor`), "Then" (the actions editor), the sentence as a preview, and what is still
  missing in the footer (`problemOf`).
- `ActionsEditor.tsx`: one editor for a button's actions and an automation's. Actions: set values
  on this page, on the pages a relation links to, or add a page to a collection (title with
  `{Property}`, values, "Link back" through a relation of that collection to this one). Each value
  is a property, how it is set (a value through `LiteralValue` = `PropertyEditor` in an
  `EditorPopover`, empty, a day from today, now, whoever made the change, a value of the page, add
  to it) and its input on the line below.
- `automation-model.ts` (pure, tested): the sentences (`triggerText`, `actionText`,
  `automationText`, `buttonText`, `valueText`), what each type can be set to (`valueKindsFor`,
  `valueOfKind`), new automations and actions, `problemOf`, list edits.
- The **button** property type ("Actions" in the type picker): the table, cards and the list show
  `ButtonValue` from the plugin API (the grid ignores presses on buttons, so pressing never starts
  editing). A new button opens its settings at once; the column menu says how many actions it runs
  and has "Edit button…" (label and actions, saved with `database.updateProperty`).

## Web clips

A collection can take types of web clip (`config.clips`), which then land in it instead of the
inbox (`inbox.capture`).

- Settings → Integrations → Web clipper (`ClipperSettingsPage.tsx`, page id `web-clipper`, every
  kind of workspace): a row per type with a select of where it lands: the inbox, a collection, or
  "New collection" (named after the type, a property per field). One collection takes a type:
  choosing it takes the type from the others in the same transaction. The inbox's own collection
  is not listed beside "Inbox".
- Under a type that goes to a collection: how many of its fields fill a property, and "Match
  fields", which lists them, each a chip with a menu ("Match by name", a property, "Leave out"),
  and "Add N properties" for the fields that stay on the page. Every change is one undo step.
- `clips-model.ts` (pure, tested): which collection has a type (the oldest that takes it, as in
  the runtime), what changes when a type is sent elsewhere, the summary, the chips, the fields
  without a property.

## Personal view changes (`overlay.ts`, `context.tsx`)

- `updateView` writes filter, sorts, groupBy, subGroupBy, columns, summaries, limit and layout to a
  per-device overlay in `app.storage`: key `overlay:<viewId>` on the collection's page,
  `overlay:<viewId>:embed:<sourceDocId>:<target>` in an embed (the plugin's own storage). Only keys that differ
  from the saved view are kept; the view shown is `{ ...saved.config, ...overlay }`, so a view
  saved underneath shows through wherever the overlay has no opinion.
- `ctx.view` is the merged view; `ctx.savedView`, `ctx.overlay`, `ctx.edited`. The query gets
  `viewId` plus the overlay (and the search) as `view.config`.
- An option renamed while the view is open is renamed in the overlay's filter and groups too
  (`renamedOptions`, `renameOptionInView`), as `database.updateOption` does in the saved views.
- "Edited · Reset · Save for everyone" at the end of the chips row (`ViewChips.tsx`): save is one
  `database.updateView` (one undo step) then clears the overlay; without edit access (hosted
  view/comment) it reads "Only you see this".
- New pages and group moves follow the effective view: with a personal filter or grouping,
  `ctx.createRow` computes the implied values itself (`impliedValues`, which the runtime uses too) instead
  of passing `viewId`, and `ctx.moveRow` sets the effective group's value with `database.setValues`
  in one transaction. Use `ctx.moveRow` rather than `database.moveRow` directly.

## Filters as chips (`ViewChips.tsx`, `filter-ui.tsx`; `chips-model.ts` in the contract)

- Under the toolbar, only while the view has filters or personal changes: each filter as
  "Property · operator · value" (each part a picker, × removes), then a "+" that opens the Filter
  menu. Choice and list operators follow the number of values ("is" ⇄ "is any of"). A relation's
  value is picked from the related collection's pages (all of them, not only the ones the property
  offers) and stored by id, as relation values are; the chip shows their titles
  (`RelationFilterValue.tsx`, also the advanced builder's value). Or-groups or
  nested groups show as one "Advanced filter" chip that opens `FilterBuilder`.
- Filters only. Sorting and grouping are set in Display and are not repeated as chips: the view
  shows them itself (the table header's arrow on a sorted column, with "Remove sort" in the
  column's menu; the group lines). Keep it so: the row has to stay one line for an ordinary view.
- The row is not a `ul`: in an embed the editor's list styles would reach it.
- The toolbar's "Filter" menu (also `F` while the screen has focus, outside fields and the grid)
  picks a property, or a select/status option typed by name; a new filter opens its value.
  "Advanced filter…" switches the menu to the and/or builder.

## Layout of the code

- What the phone app shares (columns, table items, group labels, summaries, implied values, the
  search filter, the templates model, value formatting) is in `@lydie/contract/collection` and
  comes through `@lydie/plugin-api/databases`. Its tests are there.
- `DatabaseScreen.tsx`: view tabs, toolbar, chips, the active view; per-tab view choice
  (`useTabState`), the overlay (`useViewOverlay`), the `F` key.
- `context.tsx`: `ViewContext` (definition, effective view, params with overlay and search,
  `updateView`, `openRow`, `peekRow` = open to the side, `createRow`, `rowInput` (the
  `database.createRow` input `createRow` would run, for a transaction), `moveRow`, `savedView`,
  `overlay`, `edited`, `saveView`, `resetView`, `saveBlockedReason`), `useDraft` for edits faster
  than a re-render.
- Look of the controls: view tabs are text pills with a line under the open one, sitting on the
  bar's bottom border; tabs and toolbar share one line that never wraps (as in Notion, the tabs
  take the bar's width and the ones that do not fit go under "N more…", measured from invisible
  copies before paint, `tabs-model.ts`; the open view always shows, in its place, and is the tab
  whose name truncates when even it does not fit; "add a view" stays beside them; Filter and
  Display keep their labels in an embed too, unless the bar is under 480 px (a phone, a narrow
  panel: `NARROW_BAR` in `Toolbar.tsx`), where they are icons with tooltips and an open search
  lies over the tabs, Filter, Display, the field and New on one line);
  chips are 24px segmented pills ("icon label | operator | value | ×") in `text-xs`; menus have a
  fixed width.
- The board's look (its classes are in `skeleton.tsx`, so `BoardSkeleton` has the same sizes):
  columns on a light gray (`gray-950/[0.035]`, darker while a card is dragged over), the option's
  pill and the count on top, "+" on hover and "New page" at the bottom. Cards are raised
  (`bg-elevated`, lighter than the column in dark mode; a hairline ring and a soft shadow) and
  leave out the properties the column and lane already say. A card drags whole; a grip at its top
  right shows on hover. The dragged card fades in place and the drop line is drawn in the gap
  between cards, so nothing moves while dragging; a column clears its line by the pointer's
  position (`relatedTarget` is null in Safari).
- `PageSheet.tsx` (its context is `peek.ts`): `ctx.peekRow` ("Open" on a page, Space in the table, a new page from the
  toolbar) shows the page in a panel that slides in from the right over half of the tab: the
  registered `doc` view rendered in a portal on the tab's panel with a tab of its own to read (not
  one in the layout, so scroll and selection are not remembered). The collection beside it stays
  in use and its card does not change; the panel floats 4px inside the card, its right corners following the card's (card radius less the gap), with the popovers'
  edge (`shadow-popover`, `rounded-lg`). Another "Open" swaps the page.
  The open page is tab state (`<stateKey>:peek`), so it returns with the tab. A page without a
  name ("" or "Untitled": a new page from the toolbar or the table) opens with its title focused,
  so it can be named at once: the panel's tab gets `{ focusTitle: true }` through `TabProvider`'s
  `state`, which the doc view reads as for "New document". A page opened from
  inside the panel stacks on it (the panel steps back, inert). Escape with focus in the panel
  (once the editor has no use for it), Escape in the collection's tab that nothing there used
  (the table closes the panel before unwinding its selection), or × closes; "Open as full page" and "Open to the side"
  move the page out; "Open as full page" first grows the panel over the whole tab (300 ms,
  ease-in-out: width, insets, the card's corners, its edge fading), so the hand-over to the tab
  does not show (a stacked panel moves at once). The three sit at the right of the page's bar,
  where a page has its •••; the panel's tab state has `bare: true`, so the bar shows no
  breadcrumbs, Comments, Share or ••• there. Swapping pages cross-fades the two in place (opacity only, 180 ms; the page before stays mounted
  meanwhile). `usePeek().docId` is the open page (only what shows it reads it; `ctx.peekRow` and
  `ctx.closePeek` come from `usePeekActions`, so opening a page re-renders no more): the table rings its row like the active cell
  (`Overlay.tsx`; the ring glides between rows by transform)
  and keeps its button showing, reading "Close" (`ctx.closePeek`, which slides the panel out like
  its ×).
  The panel's left edge resizes it with the sidebar's elastic handle (`useElasticPanel` /
  `ElasticHandle` from the UI package): width per device in `peekWidth`, half the tab
  by default; dragged shut it closes.
- View types: table, board, list, calendar, chart. There is no gallery (removed Nov 2026): a stored
  view of a type Lydie no longer has opens as a table (`viewTypeOf` in the contract).
- `chart/` (LYD-452): a chart view draws the view's pages instead of listing them
  (`layout.chart` in the view config, `ChartSettings` in the contract; in a `.base` file a table
  with `lydie.type: chart`, like the calendar). Bars (categories as labelled horizontal bars,
  dates as columns over an axis), a line (dates, gaps filled with zeros, optionally a running
  total; averages, lows and highs get an axis that hugs the values), a donut with a legend (beside
  the ring when the card is wide enough, under it otherwise: a container query), one number (with
  an optional goal drawn as a bar) and a heatmap (a column per week, a square per day of a date
  property, as many weeks as fit up to 53 or the chart's `weeks`; streaks and active days under
  it). Each mark is one group of the view's grouping ("Split by" in Display; the heatmap groups by
  day itself, the number not at all); the value is a count of pages or the sum, average, lowest,
  highest of a number, or the number of pages with a checkbox checked. Counts come from the
  groups (exact at any size) and other measures from the view's summaries per group
  (`aggregates: true`). The table's summary row (`SummaryRow.tsx`) reads the same field. Both read
  every page of the view (`useViewRows`; a heatmap only its weeks) for what the backend leaves
  out: formulas, rollups, a backend without summaries, and titles of relation groups. `chart-model.ts` in the contract (what to ask the view for, the figures, axes) is pure and tested; `ChartView.tsx`
  draws in SVG by hand, marks in `currentColor` with literal `text-*` classes (option colours, or
  the chart's one colour), and animates in with `--animate-chart-*` from @lydie/ui. Display for a
  chart is only "Chart" (draw as, measure, of, days from, weeks, goal, running total, colour) and
  "Group" for bars, line and donut.
- An embed that names a chart view (`![[Books.base#Pages per month]]`) is a dashboard card
  (`data-embed-card`, `DatabaseScreen`'s `card` header: the view's name, the collection as a link,
  "Open ↗" on hover) with no tabs, toolbar or chips, so cards sit side by side in columns.
- `row-menu.tsx`: the right-click menu on a page in the table, board, list and calendar (also
  the menu key / Shift+F10 on a focused row, card or item): "Open" (`peekRow`), "Open as full
  page", "Open in new tab", "Duplicate", what other plugins add to a document's menu
  (`documentMenu`), "Move to trash" (`database.duplicateRows` / `deleteRows`, one undo step each).
  On a row picked with others in the table it acts on every picked row (new tabs, duplicate,
  trash); on any other row the picks go. Board, list and calendar mark their items with
  `data-menu-row` / `data-menu-title` and put `rowMenuHandlers` on the container; inside a text
  field the browser's own menu stays.
- `ViewTabs.tsx` (add/rename/duplicate/export as CSV/change type/delete/drag to reorder; a view's menu has no
  button, so nothing appears on the open tab: it opens on right-click, a click on the open tab, or
  Shift+F10 / the menu key, and starts with the view's name as a field, saved as the menu closes; "New view" lists the
  types with their `xs` drawings from the UI package and a line on each), `Toolbar.tsx` (
  "Filter", "Display" = sort, group/sub-group, card or calendar settings and properties with order
  and visibility in one popover, a search icon that the field grows out of (width, 200 ms) and
  shrinks back into, New with its templates; keep the
  toolbar to these, new settings go inside Display; row height and board column colours have no
  UI), `ViewChips.tsx`, `FilterBuilder.tsx` (advanced; its `FilterEditor` takes any properties, filter and onChange, so relation settings reuse it) over
  `filter-model.ts` (in the contract, pure, tested), `PropertyMenu.tsx` (column settings; `TypePicker`: every type in a grouped
  two-column list, used to add a property in one click and to change a type; type config: relation target
  with "Also show on {Collection}" on by default and "Offer" (`relation.filter`, LYD-485: which
  pages the picker offers, edited with `FilterEditor` over the other collection's properties;
  choices only, linked pages stay), rollup (its target: any property of the related collection
  but the rollup itself, formulas and rollups included, LYD-487), formula editor with the contract's parser,
  number format for numbers, rollups and formulas). The formula editor's "Functions" panel (LYD-500, `formula-reference.ts`, pure
  and tested) lists the collection's properties (as the evaluator reads them: `note.X`,
  `formula.X` for formulas, rollups and authors, `file.name`/`ctime`/`mtime`) and the contract's
  `FORMULA_FUNCTIONS` by group, searchable; hovering or focusing an item shows its signature,
  description and example (a relation's example uses a property of the linked collection), and a
  click inserts it at the cursor (inside the parentheses of a call that takes arguments). Add
  functions in the contract, never here.
- `table/`: the table on the grid engine (`@lydie/plugin-api/grid`). `TableView.tsx` wires the
  engine's interaction store (active cell, range, editing, picked rows, drags, resize) to the data
  window (`useDatabaseView`, which paints `setValues`/`rename` optimistically) and carries out
  commands: edits (to every picked page when the edited one is picked), paste/fill/clear (one
  operation, or one `backend.transaction` when titles change: one undo step; rows outside the
  loaded window are read first), copy as TSV + HTML table, row drag (`ctx.moveRow`), column move
  and resize (saved once on release through `ctx.updateView`, painted meanwhile via `--c<i>` CSS
  variables). A paste with more lines than there are pages below its first cell adds pages for the
  rest (values parsed per column, `ctx.rowInput` so they follow the effective view, created in the
  paste's transaction; extra columns are clipped); not in a grouped view, where it clips as
  before. A view without pages pastes from its first cell with nothing selected. A block of 2+
  lines and 2+ columns pasted into a collection with no pages and only its title property builds
  it (`table-import.ts`, `table-write.ts`): the first line names the title and new typed
  properties, the rest are pages, one transaction. `TableRow.tsx` (memoised rows; a cell subscribes only to whether it is selected),
  `Overlay.tsx` (range, rounded active cell, fill handle, drop lines, the editor's anchor; frozen
  part in a sticky layer; its layers are 0 by 0, so every box, drop lines included, takes its
  size from the geometry, never `inset-*`). A row drag fades the row in place and shows a card
  with its title under the pointer (`RowGhost`, on the body, moved by the drag's pointer events
  without a render), with the grabbing cursor; `Header.tsx`, `SummaryRow.tsx`, `GroupRows.tsx`, `BulkBar.tsx`,
  `cell-values.ts` (copy text, type-aware paste parsing, fill lines; pure, tested).
  Rules: never position anything by measuring cells (geometry comes from the store); render rows
  only when the window moves (scroll updates it once per frame); keep the selection in the store,
  not in props. Rows have one height (`layout.rowHeight`), whatever is in them: "wrap cells"
  (`layout.wrapCells`, no UI) shows as many lines of a text value as the row holds (`LINES`: one
  in a short row, so nothing wraps there) and ends them with an ellipsis; pills and chips never
  wrap. The title column is frozen (`FROZEN`); the view config has no setting for more.
  On a collection's own page the wrapper sets `--table-inset` (DatabaseScreen `TABLE_INSET`); the
  table measures it and scrolls it as a leading margin, so the table bleeds left when scrolled.
  "Open" on the title cell is mounted under the pointer only (a Button per row costs frames while
  rows are recycled); with a coarse pointer (touch, `useCoarsePointer` in `coarse-pointer.ts`),
  where there is no hover, it is on every row, and the row checkboxes and the summary row's
  "Summary" show without hover too (`pointer-coarse:`). Use `pointer-coarse:` for any new
  hover-only control a touch screen needs.
  Pointer: a plain click edits the cell (the editor opens over the cell, `EditorPopover`
  `nonModal`: non-modal and without animation, so the view still scrolls and takes hover, a click on
  another cell moves the editor there, and scrolling commits and closes it; a checkbox flips; computed cells are only selected), Cmd/Ctrl+click selects without
  editing, drag or Shift+click selects a range. Picked pages get a floating dark bar at the bottom
  of the tab (`BulkBar.tsx`, a portal on the tab's panel, so it stays put while the page or an
  embed's page scrolls), as wide as its buttons and centred, at most a normal page's text column
  (`pageColumnClass(false)`, also on a full-width page). In a collection's page panel it stays on its table. Header, summary and group lines use the rows' `border-gray-100`.
  Keys: arrows/Tab/Enter/Escape, Shift+arrows, Cmd/Ctrl+arrows (data edges), Shift+Space (row),
  Ctrl+Space or Shift/Mod+click a header (column), typing edits, Delete clears, Space peeks (toggles
  a checkbox; on a range, checks all its checkbox cells, or unchecks them when all are checked), X / Shift+X pick rows, Cmd/Ctrl+A picks all, Shift+F adds a filter, Cmd/Ctrl+D /
  Cmd/Ctrl+R fill down / right (the range's top row or leftmost column, or the cell above / to the
  left of a single cell; through `fill`, so one undo step, values converted per column type and
  computed columns skipped).
- Group order (`group-order.ts` in the contract, pure, tested): a group's "Order" in Display can be "Manual", the
  view's `groupBy.order` (Bases `groupOrder`: only the listed groups show, in that order). Display
  then lists every group (the shown ones in order, then the rest, "No value" always among them; the
  full list comes from a query of the view without the order, `useAutomaticGroups`) with a switch,
  drag and up/down; "Show all"; the last shown group cannot be hidden. Picking Ascending or
  Descending drops the manual order. On a board, a column's header drags to reorder, and its
  "…" menu has Move left/right and Hide column; the first such change turns the automatic order
  into a manual one (with empty columns hidden by "Hide empty groups" kept in it).
- `board/BoardView.tsx` (a window per column, swimlanes, drag cards with optimistic placement;
  `Card.tsx` with covers). A column renders only the cards within a band of its viewport: cards
  are measured as they render (`ResizeObserver`; an estimate before), spacers take the rest's
  room, and a drop's place comes from those heights by binary search (`board-layout.ts`, pure,
  tested), not from every card's box, `ListView.tsx`, `calendar/` (month/week, drag to move,
  drag edges for ranges, click a day to create; `calendar-model.ts` in the contract, pure, tested). A calendar
  item shows the view's visible properties that have a value under its title (one line in a
  month, up to three in a week), leaving out the date that places it and buttons
  (`calendarColumns`). Unlike the other views, a calendar counts a property it does not list in
  `columns` as hidden (`allColumns`), so it shows only titles until properties are ticked in
  Display, and the menu's switches read the same rule.

## Tables of text in and out

- `table-import.ts` (pure, tested), on `parseTableText` and `inferColumn` of
  `@lydie/plugin-api/grid`: RFC 4180 parsing (quotes, `""`, line breaks in quotes, CRLF,
  BOM; blank lines skipped), the delimiter (comma, semicolon or tab) that splits the first lines
  evenly, and `tableFromRows`: first line = names ("Column N" when empty, "Name" for the title,
  a number after a repeat), first column = titles, other columns typed from their non-empty
  values: number (`parseNumberText`; a currency every value shares sets `numberFormat: currency`,
  all-percent `percent`, thousands `commas`; leading zeros and "+" stay text), checkbox, date
  (`parseDateRangeText`, day first for the column when one value has a day over 12; time and
  range set `includeTime`/`range`), url, email, select (at most 12 short values, each used twice
  on average; options in order of appearance, colours cycled), else text. Any disagreement is text.
- `table-write.ts`: writes such a table into a collection that has only its title, inside the
  caller's transaction (`changeSchema` then `writeRows` in calls of 1,000).
- `table-export.ts` (pure parts tested): the view as this device shows it (saved view plus overlay,
  not the search) read in pages of 1,000 with groups off, each page once; the visible columns in
  order; values as `cellText` copies them; RFC 4180, CRLF, UTF-8 with a BOM; named
  "<Collection> - <View>.csv"; saved with `app.saveFile`. Import of an export round-trips (test).
  The view's menu "Export as CSV" exports that view (also another tab's view, right-clicked).

## Controls

Shared components only (`@lydie/plugin-api/ui`): Button, Checkbox, Switch (on/off settings),
Select, TextField/Input/TextArea, `MenuButtonItem` for rows in panels. A plain element stays only
with a comment saying why (rows and cells recycled while scrolling, drag sources, segments of a
chip, invisible hit areas) and takes the shared recipes (`buttonStyles`, `CheckboxMark`,
`focusRingInsetClass`) instead of its own classes.

## Tests

`bun test` (DOM preload from `@lydie/ui`'s `test/setup.ts`, see `bunfig.toml`): the row menu, automation
sentences and editor model, web clips (`clips-model`, the settings page), embed targets and unique titles (`embed-target`), filter model, chips model, overlays, slash items, starters, cell values (paste parsing, fill), calendar arithmetic,
CSV import/export (`table-import`, `table-export`, `table-plan`). End to end:
`apps/web/e2e/databases.e2e.ts` and `databases-perf.e2e.ts` (`bun run test:e2e:databases` in
`apps/web`).
