# AGENTS.md - @lydie/clipper

The web clipper: a browser extension (Chrome MV3) that saves the page you're reading into a hosted
workspace's inbox. LYD-300; the plan is the "Lydie Clipper" page in the Lydie workspace. This is the
first version (the plan's "Extension MVP"): article, selection, bookmark, recipe and post.

Licence: AGPL-3.0-only.

## May depend on

`@lydie/contract`, `@lydie/markdown`, `@lydie/editor`, `@lydie/ui`. `scripts/check-boundaries.ts`
is authoritative.

## How it works

- **Connection.** A capture-only token (`inbox:write`), the API's address and the workspace id.
  Settings → Agents & API shows a clipper key holding all three (`encodeClipperKey`, in
  `@lydie/contract`) when a token is made with "Add to the inbox only". The options page reads
  it (or takes the three separately). It is stored in `chrome.storage.local`, never synced, and
  saving it asks the browser for permission to reach that API's origin
  (`optional_host_permissions`). The token cannot read anything, so the clipper never does: no
  "already saved" check, no picking a collection (later, see below).
- **Reading the page.** The popup injects `dist/page.js` (`src/page/entry.ts`, a classic IIFE
  script) into the active tab (`activeTab` + `scripting`), then calls `__lydieClip()` in the same
  isolated world. `extractPage` runs Defuddle on a copy of the document (Defuddle strips scripts
  from what it's given), with `useAsync: false` so nothing is fetched. It returns plain data
  (`PageData`): metadata, the article's HTML, the selection's HTML and every JSON-LD object.
  Links and images are made absolute.
- **Posts** (`src/page/post.ts`, Instagram so far; the type and the UI say "Post", never the
  site). Only on a post's address (`/p/`, `/reel/`, `/reels/`, `/tv/`, with or without the handle).
  The markup's class names are generated, so it reads structure, `href` shapes and `datetime`
  only; localised labels are never the only signal. The date is the `<time>` inside the post's
  own permalink; the caption is the block whose `<time>` is not a link (comments' are), its
  handle must be the post's, and `<br>`s become lines. Media are images that are not inside a
  link or `[role=dialog]` (profile pictures, the grid of more posts and the login dialog are):
  a carousel's slides ordered by `translateX` (only the slide on screen and its neighbours are
  loaded; the empty spacer after the last slide says how many there are), a reel's poster frame,
  else the first picture. Each field falls back to the og tags, but only when `og:url` has this
  post's id (after moving between posts in the app they can be an earlier post's), then to
  nothing; with neither a caption nor a picture there is no post and the page clips as before.
- **Building the clip** (`src/clip/`, pure). `typesFor` orders the types the page offers:
  selection, post, recipe (schema.org/Recipe JSON-LD), article (120+ words), bookmark. `buildClip` makes
  the title, Markdown and properties for one type. HTML becomes Lydie Markdown through
  `htmlToMarkdown` from `@lydie/editor/html`, the same converter as the app's
  `editor.fromHtml`. Properties use frontmatter keys: Site, Author and Published (YYYY-MM-DD), plus
  Servings, Total time and Cuisine for a recipe. Recipe ingredients are a checklist, and steps are
  numbered lists under their sections. A post's title is the caption's first line that is not
  only hashtags (80 characters, cut at a word), else "@handle on Instagram"; Author is "@handle",
  Published the day the reader's clock gives it. Its body is the pictures, the caption, a line
  for a video or for slides that were not loaded, and the link. Hashtags stay in the caption: a
  `tags` property would fill the workspace's tags and go out through connectors.
- **Copying images** (`src/images.ts`, pure; `src/ui/image-fetch.ts` does the fetching). On save,
  the remote `![](…)` images in the Markdown (not in code, not a link's text; at most 20, 15 MB
  each) are fetched, four at a time, within 15 s overall and 10 s each. The popup fetches first
  (a CORS request from the extension's origin); a host that refuses is asked from the tab,
  through `executeScript` (activeTab), returning base64. Each is hashed (SHA-256), offered to
  `inbox.prepareUpload` and PUT when `upload` is not null; then the capture carries them as
  `attachments` and the Markdown says `![[<filename>]]` (`<handle>-<id>-1.jpg` for a post, else
  the address's file name; the extension follows the bytes). An image that fails stays linked;
  401/403/404/405 from `prepareUpload` (an older server, a key without the scope) skips copying.
- **Saving.** `POST {api}/v1/workspaces/{id}/inbox` (`inbox.capture`) with a title, `url`, `type`,
  `properties` and `attachments`, sending `Lydie-Version`. The runtime makes the inbox a collection the first
  time (Link, Type, Site, Captured). Its pages are the rows and quick capture's list stays above
  the views.
- **UI.** React and `@lydie/ui`. It follows the system's light or dark theme (the `.dark` class on
  `<html>`). The popup shows a type picker, an editable title, the properties and a preview of
  the Markdown, with a thumbnail of a post's first picture and "Copying images 2 of 5" while it
  saves. Mod+Enter saves. The shortcut that opens the popup is Alt+Shift+L
  (`_execute_action`).

- **Icons.** `public/icons/`, drawn by `scripts/icons.ts` (`bun scripts/icons.ts`, committed). The
  toolbar button is the bare mark, black or white. An extension's icon cannot follow the colour
  scheme by itself, so `src/background.ts` (the service worker) opens `offscreen.html`, which
  watches `prefers-color-scheme` and reports it, and the worker sets the icon (`offscreen`
  permission). The extensions page shows the Lydie icon (`icon-N.png`), which reads on both.

## Commands

```bash
bun run build      # dist/: load it at chrome://extensions → "Load unpacked"
bun run dev        # the same, rebuilding on change (reload the extension to pick it up)
bun test           # unit tests (happy-dom; test/setup.ts)
bun run test:e2e   # builds, then the e2e suite in Chromium (Playwright, LYDIE_E2E=1 turns happy-dom off)
```

The e2e suite runs the bundled reader on served pages and opens the popup and settings pages as
extension pages. A toolbar click can't be automated, so the full clip → save flow is covered
by the unit tests (`connection.test.ts`), not end to end.

## Not yet

- Local folders. The extension can't write to a folder. It needs the desktop app (native
  messaging or a local port with a pairing token), or the web app writing through the File System
  Access API.
- Posts: the video itself (a streamed `blob:`), carousel slides that were not loaded, reel
  transcripts, a save button on the feed, syncing the Saved collection. The logged-in post page
  was never inspected; the reader is built from the logged-out one.
- Choosing a collection other than the inbox, and "already saved" (both need a narrow read).
- More types: AI chat pages, YouTube transcripts, threads and other sites' posts, products. Per-type views in the app.
  The cards view with covers.
- Highlights, a context menu ("Save link", "Save selection"), Firefox and Safari builds, and a
  store listing (title by function, never a platform's name; see the plan).
