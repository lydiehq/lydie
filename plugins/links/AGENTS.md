# AGENTS.md - @lydie/plugin-links

Built-in plugin: the link popover, link following, unresolved links and embeds.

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

- `LinkInteractions` (editor extension, priority 1000): the link menu follows the selection (clicking a link or selecting text inside one opens it; moving out, typing, Escape or a press outside the editor closes it), Mod-click follows on press, middle click, read-only clicks, Mod+K (a bare caret, even in a link: nothing, so the command palette gets it; a selection inside a link or a selected wiki link: the menu with focus; any other selection: the link editor), Escape, and the `data-unresolved` decoration (an edit redraws only the textblocks it touched, `updateLinkDecorations`; a new set of unresolved targets or icons redraws all, `linkDecorations`; `extension.test.ts` checks the one against the other after random edits). State is a per-editor store (`linkStoreOf(editor)`: closed | hover | menu | edit) that changes only through `transition(state, event)`, which refuses what does not apply (no preview over the menu or the editor); a document change closes the menu and the preview and maps the link editor's range, so applying writes over the link even after a block id or a remote edit landed above it. The extension reads no data.
- `LinkLayer` (editor overlay): renders the store as `FloatingCard`s.
  - Hover (`useLinkHover`, `HoverPreview`, `data-testid="link-preview"`): resting on a link for `PREVIEW_OPEN_DELAY` shows `DocPreview` (plugin-api's `DocCard`, the same card as the tree's hover card; a `#heading` or `#^block` link excerpts that part), the address of a web link with its site icon (no fetch of the page itself) or "does not exist yet". Read only, no actions. It stays while the pointer is on the link or the card, swaps at once to another link, and closes on a press, a key (not a bare modifier) or typing; it never opens over the menu or the editor.
  - Click (`LinkMenu`, `data-testid="link-menu"`, one row): Open (modifiers apply; there are no buttons for a new tab or the side), Edit, Copy (`[[Note#Part]]`), Remove; unresolved: Create note; web: the site's icon and name (`ExternalOpenButton`, "Open <site> in browser"). Buttons without a text label (`IconAction`) have a tooltip.
  - Site icons (`SiteIcon`, in the menu and the web link's hover card): `https://<host>/favicon.ico` from the site itself (`faviconOf`), never an icon service, so no third party learns what is linked; a globe where the site has none (remembered for the session), an envelope for `mailto:`.
- `LinkEditor`: text + target with suggestions for documents, `Note#heading`, `Note#^block` (a block without an id gets one through `app.editor.assignBlockId` and `doc.updateBody`, or directly in the open editor for the same note). Tab completes, Enter applies, a URL target makes a Markdown link.
- Click modes come from `app.modeFor(gesture)`: Mod-click, Mod+Shift-click or middle new tab, Mod+Alt-click split (reusing the pane beside).
- Resolution: the source's saved links (`doc.links`, LYD-268) carry the runtime's resolution, live; `useResolved` and `resolveTarget` read them first. A link typed since the last save falls back to `resolve.ts`'s copy of the runtime's rule (title or path, case-insensitive, source folder first, then shortest path) over `doc.search` + `doc.get`, cached 3 s. Unresolved styling comes from the document's own `doc.links` (target null), so creating or renaming a target updates it.
- Page icons on wiki links (LYD-253): `LinkTargets` reads the resolved targets' icons from the document's `doc.links` (the local backend adds `target.icon`; one query, not one per target), together with the unresolved targets (`store.setTargets`, one redraw for both), and the extension draws them as widgets before the links.
- New notes from unresolved links go beside the linking note (where resolution looks first).
- Folder windows: document suggestions in `LinkEditor` name targets per `linkPath`, and new links
  use `linkFormat` (Markdown: `[text](target.md)`); editing an existing link keeps its syntax.
- Contributions: `links.register({ kind: "embed" })` → `EmbedBlock` (`![[note]]`, `#heading`, `#^block`, images from attachments by file name, other attachments through `FileEmbed`: a PDF in `PdfViewer` (`#page=N` opens at a page, `#height=N` sets the viewer's height), audio and video in the browser's players, anything else a card with name, type, size and Download (`files.ts` decides: a name with an extension is looked up among the files first, a known file extension that no file has shows "File not found" instead of "Create note"); read-only, "Open" button; drawn by `MiniDoc`, which gives column rows the editor's markup and widths), `kind: "preview"` → `ReadPreview` for `useHoverPreview` in lists.
- `attachmentImages` (editor extension, `image-view.ts`): Markdown images whose src names an attachment by id (`![alt](attachment:<id>)` or an API attachment URL, as agents and hosted bodies write them) are shown through the attachment's URL (`backend.attachments.url`); other srcs as they are.
- Image widths (`image-resize.ts`): an image is as wide as its file makes it, up to the width of its column and however tall that is, and centred, as in Notion. In an editor that can be edited it has a grip on each side (`role="separator"`, "Resize image from the left" / "from the right"). Dragging one moves both edges, so the image stays centred, and sets the width in pixels, any value between `MIN_IMAGE_WIDTH` and the room the image has; a double click gives the image its own size back; Escape cancels a drag. The width is stored as Obsidian writes it, so the schema has no attribute for it: `![[pic.png|300]]` (the embed's alias, changed through the embed slot's `onTargetChange`) and `![A cat|300](cat.png)` (the end of the alt text). An image embed draws no box, and its selection ring is the picture's.
- PDF heights (`pdf-resize.ts`): in an editor that can be edited, an embedded PDF has a grip on its bottom edge (`role="separator"`, "Resize PDF") that sets the viewer's height, between `MIN_PDF_HEIGHT` and `MAX_PDF_HEIGHT`; a double click gives the viewer its own height back (fits the pages, up to 640 px); Escape cancels a drag. The height is stored as Obsidian writes it, in the embed's fragment: `![[spec.pdf#height=400]]`, beside a page `![[spec.pdf#page=3&height=400]]` (`withPdfHeight` in `@lydie/ui` writes it; an embed without a height is written as before). Width is not adjustable: a PDF fills its column. Both grips are `resize-grip.ts` (native listeners, Escape, double click, the size shown while dragging).
- Tests: `image-resize.test.ts` (what a drag makes of a width), `pdf-resize.test.ts` (of a height), `image-view.test.ts` (which srcs resolve), `targets.test.ts` (parsing, hrefs, sections); e2e in `apps/web/e2e/links-features.e2e.ts` (including dragging an uploaded image by the picture: it moves, no copy; dragging a PDF's grip, kept after a reload).

Opening whole: the hover preview fetches its target's page ahead (`prefetchDoc`), and an image embed
keeps the height it had last time (in memory) while its attachment URL is made.
