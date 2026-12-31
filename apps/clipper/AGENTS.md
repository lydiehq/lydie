# AGENTS.md - @lydie/clipper

The web clipper: a browser extension (Chrome MV3) that saves the page you're reading into the inbox
of a cloud workspace or of a folder on this computer (through the desktop app), or copies it as
Markdown to paste anywhere. LYD-300; the plan is the "Lydie
Clipper" page in the Lydie workspace. This is the first version (the plan's "Extension MVP"):
article, selection, bookmark, recipe, video and post. It is in alpha, for the Lydie team: the
manifest's name says "(alpha)", the popup and the settings page show an Alpha badge
(`ui/AlphaBadge.tsx`).

Licence: AGPL-3.0-only.

## May depend on

`@lydie/contract`, `@lydie/markdown`, `@lydie/editor`, `@lydie/ui`. `scripts/check-boundaries.ts`
is authoritative.

## How it works

- **Where a clip goes** (`destinations.ts`, `save.ts`, `ui/use-destinations.ts`, `ui/SaveTo.tsx`).
  One "Save to" picker lists every connected cloud workspace ("Studio · Lydie Cloud") and then
  every folder the Lydie app offers ("Notes", its shortened path), and remembers the last choice
  (`lastDestination` in `chrome.storage.local`: a connection's id, or `folder:<id>`). At its end,
  what adds more: "Folders on this Mac…" (asks for `nativeMessaging`) while that isn't granted, and
  "Add a workspace…" (connecting another). A cloud workspace always saves through its API, a folder
  through the app. The popup waits for the app's answer only when it decides what to show (no
  cloud workspace, or a folder was the last choice). With nowhere to save, the same preview has
  Copy as Markdown as its action, and "Sign in to Lydie" and "Use with the Lydie app" under it ("Get
  the Lydie app" once the browser says it isn't installed). `folderNote` has a line for each reason
  the folders are missing.
- **Which page takes it** (`takers.ts`, `ui/use-takers.ts`). A collection can take a type of clip
  (set in the app). For a cloud workspace the popup asks `inbox.destinations` through the worker each
  time it opens, and shows the last answer meanwhile (`takers:<connection id>` in
  `chrome.storage.local`, a day at most). When a collection takes the chosen type, a line under
  "Save to" says "Lands in Recipes" with "Use the inbox", for this clip only, and the button follows
  ("Save to Recipes"). Only that choice sends `route: false`; `route` is never sent otherwise,
  because an older server refuses input it doesn't know. Any failure means unknown, and unknown
  shows nothing; 403, 404 and 405 (an older server) also forget the last answer. Reading the page and
  saving never wait for it. A folder gets no line: its protocol has no message for this. After
  saving, both say where it landed (the capture's `destination`; the app's `inbox`).
- **What runs where.** A popup is destroyed when it loses focus, so whatever must finish runs in the
  service worker (`background.ts`): signing in, every token refresh and the whole save. The worker
  is kept alive meanwhile, and only takes messages from the extension's own pages
  (`auth/sender.ts`). `ui/save-job.ts` runs a save and writes how far it is to
  `chrome.storage.session`, one record per tab (`save:<tab id>`, with the address it was for);
  `ui/use-save.ts` starts one and follows it, so a popup opened again on that page shows it saving,
  saved with its link, or what went wrong (once). The page's id is minted with the first save of a
  clip and kept until one arrived (`clip-page:<tab id>`), so saving again after a lost answer makes
  no second page (LYD-709). A save cut off with the worker is reported, never sent again by itself: a
  server from before that id would add the page twice. A save that fails with no popup open puts "!" on
  the toolbar button. A video saved before its transcript arrived is handed over with the page, and
  the worker asks the tab for the transcript itself. The worker has no DOM: HTML is converted in the
  popup, and `@lydie/markdown` has to be bundled with the `worker` export condition.
- **First run.** On install the worker opens the settings page (`options.html?welcome`), whose main
  action is "Connect to Lydie", with a line on pinning the button.
- **Connecting to Lydie Cloud** (LYD-542; plan: "Clipper: connecting to Lydie Cloud, folders and
  the browser" in the Lydie workspace). "Sign in to Lydie" (the settings' "Connect to Lydie") uses
  OAuth 2.1 (PKCE, a public client) against the core's authorization server, the one MCP clients
  use, asking for `inbox:write` only: in one workspace the clipper can add to the inbox
  and to the collections someone set to take clips, and read one thing, those collections' names. It
  never says which collection (no "already saved" check, no picking any
  collection; later, see below).
  `auth/oauth.ts` does discovery, dynamic client registration (once per server and redirect URI,
  remembered), the authorize URL, checking the answer (`state`, `iss`) and the token calls. The
  token response names the workspace (`workspace: { id, name, url }`), which an `inbox:write`
  token couldn't look up. `auth/connect.ts` runs it with the browser's sign-in window
  (`chrome.identity.launchWebAuthFlow`, redirect `https://<extension id>.chromiumapp.org/`), in
  the service worker (`background.ts`, asked by `auth/messages.ts`), because a popup closes when the
  sign-in window takes focus; the worker then reopens the popup, or puts a badge on the button when
  the browser won't (`auth/connect-result.ts`). A failure is kept in session storage until the
  popup, or the settings page if it started there, has shown it, in the server's own words when it
  gave any; closing the window says nothing. A sign-in page that doesn't load may mean the server no
  longer knows our client id, so that is registered again and tried once more. Connecting another
  workspace sends `prompt=consent`, or the server's remembered consent would answer with the first
  one. `connections.ts` keeps the workspaces in `chrome.storage.local` (never synced: tokens).
  Access tokens last an hour; the refresh token rotates on every use and the server ends the whole
  connection when a used one comes back, so `accessToken` (the worker only) refreshes under a Web
  Lock per connection and reads the stored tokens inside it. All connections share one stored array,
  so every change to it goes through `updateConnections`, under a lock of its own. `saveClip`
  refreshes and retries once on a 401, and `refreshingFetch` does so for the image requests; a 5xx
  or 429 is "try again", not a sign-out. Disconnecting revokes the refresh token (ends the grant),
  and so does connecting the same workspace again, for the grant it replaces. Lydie Cloud's API is
  in `host_permissions`, so connecting asks the browser for nothing; another server (the settings'
  "Other ways to connect": development, self-hosting) asks for its origin
  (`optional_host_permissions`) on the click (https, or http on this computer:
  `ui/server-address.ts`). It becomes the server the popup signs in to once connecting worked, until
  its last workspace is disconnected; the settings' main button is always Lydie Cloud. A clipper key
  (Settings → Agents & API, `decodeClipperKey` in `@lydie/contract`) still works there, and the
  first version's stored key becomes a connection ("Cloud workspace": a key doesn't say the
  workspace's name).
- **Folders on this computer** (`src/native/client.ts`, LYD-538). With the desktop app installed,
  its folders are places to save too, with no key or pairing: the app registers a native messaging
  host (`co.lydie.clipper`, its relay) with the browsers, and the popup speaks `@lydie/contract`'s
  clipper-native.ts protocol over `chrome.runtime.connectNative` (`NativeClient`: one port per
  context, ids, time limits; the worker saves, the popup lists). `nativeMessaging` is an optional
  permission (no warning at install), asked for from a click: "Use with the Lydie app", "Folders on
  this Mac…" in the picker, or the settings. The app lists the folders it has open or opened
  recently. When Lydie is not running, the relay answers with the folders it listed last, and saving
  to one asks the relay to start Lydie in the background (never just opening the popup). Locked (app
  lock), too old or too new: a line under the picker says so. After saving, "Open in Lydie" brings
  the folder's window forward. The settings page shows the same status (the folders, not installed,
  locked, the permission's button) and "Stop using the Lydie app" gives the permission back. Safari
  has no native messaging: not covered.
- **Reading the page.** The popup injects `dist/page.js` (`src/page/entry.ts`, a classic IIFE
  script) into the active tab (`activeTab` + `scripting`), then calls `__lydieClip()` in the same
  isolated world. `extractPage` runs Defuddle, with `useAsync: false` so nothing is fetched, on a
  prepared copy of the document; the page itself is never changed. It returns plain data
  (`PageData`): metadata, the article's HTML, whether the article looks cut short, the selection's
  HTML, every JSON-LD object and, on a video page, the video (`video`). One file per step in
  `src/page/`: - `snapshot.ts`: the copy, with open shadow roots written into it where the browser
  shows them (slots filled). Web components keep content there (MDN's code examples). - `code.ts`:
  each code block's language as `data-lang` (GitHub's `highlight-source-js`, `brush: js`, Prism,
  highlight.js, Shiki, Rouge, Pygments), and CodeMirror editors as code blocks. - `images.ts`: one
  absolute `src` per image, the widest `srcset` / `<picture>` candidate up to 2000px, a lazy-loading
  attribute over a placeholder. - `urls.ts`: links absolute and without click tracking (`utm_*`,
  `fbclid`, …). Same-page links stay for Defuddle (footnotes); afterwards, those whose target was
  left out point at the page. - `partial.ts`: the article is likely a paywall's teaser (JSON-LD
  `isAccessibleForFree` with the marked part missing, a declared length far above what is there, "to
  continue reading" at the end, a visible sign-in prompt). The popup then says so. The prompt is
  left out of the clip only when something besides its own words says the page is cut. - `recipe-card.ts`: a recipe plugin's card (WP Recipe Maker, Tasty, Dotdash,
  Mediavine, Chefkoch, a generic fallback): ingredient groups and notes, which JSON-LD leaves out. -
  `selection.ts`: the selection as blocks: words inside a paragraph become one, inside a code block
  stay code (with its language), list items and table rows keep their list or table.

  Each step can fail on its own without losing the clip; if Defuddle fails, the page's metadata
  makes a bookmark, and if the page can't be read at all, or not within five seconds, the tab's
  title and address do (the popup says so). If building the clip throws, `ui/ClipBoundary.tsx`
  offers the link or a bookmark instead.

  Pages that require Trusted Types (YouTube) enforce them in the isolated world too, so
  `page/entry.ts` makes a passthrough `default` policy there first; it applies to that world only,
  and the reader never writes into the live page.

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
- **Building the clip** (`src/clip/`, pure). `typesFor` orders the types the page offers: selection,
  post, recipe (schema.org/Recipe JSON-LD), article (120+ words), bookmark; a video page offers
  video, selection, bookmark. `buildClip` makes the title, Markdown and properties for one type.
  HTML becomes Lydie Markdown through `htmlToMarkdown` from `@lydie/editor/html`, the same converter
  as the app's `editor.fromHtml`. Properties use frontmatter keys: Site, Author and Published
  (YYYY-MM-DD), plus Duration ("18:40", "1:02:03") for a video, whose Author is the channel. A
  post's title is the caption's first line that is not only hashtags (80 characters, cut at a word),
  else "@handle on Instagram"; Author is "@handle", Published the day the reader's clock gives it.
  Its body is the pictures, the caption, a line for a video or for slides that were not loaded, and
  the link. Hashtags stay in the caption as text: `buildClip` escapes every `#word` of a page (LYD-713).
- **Every clip's text** (`clip/text.ts`). Markdown over the capture limit
  (`CAPTURE_MARKDOWN_MAX`) is cut between blocks and ends with a link to the page.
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
  would pass the capture limit stops with a note saying where.
- **Copying images** (`src/images.ts`, pure; `src/ui/image-fetch.ts` does the fetching). On save,
  the remote `![](…)` images in the Markdown (not in code, not a link's text; at most 20, 15 MB
  each) are fetched, four at a time, within 15 s overall and 10 s each. The worker fetches first (a
  CORS request from the extension's origin); a host that refuses is asked from the tab, through
  `executeScript` (activeTab), returning base64. Each is hashed (SHA-256) and handed to the
  destination's store (`copyImagesTo`): a cloud workspace's offers it to `inbox.prepareUpload` and
  PUTs it when `upload` is not null; a folder's sends it to the app as one `upload` message (base64,
  up to 15 MB, after Lydie is started), which stores it in the folder's vault. Then the capture
  carries them as `attachments` and the Markdown says `![[<filename>]]` (`<handle>-<id>-1.jpg` for a
  post, else the address's file name; the extension follows the bytes). An image that fails stays
  linked; a destination that takes no files (401/403/404/405 from `prepareUpload`: an older server,
  a key without the scope; an app that answers "unsupported") skips copying.
- **Saving.** To a cloud workspace, `POST {api}/v1/workspaces/{id}/inbox` (`inbox.capture`) with a
  title, `url`, `type`, `properties` and `attachments`, sending `Lydie-Version`; to a folder, the
  same input without the workspace in a `capture` message. The runtime makes the inbox a
  collection the first time (Link, Type, Site, Captured). Its pages are the rows and quick
  capture's list stays above the views.
- **Copy as Markdown** (`clip/copy.ts`, `ui/copy-action.ts`, `ui/CopyButton.tsx`). The clip as
  the file it would be in Lydie, for pasting anywhere: frontmatter (`serialize` from
  `@lydie/markdown`) with Link, Type, the clip's properties and Captured (the local day), then the
  title as a `# heading` (in Lydie a title is the file name, which pasted text lacks; a body that
  already opens with that heading keeps its own) and the body. Written as `text/plain` with
  `navigator.clipboard.writeText` (no `clipboardWrite` permission: the popup is focused). Like
  saving, it waits for a video's transcript. Mod+Shift+C copies (Mod+C stays the title field's).
  Images stay links: nothing is copied anywhere. With somewhere to save it is the quiet button
  beside Save; with nowhere, the popup's main action (and Mod+Enter's), so the clipper works
  with no account and no app.
