# AGENTS.md - @lydie/clipper

The web clipper: a browser extension (Chrome MV3) that saves the page you're reading into a hosted
workspace's inbox. LYD-300; the plan is the "Lydie Clipper" page in the Lydie workspace. This is the
first version (the plan's "Extension MVP"): article, selection, bookmark, recipe and video.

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
  (`PageData`): metadata, the article's HTML, the selection's HTML, every JSON-LD object and, on
  a video page, the video (`video`). Links and images are made absolute. Pages that require
  Trusted Types (YouTube) enforce them in the isolated world too, so `page/entry.ts` makes a
  passthrough `default` policy there first; it applies to that world only, and the reader never
  writes into the live page.
- **Videos** (`page/video.ts`, `page/youtube.ts`). YouTube (watch, Shorts, youtu.be, embed,
  youtube-nocookie, live) and Vimeo links are recognised by `parseVideoUrl`, which also gives the
  saved Link: only the video (`watch?v=ID`, `/shorts/ID`), no playlist, start time or tracking.
  The details come from the page: YouTube's inline player response and initial data (each checked
  against the video id, since YouTube navigates in place and leaves the first page's scripts
  behind; the watch page's own markup then), and the JSON-LD `VideoObject` (Vimeo's only source).
- **The transcript** is the one thing a clip fetches, and only on YouTube: after the page is read,
  the popup calls `__lydieVideoExtras` (`fetchVideoExtras`), which makes two same-origin requests
  from the YouTube tab, without cookies: `POST /youtubei/v1/player` with the iOS client's context
  (Android's if that fails), then `GET` the chosen caption track's `/api/timedtext` URL as json3.
  The page's own inline caption URLs come back empty without YouTube's proof-of-origin token; the
  iOS client's work as they are. It never opens the transcript panel or touches the page.
  `pickCaptionTrack` takes the language the video is spoken in (the original audio track, else the
  single auto-generated track, else YouTube's default), a written track over a generated one, and
  never a machine translation. Six seconds in the tab, eight in the popup; without a transcript the
  clip saves without the section. Live streams and premieres don't ask.
- **Building the clip** (`src/clip/`, pure). `typesFor` orders the types the page offers:
  selection, recipe (schema.org/Recipe JSON-LD), article (120+ words), bookmark; a video page
  offers video, selection, bookmark. `buildClip` makes
  the title, Markdown and properties for one type. HTML becomes Lydie Markdown through
  `htmlToMarkdown` from `@lydie/editor/html`, the same converter as the app's
  `editor.fromHtml`. Properties use frontmatter keys: Site, Author and Published (YYYY-MM-DD), plus
  Servings, Total time and Cuisine for a recipe and Duration ("18:40", "1:02:03") for a video,
  whose Author is the channel. Recipe ingredients are a checklist, and steps are numbered lists
  under their sections.
- **A video's body** (`clip/video.ts`) is built as a document and serialised by `@lydie/markdown`
  (so captions and titles are escaped): the thumbnail linked to the video, the description line
  by line (runs of links and "Label: value" lines become lists, dividers rules, an underlined
  line bold, hashtag-only lines dropped, URLs, timestamps and @handles linked), `## Chapters`
  (the player's, else the description's when it starts at 0:00), then `## Transcript` with a
  `###` per chapter and paragraphs of a few sentences, each starting with a timestamp link
  (`watch?v=ID&t=754s`). Generated captions say so in a line under the heading. A transcript that
  would pass the capture limit (`CAPTURE_MARKDOWN_MAX`) stops with a note saying where.
- **Saving.** `POST {api}/v1/workspaces/{id}/inbox` (`inbox.capture`) with a title, `url`, `type`
  and `properties`, sending `Lydie-Version`. The runtime makes the inbox a collection the first
  time (Link, Type, Site, Captured). Its pages are the rows and quick capture's list stays above
  the views.
- **UI.** React and `@lydie/ui`. It follows the system's light or dark theme (the `.dark` class on
  `<html>`). The popup shows a type picker, an editable title, the properties and a preview of
  the Markdown. Mod+Enter saves. On YouTube it shows "Reading the transcript…" while the
  transcript is fetched; saving before then waits for it. The shortcut that opens the popup is
  Alt+Shift+L (`_execute_action`).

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
- Images are linked, not copied. Clips should copy them as attachments (link rot), which needs an
  upload a capture-only token is allowed to make.
- Choosing a collection other than the inbox, and "already saved" (both need a narrow read).
- More types: AI chat pages, threads, products. Vimeo transcripts (its text tracks need the
  player's config), other video sites. Per-type views in the app.
  The cards view with covers.
- Highlights, a context menu ("Save link", "Save selection"), Firefox and Safari builds, and a
  store listing (title by function, never a platform's name; see the plan).
