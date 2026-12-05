# AGENTS.md - @lydie/plugin-links

Built-in plugin: the link popover, link following, unresolved links, embeds and synced blocks.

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

- `LinkInteractions` (editor extension, priority 1000): the link menu follows the selection (clicking a link or selecting text inside one opens it; moving out, typing, Escape or a press outside the editor closes it), Mod-click follows on press, middle click, read-only clicks, Mod+K (a bare caret, even in a link: nothing, so the command palette gets it; a selection inside a link or a selected wiki link: the menu with focus; any other selection: the link editor), Escape, and the `data-unresolved` decoration (an edit redraws only the textblocks it touched, `updateLinkDecorations`; a new set of unresolved targets or icons redraws all, `linkDecorations`; `extension.test.ts` checks the one against the other after random edits). State is a per-editor store (`linkStoreOf(editor)`: closed | hover | menu | edit); the extension reads no data.
- `LinkLayer` (editor overlay): renders the store as `FloatingCard`s.
  - Hover (`useLinkHover`, `HoverPreview`, `data-testid="link-preview"`): resting on a link for `PREVIEW_OPEN_DELAY` shows `DocPreview` (plugin-api's `DocCard`, the same card as the tree's hover card; a `#heading` or `#^block` link excerpts that part), the address of a web link (no fetch from the client) or "does not exist yet". Read only, no actions. It stays while the pointer is on the link or the card, swaps at once to another link, and closes on a press, a key (not a bare modifier) or typing; it never opens over the menu or the editor.
  - Click (`LinkMenu`, `data-testid="link-menu"`, one row): Open (modifiers apply; there are no buttons for a new tab or the side), Edit, Copy (`[[Note#Part]]`), Remove; unresolved: Create note; web: Open in browser. Buttons without a text label (`IconAction`) have a tooltip.
- `LinkEditor`: text + target with suggestions for documents, `Note#heading`, `Note#^block` (a block without an id gets one through `app.editor.assignBlockId` and `doc.updateBody`, or directly in the open editor for the same note). Tab completes, Enter applies, a URL target makes a Markdown link.
- Click modes come from `app.modeFor(gesture, "edit" | "read")`: editor Mod-click same tab, Mod+Shift-click or middle new tab, Mod+Alt-click split (reusing the pane beside).
- Resolution: the source's saved links (`doc.links`, LYD-268) carry the runtime's resolution, live; `useResolved` and `resolveTarget` read them first. A link typed since the last save falls back to `resolve.ts`'s copy of the runtime's rule (title or path, case-insensitive, source folder first, then shortest path) over `doc.search` + `doc.get`, cached 3 s. Unresolved styling comes from the document's own `doc.links` (target null), so creating or renaming a target updates it.
- Page icons on wiki links (LYD-253): `LinkIcons` reads the resolved targets' icons from the document's `doc.links` (the local backend adds `target.icon`; one query, not one per target) and the extension draws them as widgets before the links.
- New notes from unresolved links go beside the linking note (where resolution looks first).
- Folder windows: document suggestions in `LinkEditor` name targets per `linkPath`, and new links
  use `linkFormat` (Markdown: `[text](target.md)`); editing an existing link keeps its syntax.
- **Synced blocks** (LYD-546, `SyncedBlock.tsx`, `embed-view.ts`, `synced-actions.tsx`): in an editor
  (`EmbedHost` given), `![[note]]` of a whole page is a synced block: the page's body edited in place
  (`host.Body`), read-only where the page around it may not be changed, the stored body as a preview
  while it loads. Hovered or holding the caret it shows an outline and a bar: "Synced block" or
  "Editing in N other pages" (a menu: the original page, then every page that embeds it, from
  `doc.backlinks`), "Copy and sync" (puts the embed on the clipboard as HTML and `![[target]]`; pasted,
  it is the same synced block) and a menu with "Open original" and "Unsync" (the content as ordinary
  blocks in place of the embed, `host.replaceWith`). `embedView` decides how an embed is drawn: a
  section (`#heading`, `#^block`) and anything without an editor around it read-only; a page it is
  drawn inside (A in B in A) never again (`SelfEmbed`); past `MAX_EMBED_DEPTH` (4) read-only; a
  saved link whose page is in the trash ("Restore") or not readable here ("You do not have access
  to this content.", nothing about the page) as `Unavailable`. The `/` menu's "Synced block" makes an
  empty one, the selection toolbar's "Turn into synced block" one from the selected blocks
  (`@lydie/plugin-api`'s `insertSyncedBlock`, `turnIntoSyncedBlock`, through `doc.createSyncedBlock`).
  A hosted page whose body is not on this device yet is fetched (`collab.prefetch`) before a
  read-only embed shows it, instead of "Empty note".
- Contributions: `links.register({ kind: "embed" })` → `EmbedBlock` (`![[note]]`, `#heading`, `#^block`, images from attachments by file name, other attachments through `FileEmbed`: a PDF in `PdfViewer` (`#page=N` opens at a page), audio and video in the browser's players, anything else a card with name, type, size and Download (`files.ts` decides: a name with an extension is looked up among the files first, a known file extension that no file has shows "File not found" instead of "Create note"); read-only, "Open" button; drawn by `MiniDoc`, which gives column rows the editor's markup and widths), `kind: "preview"` → `ReadPreview` for `useHoverPreview` in lists.
- `attachmentImages` (editor extension, `image-view.ts`): Markdown images whose src names an attachment by id (`![alt](attachment:<id>)` or an API attachment URL, as agents and hosted bodies write them) are shown through the attachment's URL (`backend.attachments.url`); other srcs as they are.
- Tests: `image-view.test.ts` (which srcs resolve), `targets.test.ts` (parsing, hrefs, sections), `embed-view.test.ts` (how an embed is drawn, `savedResolution`); e2e in `apps/web/e2e/links-features.e2e.ts` (including dragging an uploaded image by the picture: it moves, no copy) and `synced-blocks.e2e.ts`.

Opening whole: the hover preview fetches its target's page ahead (`prefetchDoc`), and an image embed
keeps the height it had last time (in memory) while its attachment URL is made.