- **UI.** React and `@lydie/ui`. It follows the system's light or dark theme (the `.dark` class on
  `<html>`). The popup is one form (`ClipForm` in `Popup.tsx`) whether it saves or only copies: a
  type picker, "Save to", an editable title, the properties and a preview of the Markdown, with a
  one-line note when only part of an article is on the page or the page couldn't be read, a
  thumbnail of a post's first picture, and "Copying images 2 of 5" while it saves. Mod+Enter saves
  (copies, with nowhere to save). On YouTube it shows "Reading the transcript…" while the
  transcript is fetched; saving before then waits for it. Once saved it says where, alike for
  both kinds ("Saved to Recipes in Studio", "Saved to Inbox in Notes"), with "Open in Lydie": the
  page in the web app when the workspace's address is known, the folder's window for a folder. "Clip
  again" there goes back to the form. A refused connection names the workspace and offers "Connect
  again". The shortcut that opens the popup is Alt+Shift+L (`_execute_action`).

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
  bun run test:e2e   # builds, then the e2e suite in Chromium (Playwright, LYDIE_E2E=1 turns
  happy-dom off)
```

The e2e suite runs the bundled reader on served pages and opens the popup and settings pages as
extension pages. A toolbar click can't be automated, so the full clip → save flow is covered
by the unit tests (`connection.test.ts`), not end to end. `copy.e2e.ts` copies a read page with no
destination. `native.e2e.ts` saves to folders (and a clip's image) through Chromium's native
messaging, against a scripted host (`fake-host.ts`) registered in the test profile; it loads a
copy of `dist/` whose manifest has a `key` and asks for `nativeMessaging` at install (the optional
permission's prompt can't be answered there), and stubs `chrome.tabs.query`. The relay and the
app are tested in `apps/desktop`.

## Not yet

- Folders without the desktop app (the web app writing through the File System Access API), and
  in Safari. Browser workspaces are not offered: they're a sandbox (plan).
- Cloud workspaces through the desktop app: the protocol's `destinations` carries folders only,
  so a cloud workspace the app is signed in to is not offered until the clipper connects to it
  itself. When it carries them (id and name), match by workspace id, show each once and keep
  saving through the API.
- A client-ID metadata document for the store build, so the consent page can trust the name
  "Lydie Clipper" (dynamic registration lets anyone use it); a manifest `key` to fix the
  development id.
- Posts: the video itself (a streamed `blob:`), carousel slides that were not loaded, reel
  transcripts, a save button on the feed, syncing the Saved collection. The logged-in post page
  was never inspected; the reader is built from the logged-out one.
- Choosing a collection that doesn't take the clip's type, the line before saving for folders, and
  "already saved" (each needs a narrow read).
- Content a page loads only when you scroll to it is not there to read; the clipper never scrolls
  your page. Defuddle's checks that need layout (tiny images, mobile styles) don't run either,
  because it reads a copy.
- More types: AI chat pages, threads and other sites' posts, products. Vimeo transcripts (its
  text tracks need the player's config), other video sites. Per-type views in the app.
- Highlights, a context menu ("Save link", "Save selection"), Firefox and Safari builds, and a
  store listing (title by function, never a platform's name; see the plan).
