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
  isolated world. `extractPage` runs Defuddle, with `useAsync: false` so nothing is fetched, on a
  prepared copy of the document; the page itself is never changed. It returns plain data
  (`PageData`): metadata, the article's HTML, whether the article looks cut short, the selection's
  HTML, every JSON-LD object and, on a video page, the video (`video`). One file per step in
  `src/page/`:
  - `snapshot.ts`: the copy, with open shadow roots written into it where the browser shows them
    (slots filled). Web components keep content there (MDN's code examples).
  - `code.ts`: each code block's language as `data-lang` (GitHub's `highlight-source-js`,
    `brush: js`, Prism, highlight.js, Shiki, Rouge, Pygments), and CodeMirror editors as code blocks.
  - `images.ts`: one absolute `src` per image, the widest `srcset` / `<picture>` candidate up to
    2000px, a lazy-loading attribute over a placeholder.
  - `urls.ts`: links absolute and without click tracking (`utm_*`, `fbclid`, …). Same-page links
    stay for Defuddle (footnotes); afterwards, those whose target was left out point at the page.
  - `partial.ts`: the article is likely a paywall's teaser (JSON-LD `isAccessibleForFree` with the
    marked part missing, a declared length far above what is there, "to continue reading" at the
    end, a visible sign-in prompt). The popup then says so, and the prompt is left out of the clip.
  - `recipe-card.ts`: a recipe plugin's card (WP Recipe Maker, Tasty, Dotdash, Mediavine,
    Chefkoch, a generic fallback): ingredient groups and notes, which JSON-LD leaves out.
  - `selection.ts`: the selection as blocks: words inside a paragraph become one, inside a code
    block stay code (with its language), list items and table rows keep their list or table.

  Each step can fail on its own without losing the clip; if Defuddle fails, the page's metadata
  makes a bookmark, and if the page can't be read at all, the tab's title and address do (the
  popup says so).

  Pages that require Trusted Types (YouTube) enforce them in the isolated world too, so
  `page/entry.ts` makes a passthrough `default` policy there first; it applies to that world only,
  and the reader never writes into the live page.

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
  Duration ("18:40", "1:02:03") for a video, whose Author is the channel.
- **Recipes** (`clip/recipe.ts`, `clip/recipe-text.ts`). From schema.org/Recipe JSON-LD: the
  page's own recipe on a roundup (by URL, then title), with `@id` references resolved. Properties:
  Servings, Prep time, Cook time, Total time ("12 h 25 min"; prep + cook when missing), Category,
  Cuisine, Calories and Rating (numbers). Not keywords: sites stuff them. The body is the cover
  (the widest image, or the og:image when bigger), the description, a video link, ingredients as a
  checklist, steps as numbered lists under their sections (a step's own name in bold, its photo
  when no other step shares it), the card's notes, and nutrition per serving. Ingredients get the
  card's groups only when the card lists the same items in the same order (most matching by
  words: cards and JSON-LD drift); otherwise the list stays flat. Decimals before cups, spoons and
  counts become fractions ("0.333 cup" → "⅓ cup"); metric stays decimal. The body is built as a
  `@lydie/markdown` document and serialized, so ingredient text is escaped only where needed.
  Fixtures from real sites are in `test/fixtures/recipes/` (JSON-LD and card markup, cut down).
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
- **Folders on this computer** (`src/native/`, LYD-538). With the desktop app installed, its
  folders are places to save too, with no key or pairing: the app registers a native messaging
  host (`co.lydie.clipper`, its relay) with the browsers, and the popup speaks
  `@lydie/contract`'s clipper-native.ts protocol over `chrome.runtime.connectNative`
  (`client.ts`, `NativeClient`: one port per popup, ids, time limits). `nativeMessaging` is an
  optional permission (no warning at install); the popup asks for it from a click, "Folders on
  this computer…" in the "Save to" list or a button when there is no cloud connection.
  `useDestinations` (`destinations.ts`) holds the choice (cloud or a folder, remembered under
  `native.saveTo` in `chrome.storage.local`) and saves; `SaveTo.tsx` is the picker and its notes.
  The app lists the folders it has open or opened recently. When Lydie is not running, the relay
  answers with the folders it listed last, and saving to one asks the relay to start Lydie in the
  background (never just opening the popup). Locked (app lock), too old or too new: the picker
  says so. After saving, "Show in Lydie" brings the folder's window forward. Safari has no native
  messaging: not covered.
- **UI.** React and `@lydie/ui`. It follows the system's light or dark theme (the `.dark` class on
  `<html>`). The popup shows a type picker, an editable title, the properties and a preview of
  the Markdown, with a one-line note when only part of an article is on the page or the page
  couldn't be read. Mod+Enter saves. On YouTube it shows "Reading the transcript…" while the
  transcript is fetched; saving before then waits for it. The shortcut that opens the popup is Alt+Shift+L
  (`_execute_action`).

## Commands

```bash
bun run build      # dist/: load it at chrome://extensions → "Load unpacked"
bun run dev        # the same, rebuilding on change (reload the extension to pick it up)
bun test           # unit tests (happy-dom; test/setup.ts)
bun run test:e2e   # builds, then the e2e suite in Chromium (Playwright, LYDIE_E2E=1 turns happy-dom off)
```

The e2e suite runs the bundled reader on served pages and opens the popup and settings pages as
extension pages. A toolbar click can't be automated, so the full clip → save flow is covered
by the unit tests (`connection.test.ts`), not end to end. `native.e2e.ts` saves to folders
through Chromium's native messaging, against a scripted host (`fake-host.ts`) registered in the
test profile; it loads a copy of `dist/` whose manifest has a `key` and asks for
`nativeMessaging` at install (the optional permission's prompt can't be answered there), and
stubs `chrome.tabs.query`. The relay and the app are tested in `apps/desktop`.

## Not yet

- Folders without the desktop app (the web app writing through the File System Access API), and
  in Safari.
- Images are linked, not copied. Clips should copy them as attachments (link rot), which needs an
  upload a capture-only token is allowed to make.
- Choosing a collection other than the inbox, and "already saved" (both need a narrow read).
- Content a page loads only when you scroll to it is not there to read; the clipper never scrolls
  your page. Defuddle's checks that need layout (tiny images, mobile styles) don't run either,
  because it reads a copy.
- More types: AI chat pages, threads, products. Vimeo transcripts (its text tracks need the
  player's config), other video sites. Per-type views in the app.
  The cards view with covers.
- Highlights, a context menu ("Save link", "Save selection"), Firefox and Safari builds, and a
  store listing (title by function, never a platform's name; see the plan).
