# AGENTS.md - @lydie/plugin-editor-view

Built-in plugin: the view for `/d/:id`, a document: title and editor.

Licence: AGPL-3.0-only.

## May depend on

`@lydie/plugin-api` only (plus `react`, `react/jsx-runtime` and files inside this plugin).
`client/scripts/check-boundaries.ts` is authoritative and runs in CI.

## Rules

- Data only through the plugin API (`useQuery`, `useOps`, `backend.query`); no SQL, no filesystem.
- Every user-visible action is an operation defined with `defineOperation` in `@lydie/contract`.
- Select elements in tests by role, label or test id, never by styling classes.
- Permissions: `vault` (a folder's link format, for the links it writes: `linkStyleOf`).

## What it does

Loads the body with `useQuery("doc.get", { includeBody })`, converts with `app.editor.fromMarkdown`/`toMarkdown` (splice-preserving), saves through `doc.updateBody` debounced (400 ms) with `history: false`; each save's text (its parse, cached by `@lydie/markdown`) is the next save's original, so a session's saves stay small. Saving is `BodySaver` (`body-save.ts`): clean, dirty, saving or failed; one save at a time, edits made meanwhile go after it; the body is unsaved until a write succeeds, and a failed one shows a toast and goes again at the next flush (a pause in typing, blur, `pagehide`, unmount). A failed rename puts the stored title back in the field unless typing has moved on. Takes outside changes when there are no unsaved edits, in a hidden tab (the pool's) only once it shows again, never with a collaborative body. Title renames wait for a pause in typing (`RENAME_DELAY`, 400 ms; written at once on blur, Enter, unmount and `pagehide`) and coalesce per document; meanwhile the tab title and the breadcrumbs show what is typed (`title-drafts.ts`), the sidebar after the rename. Restores scroll and selection from the tab state; `route.heading` / `route.blockId` scroll there (also when they change in place); tab state `focusEditor: true` focuses the editor once opened. Enter or ArrowDown in the title moves into the body; Shift-Tab in the body with nothing to outdent moves back to the title (a priority-50 extension under the indent handler).

- **File sessions** (`file-session.tsx`, LYD-196/197): when `backend.documents` exists (Electron folder windows), the editor opens a session, sends an update 150 ms after local edits while dirty, saves with `session.save`, and applies `steps` events rebased over local edits since the last update (prosemirror-collab style), off the undo stack. A `conflict` event (or a flag found on open) shows `ConflictBanner`: Keep mine (loads the conflict copy, undoable), Keep theirs, Open both (split); both clear the flag and trash the copy. Updates and saves send block patches (`DocumentPatch`: the top-level blocks that differ from what main last took, compared by node identity), and the whole document when there is no copy to patch or main refuses a patch (answers `stale`); the doc view calls `file.save()` without the document, so nothing is serialised per save. `OpenFile` holds one session: closing waits for the saves on their way (and one started in the same tick, as the flush on unmount is), a save after it is refused, and a save that stays `stale` rejects.
- **Session ordering** (LYD-269, `session-log.ts`): updates and saves carry `seq`/`version` (the
  session tags them); disk steps are mapped through what the editor did since update `basedOn`
  (undoing main's steps received since, redoing local edits and applied steps); after applying, an
  update is sent; a `stale` save waits for the pending steps and saves again; after a save that is
  not stale, `saved(seq)` prunes the log, so it holds no more than the edits since.
- **Plugin hooks**: renders every `editor.register({ overlay })` once per editor (`EditorOverlays`), `![[embeds]]` through the first matching `links.register({ kind: "embed" })` (`EmbedSlot`), `documents` slots "top" (above the title), "header" and "body".
- **Find in page** (`FindBar.tsx`, `find.ts`): command `editor-view.find` (Mod+F, "Find in page";
  enabled while the active tab is a doc with an editor, so elsewhere the browser's find still
  works) opens a bar at the top right of the scroll container (sticky, zero height), prefilled with
  a one-line selection; Mod+F again selects the query. `findMatches(doc, query)` is pure:
  case-insensitive, per textblock (across mark splits, not across blocks or hard breaks), a wiki
  link matches whole by its label. The `FindExtension` plugin (registered with
  `ctx.editor.register({ extensions })`) holds query, matches and current index and paints them as
  decorations (`data-find-match` / `data-find-current`); it changes only through meta transactions
  (`addToHistory: false`, no doc change), so nothing is saved, synced or undoable. After any edit (local, collab,
  disk) it searches again only the textblocks the edit touched and maps the other matches
  (`remapMatches`, checked against a full search by a fuzz test). Enter / Shift+Enter in the bar, `editor-view.find-next`
  (Mod+G) and `find-previous` (Mod+Shift+G, enabled while the bar is open) step with wraparound;
  Escape closes, clears and selects the current match in the editor. Bars register per tab id in
  a module map that the commands read for `app.activeTab()`.
- **Code blocks** get the design system's `CodeBlockToolbar` (`renderCodeBlockToolbar`): the searchable language picker (a label in a read-only editor) and a copy button; e2e "code blocks" in `apps/web/e2e/flows.e2e.ts`.
- **Slash menu**: the editor's blocks plus every plugin's items, ranked by `slash-ranking.ts` (fuzzy title > keyword, recently used first, registry commands (the slash-menu plugin's document commands) only when typing); uses are stored per device (`slash-recents`).
- **Preload**: the view's `preload` is `prefetchDoc`, so the host opens a page once its queries
  have results and, hosted, its collaborative body is loaded (so the live editor is bound in the
  first paint); breadcrumbs prefetch their page on hover (`useDocPrefetch`). While a hosted
  window's first download is on its way (`awaitingFirstSync`), a page that is not here shows as
  loading, not as missing.
- **Hosted body**: a page mounts one editor, over its collaborative document. While that loads
  (`useCollabDocument` is `"loading"`: a read on this device and the collaboration chunk, never
  the network) nothing stands in its place, and the scroll position is restored once it is there.
  `doc.get`'s markdown is not shown meanwhile: a hosted page has a body row only when an operation
  on this device wrote one (an import, a template), and collaborative edits do not update it.
- **Tab title** shows the page icon (`pageIconOf`).
- **Page menu** (`PageMenu.tsx`, LYD-292): a ••• button at the right of the breadcrumbs bar, as in
  Notion, after the `documents` "actions" slots (Share). "Full width" (a checkable item with a
  switch) sets `full-width: true` in the frontmatter or removes the key (`doc.setProperties`,
  undoable; a collection's page is full width by itself, so there off writes `full-width: false`
  and on removes the key, `fullWidthInput`); then every `documentMenu` contribution, the same items as the sidebar's row menu,
  with their icons, one section per `group` (`menuGroups`: groups by their first item's `order`).
  Command `editor-view.toggle-full-width` ("Toggle full width") does the
  same from the palette, where it reads "Turn on full width" or "Turn off full width": its
  `paletteTitle` reads `shownFullWidth` (`PageMenu.tsx`), which each `DocView` fills with the
  width it draws. Full width passes `fullWidth` to the editor and widens the title column
  (`pageColumnClass`); page options stop there on purpose: text size and font are not per page.
  A collection's own page (`useIsDatabase`) gets `data-collection` on the view: `--page-pad:
3rem` for the full-width padding, the title smaller and 12 px under the bar (page-decor puts
  "Add icon" / "Add cover" on the title's line there; how it scrolls: below).
  Toggling glides (300 ms, ease-in-out): `useWidthTransition` sets `data-width-transition` on the
  view while it runs, only for a toggle on the same page, so opening another page snaps.
- **A collection's own page scrolls in both directions** (`useDocumentScroller` in the plugin API):
  its views are in the page's scroll container, which is then a size container
  (`100cqw`/`100cqh`: the room it shows) around one box as wide as the widest part (`w-max`). The
  head (`data-doc-head`: the "top" slot, the title column with the "header" slot) and the banners
  are pinned to the left in it (`DOCUMENT_PINNED_X`); the databases plugin pins its bar of views
  to the top. The wrappers are there on every page (`contents`, no box, elsewhere), so a page
  that becomes a collection keeps its tree and the editor is not remounted. The scroll position is
  not restored there (the views have not loaded yet).
- **Breadcrumbs** (`Breadcrumbs.tsx`, as in v1): a bar above the page, parents › title, at the
  left, in the room the actions at the right leave. Each crumb has the
  ghost `xs` button look (`buttonStyles`), muted, so it hovers like Share and •••.
  The parents are one live `doc.ancestors` (the nearest 9 show); each opens on click
  (`app.modeFor(event)`; middle click too). On a page that opens on a cover (an element with
  `data-page-cover` at the very top of the scroll container, which page-decor draws; not in the
  trash, not under a banner) the bar lies over the cover instead of taking a row (`useCoverBar`).
  Scrolling is followed without a render: geometry is read when the view's DOM changes, then
  each scroll frame reads only `scrollTop`. The bar's surface is a layer under its controls that
  the cover's bottom edge pushes down (a transform), so the bar is transparent where the cover is
  and the page's colour where it has gone; its ink (`INK`, set on the bar so plugins' controls
  follow) turns by `data-over-cover` (the cover's `data-cover-tone`, dark until known) once the
  edge passes the bar's middle. There is no fade over the cover. A colour or gradient cover tints
  the tab (`useSetTabTint`, not in a host's panel) while any of it reaches the card's top, with
  `fill`: its computed `background-image` (a colour, `data-cover-color`, as a one-colour
  gradient) and its box in the view, followed per scroll frame and measured again when the view
  resizes. The shell mirrors it into the tab, so the tab is always what touches it, and the
  cover's end comes down through the tab as it leaves, the ink turning at the label's middle, as
  in the bar (a fade stood pale over the strip of full colour still showing). Over an image the
  tint has no colour (`{ color: null }`): the tab stops at the card's edge instead of putting its
  feet on the cover.
  Pulled past the top (macOS rubber-banding), the gap above a colour
  cover shows its colour: an underlay behind the scroll container (content above the top is not
  drawn, so the cover cannot run on upward), as tall as the cover is on screen less
  `UNDERLAY_SLACK`, so it stays behind the cover when it follows scrolling a frame late. It sets `--page-bar-overlay` (the bar's height) meanwhile, which the
  find bar keeps clear of. A long trail truncates. With `bare: true` in the tab state (a host's
  panel: the collections' page panel, which puts its ×, full page and to the side there) the bar
  stays but shows no breadcrumbs, actions or •••.
- **Sub-pages from the editor**: `createSubPage` (Notion's Mod-Alt-9 "turn into page" and the `+`
  menu) creates a child of the open document with `doc.create`, placed first (`atTop`), and links
  it the way `[[` would (folder link settings apply). The `+` menu reuses the `[[` menu renderer;
  its "new sub-page" item has `create: true`.
- **`[[` links** follow the folder settings in folder windows (`linkStyleOf`, read per link):
  `linkPath` names the target (`linkTargetFor`; the path shows under the title in the menu),
  `linkFormat: "markdown"` writes `[Title](path.md)` (suggestion `href`). Elsewhere: the title, as a
  wiki link. Checked in Electron by `apps/desktop/e2e/ui.e2e.ts`.
- The scroll container carries `data-scroll-root` so overlays find it without a computed-style walk.
  Its right padding is `var(--doc-margin, 0px)`: an overlay that puts something beside the text
  (the threads plugin's comment margin) sets it for room, and the title and body move left
  together.
- Without the links plugin, Mod-click on a wiki link still follows, in a new tab (`app.modeFor(gesture)`).

The tab's title (`DocTabTitle`) draws the page's icon with `TabIcon.tsx`. On the selected tab the icon is a button ("Change icon") that opens page-decor's icon picker under it: that plugin's `documentMenu` item `page-decor.setIcon`, its `submenu`; without the plugin the icon is a picture. On other tabs the button takes no pointer (`in-aria-selected:`), so a press selects the tab. The popover is rendered inside the tab, so its React events are stopped before the tab (`apart`): the tab closes on Backspace and has its own context menu.
