# AGENTS.md - @lydie/web

The web shell: a thin Vite + React 19 app that implements `@lydie/platform` for the browser and
mounts `@lydie/app` with the built-in plugins. Also the renderer of the Electron app. Licence:
AGPL-3.0-only.

## May depend on

Internal packages per `scripts/check-boundaries.ts` (authoritative, runs in CI): it is a
composition root.

## Composition (`src/compose.ts`, the only place that decides)

- Electron injected a platform with `services` (`getInjectedPlatform()`): the backend is
  `createRemoteBackend(platform.services)`; the database lives in the main process
  (`src/compose-desktop.ts`).
- Plain browser ("local browser mode", no login): the workspace is a folder of Markdown in OPFS,
  `workspaces/<id>/` in the standard folder format, kept by the same file bridge as a desktop
  folder (`@lydie/bridge-fs/browser`, `openVaultWith` over `handleVaultFiles`) in the page. Its
  database, SQLite WASM on OPFS through `openWebStore` (PowerSync's worker), is only the index
  (`lydie-folder-<id>.db`); snapshots live beside the folder (`workspaces/<id>.versions/`). The
  backend is `createLocalBackend` over the vault, as the desktop's main process makes it
  (`src/compose-browser.ts`, `src/local-folder.ts`). A folder opened before is indexed in the
  background (`indexInBackground`): the app shows what the index holds at once, and writes wait for
  `vault.indexed` (`src/after-index.ts`). The index starts once the first screen has read its data
  (`firstScreenRead`): it shares the one database connection with the app's queries. The two compositions are separate chunks,
  chosen by a dynamic import, so a desktop window never loads the bridge, database and runtime.
  The workspace id is minted on first run (`localStorage` `lydie:local-workspace`, `folder: true`);
  the empty folder gets the Getting started page (`gettingStarted: "browser"`), which the window
  opens. Its name is the `workspaces` row in the index (`workspace.get`, `workspace.rename`); the
  record keeps a copy (`mirrorWorkspaceName`) only so a window of another workspace can list it,
  and reads it when asked (`browserWorkspace`). An index without the row (new, rebuilt, or from
  before the row) gets one with the record's name (`local-folder.ts`).
- A workspace from before folders (a record without `folder`) lived in the database `db` itself.
  At its first start with this code it moves into its folder (`moveIntoFolder`: bridge-fs's
  `writeFolderFrom`, indexed, `finishFolderFrom`; the loading screen says "Moving your notes into a
  folder"): ids, places, titles, properties, bodies, the trash, attachments (from OPFS
  `attachments/`), snapshots, favorites, threads and the window layout come along; activity and
  undo history do not. Whatever an interrupted attempt left (folder, snapshots, index) is removed
  first, so it can always start again. Only once the vault matches the database is the record
  marked `folder: true` (still naming `db`); the next start lists `db` for deletion. A mismatch is
  `FolderMoveError`: the database stays untouched and `StorageRecovery` offers a copy of it. 500
  notes move in about 2 s, 3,000 in about 12 s (Chromium, M-series Mac).
- First run elsewhere (`src/welcome.ts`, LYD-313): a desktop folder window opens
  `backend.info.welcomeDocId` (the main process wrote the page into a new, empty folder). A new
  hosted workspace (`createWorkspace({ gettingStarted: true })`, from "New cloud workspace…" or the
  desktop start screen) gets the page on the server; `rememberWelcome` marks it in `localStorage`
  (`lydie:welcome:<id>`) and the reopened window takes the mark and opens the page as soon as sync
  brings it (`openWelcome`, up to 60 s, not if a document was opened meanwhile).
- "Move to cloud" forgets the browser's workspace once all of it is in a cloud workspace
  (`discardLocalWorkspace`, the hand-off's `discard`): the record is removed, its index is listed
  in `lydie:local-discarded` and its folder in `lydie:local-discarded-folders`, deleted at a later
  start when nothing has them open (`deleteWebDatabaseFiles`, `deleteFolder`; a hosted window does
  it at once). The next local window mints a new workspace, in a new folder. Attachment bytes of
  hosted workspaces stay in OPFS `attachments/` (content-addressed, shared between them).
- Where PowerSync shares its workers between tabs (Chromium, Firefox), tabs share them only when
  they load the same worker file (`assets/worker-<hash>.js`). A tab on an older build (kept by
  the service worker, or open since before a deploy) keeps its own workers, which hold the
  database's locks and the sync stream: a tab on the new build then never syncs and its sidebar
  can stay empty until the old tab is gone. `src/worker-build.ts` (started by `early.ts`, before
  the database opens) announces each tab's worker on a BroadcastChannel; a tab hearing another
  worker reloads, so the tab that started last wins. A reload that comes back on yet another
  build does not reload again. Tabs from before this existed do not listen: the first deploy
  with it still needs them reloaded by hand.
- A tab that stops answering (stuck in a worker call, frozen, asleep) while it holds one of
  PowerSync's cross-tab locks blocks every other tab: they cannot sync, or not even open the
  database (PowerSync issues #1231, #1130, #785; reproduced in Chromium, LYD-477). Taking the
  lock over is not safe (a frozen tab may be mid-write), so the way out is the one people found
  by hand, every tab reloading: `src/reload-tabs.ts` (`listenForReloadAll`, started by `early.ts`
  before the database opens; `reloadAllTabs`). It is offered as "Reload Lydie tabs" by the
  account plugin when sync is stuck (`SyncDetails.stuck`, `sync.reloadTabs`) and by the loading
  screen when opening takes over 20 s (`LydieWeb.tsx`, not in Electron). A frozen tab gets the
  message when it wakes.
- One tab at a time opens this browser's workspace, in every browser: the folder has one writer,
  since the bridge cannot see another tab's writes to OPFS. Two bridges on one folder would each
  hold a stale index and could undo each other's edits; one writer cannot lose any. Where
  PowerSync cannot share a database between tabs (Safari, iOS, Android) hosted windows take the
  same Web Lock. A second tab shows "Lydie is open in another tab" with "Use Lydie here"
  (`src/single-tab.ts`), which asks the holder over a BroadcastChannel to let go: the holder fires
  `pagehide` (editors and titles save what they hold), waits for the backend's operations and
  layout saves (`LocalBackend.settled`), closes the backend and the vault (a hosted window: its
  synced copy and the sync), then releases the lock and shows "Lydie was opened in another tab".
  A holder still opening waits for the open to finish and then closes it (`openUnderLock`). A
  holder that does not answer within 5 s (frozen, asleep) has the lock taken by force. The lock's
  states and their transitions are `TabLockState` / `transition` in `single-tab.ts`; a tab that
  let go never holds it again without a reload. A page coming back from a provider sign-in (`?login=`)
  takes the lock over the same way: the tab that left may still hold it, and the token it brings
  lasts three minutes.
- When OPFS is missing the folder and its index live in memory (`openMemoryFolder`): the sidebar
  says so, and the Getting started page is created again on every start.
- The local database asks for `navigator.storage.persist()` once open (not in benchmark).
- A database that cannot be opened (`WebStoreOpenError`), or one whose workspace could not move
  into its folder (`FolderMoveError`), shows `src/StorageRecovery.tsx`: notes are still there,
  "Save a copy" downloads the raw database (and its journal, if a write was unfinished) through
  `readWebDatabaseFiles`, then Reload. There is no reset.
- The browser asks before a hosted tab closes only while a page's text is neither stored nor sent
  (`CollabDocState.isUnsafe`, `src/leave-prompt.ts`). Not in Electron, which would keep its window
  open without asking anything.
- `platform.downloads` (`src/downloads.ts`, LYD-376): with the File System Access API (Chromium)
  a hosted export or backup is saved by picking the file (`showSaveFilePicker`) and piping the
  fetched link into it, so the app shows progress and nothing is held in memory; a failed fetch
  aborts the file. Without the API (Firefox, Safari), or when the picker refuses because the click
  that started it has lapsed, it is a plain link and the browser's downloads show the progress:
  fetching it ourselves there would mean holding the whole zip as a Blob first.
- `vite.config.ts` must keep `powersyncOpfsFix()` from `@lydie/store/vite` in `plugins` and
  `worker.plugins` (LYD-279; see `packages/store/AGENTS.md`). Those settings live in
  `vite.shared.ts` (`appVite()`, exported as `@lydie/web/vite`) so that any other bundler of the
  app uses the same ones. `vite.config.ts` adds `startupPreloads()` (`vite-startup.ts`), which only
  this app's own `index.html` needs.

## The try-outs (`src/try.tsx`, exported as `@lydie/web/try`)

The whole app inside a page that is not the app, on a workspace in memory (`startTry`). Three kinds:
`mountTry`, where the app is the page, and `mountTemplateTry` and `mountDemoTry`, where it is a box
on the page with a template or the demo workspace in it.

### The app is the page: `mountTry(element, { appUrl, about, show })`

The page paints a captured copy of the shell first.

- The page's own content (`about`, an element) becomes the first tab, "About Lydie" (path
  `/about`, with a sidebar item above Home). It is moved into the tab, not copied, so its scroll
  position, focus and form input carry over. The app renders hidden in `element`; once it has
  painted its sidebar it takes `about` and calls `show` in the same animation frame, and then
  restores focus (an element in a hidden app cannot take it).
- The workspace is a folder in memory with its index in memory (`openMemoryFolder`: memory files,
  `WASQLiteVFS.InMemoryVfs` with a new file name per page), through the same bridge as the app's
  own workspace; `startApp` gets `createMemoryStorage()`, and the window title is left alone.
  Nothing is written to the page's storage and no Web Lock is taken.
- The workspace id is fixed (`WORKSPACE_ID`), so the shell paints the same every time and the
  page's captured copy matches it.
- No session and no account service: nothing reaches the API. The workspace gets the "try"
  Getting started page, `info.ephemeral` (no sidebar warning) and a banner with "Open Lydie"
  (`appUrl`).
- The page brings the app's stylesheet (`@lydie/web/styles.css`); `try.tsx` imports none.
- Narrow pages (`NARROW`, under 768 px) start with the sidebar collapsed.

### A template in a box: `mountTemplateTry(element, { slug, appUrl, stylesheet, theme? })`

Installs the template (`template.install`, not on the undo stack), opens its top page with the
sidebar closed, and shows a banner whose button goes to `<appUrl>/template/<slug>`, the real
install. Resolves once the page and its collection have painted; until then the page keeps the box
hidden but laid out. Memory only, as above. `tryPlugins` (`src/plugins.ts`) leaves out what needs an
account, talks to us or brings a person's notes in.

### The demo workspace in a box: `mountDemoTry(element, { appUrl, stylesheet, tabs, … })`

The same box with `scripts/seed/demo.ts` in it (a chunk of its own), the sidebar open and the named
pages as tabs (`try-demo.ts`: by title, a collection at a named view), put straight into the
layout, the first in front. No banner and no beta notice: the page around it says what it is.
`macWindow` gives the app the desktop window's title bar on macOS (`MAC_WINDOW`, the numbers of
`apps/desktop/src/main/windows.ts`: keep them in step), so the page can draw the three window
buttons over it; `sidebarWidth` and `workspaceName` let the page match a drawing of the app it
shows first. The marketing site's Home uses it.

The app was written to have the document to itself. What keeps it and the page apart:

- **Styles** (`scope-css.ts`, `scopedAppCss` from `@lydie/web/vite`): the page has a CSS file that
  imports `@lydie/web/styles.css`, and the build rewrites it to apply only in the app's box and to
  what the app adds to the body (menus, dialogs, drag images). It uses a native `@scope`, so every
  selector keeps its specificity. Rules for the document (`:root`, `html`, `body`, `.dark`) go to
  those elements instead. The page passes the file's URL (`?url`) as `stylesheet`; it is loaded
  after `markPage` (`src/embed.ts`) has marked the body's own children, or it would style them.
  Stylesheets that come with lazy chunks (KaTeX's) are not scoped: they must use class names of
  their own. `canEmbed()` is false in browsers without `@scope`.
- **Keys** (`keepKeysInside`): the app's window-wide shortcuts hear keys only while the last press
  or focus was in the app.
- **Places**: `LydieApp`'s `framed` (`packages/app/AGENTS.md`, "Framed").
- It takes over the page's `dark` class on `<html>` (the settings plugin's theme).

Any page that does this needs `'wasm-unsafe-eval'` if it has a `script-src`, and
`worker-src 'self' blob:`. Test: `bun run test:e2e:try` (`e2e/try-page` is a page whose styles clash
with the app's on purpose; also run it with `BROWSER=webkit`) and `scope-css.test.ts`.

## Hosted bodies ahead of time

A hosted page's body is not in the synced metadata: it comes from the collab service the first
time the page is opened on a device and is stored there from then on. `src/warm-bodies.ts`
(`warmBodies(backend, collab)`, started by both hosted compositions) fetches the likely ones in
the background once the window is synced: the workspace's top level, then the 25 most recently
edited pages, 40 at most, one at a time through `collab.warm` (5 s each at most). Opening any of
them then reads this device's copy. Hover and press prefetch (`prefetchDoc`) cover the rest
through `CollabApi.prefetch`. Test: `warm-bodies.test.ts`.

## Bundle splitting

- Hosted-only code (the sync engine, the collab pool, the hand-off, Yjs) is reached only through
  `src/hosted-lazy.ts`, imported dynamically where a window opens a hosted workspace, the desktop
  collab pool starts, or the hand-off runs. `@lydie/sync` is `"sideEffects": false`, so what the
  startup imports from it (session, scope preference) does not pull the rest in. A browser window
  whose URL or preference names a hosted workspace starts that import while it reads the session.
- Client packages are `"sideEffects": false` (`["**/*.css"]` for `ui` and `editor`), so a module
  only one lazy chunk uses stays out of the startup. A module that does something when imported
  (registers a global, starts a fetch) must be listed there instead. `createIcon` (`@lydie/ui`) is
  marked `/* @__NO_SIDE_EFFECTS__ */`, so icons nothing uses are dropped.
- `src/plugins.ts`: `pluginsFor(services)` is the set `boot.ts` starts: plugins that are not out
  yet (`PluginDef.adminOnly`: chats, the web clipper, quick capture, tasks) only for a Lydie admin (`AccountUser.admin`) and in the end-to-end
  builds (`VITE_LYDIE_E2E`). Settings, team, sharing and publishing are `lazyPlugin`s (`src/lazy-plugin.ts`):
  id, name and permissions up front (the entry is what the host sees: the plugin gets the app its
  entry's permissions allow, and a loaded plugin that declares others is warned about), code in
  their own chunks, loaded once the page is idle (or when activated, if that is first), activated
  when in. A chunk that fails to load or an activate that throws is the plugin's failure
  (`ctx.fail`): its registrations are removed and Settings → Plugins shows it.
- Initial JS (entry + modulepreloads, Nov 2026, measured with gzip -9): 2,959 KB / 928 KB gzip in
  11 files before the startup round; after it, 2,457 KB / 791 KB in 28 files for every window, plus
  271 KB / 82 KB of browser-only chunks (the in-page database) in a browser window. The file bridge
  (with `yaml`) made the browser-only chunks 544 KB / 165 KB (Dec 2026).

## Boot

- `src/main.tsx` is the entry and is kept small (~14 KB): it decides from `localStorage` and the
  URL whether the window opens this browser's own workspace (`src/early.ts`, the same rules as
  `compose-browser.ts`: `lydie:local-workspace`, the `lydie:lydie.scope` preference, `w/…` URLs via
  `urlNamesHosted` in `src/routes.ts`, which `scope.test.ts` checks against `linkedScope`) and, if
  so, takes the single-tab lock and starts `openWebStore` (the folder's index, or the database a
  workspace from before folders still lives in) before the app's code is evaluated. A window
  that turns out to open it later takes the lock then (`holdLocalLock`). A window that names a
  hosted workspace starts the synced database of the stored session's user the same way
  (`expectedHostedDatabase`: the user id read from `localStorage`, no session yet);
  `composeHosted` takes it when the session names the same database, and it is closed when the
  window opens something else after all. Then
  it imports `src/mount.tsx` (the app), which starts `bootOnce` (`src/boot.ts`: compose, then
  `startApp`) before React renders: what is shown waits for the boot, the boot does not wait for
  what is shown (the desktop app lock only gates what is shown).
- `vite-startup.ts` (a Vite plugin) adds to `index.html`: modulepreloads for the app's chunks
  (`mount.tsx` and what it imports), a preload of Inter latin, and a data block (`lydie-preloads`)
  listing the browser-only files: the in-page database's chunks, PowerSync's database worker, its
  SQLite build and WASM, the lazy chunks an open page renders at once (`FIRST_SCREEN`: the
  properties panel, a collection's views) and, marked `hosted`, what a hosted window loads on its
  way (`HOSTED`: `hosted-lazy.ts`, the editor's Yjs binding). `early.ts` turns the block into
  `<link rel=preload>`s (low priority for the worker files) only where there is no desktop shell,
  so an Electron window does not fetch them, and the hosted ones only for a hosted window. The
  service worker precaches all of them, so a hosted workspace also opens offline after an update.
- Measures: `lydie:open-index` (the database), `lydie:open-store` (the folder: the database and
  the index of the folder), `lydie:move-into-folder`, `lydie:compose`, `lydie:start-app`, and the
  `lydie:ready` mark. Reopening (Chromium, M-series Mac): 500 notes in about 85 ms of which the
  database 35 ms, 3,000 notes in about 230 ms of which 25 ms: the rest is the folder's scan, about
  65 µs a note (one `getFile()` each). The database alone, which is all the browser opened before
  its workspace was a folder, is the lower bound.
- The app first renders transparent over the boot frame and is shown once its first screen has
  its data (`Host.firstScreen`, 600 ms at most; `Boot`'s `ready.shown` in `src/boot-state.ts`), so
  a reload paints the sidebar, the tabs and the page in one frame. The boot frame goes then.
- `public/theme.js` (head) applies the saved theme before the first paint; light by default. It
  reads the settings plugin's key (`lydie:plugin:settings:appearance.theme`), then its name before
  plugins had storage of their own.
- `public/boot-shell.js` (after `#root`) paints the shell's frame (window background and content
  card, at the saved sidebar width) before any module loads, so a reload never shows a blank page.
  It mirrors `LydieApp`'s geometry: keep them in step. `src/boot-shell.ts` removes it once the app is
  shown, or an error or another page renders; the loading label fades in only after 1.5 s.
- Both are classic same-origin scripts, not inline: the desktop CSP forbids inline scripts.
- Vendor chunks (`vite.config.ts`, LYD-226): `react`, `editor` (ProseMirror/TipTap), `markdown`
  (micromark/mdast) and `powersync` split out of the entry, so a deploy that changes only the app
  leaves them cached. Groups list packages explicitly: a group pulls in modules that only lazy
  chunks use, so a broad pattern turned wa-sqlite, PowerSync's WebSocket transport and every
  highlight.js grammar into startup code. After changing a group, compare what `dist/index.html`
  loads (entry, modulepreloads, and the `lydie-preloads` block) before and after (sizes: "Bundle
  splitting"). Vite's dynamic-import helper has a group of its own (`preload-helper`, priority 1):
  the PowerSync group would take it, and the entry would load PowerSync.

## Service worker (`src/sw.ts`)

- The production web app on https registers `sw.js` (`src/sw-register.ts`, once the page has loaded
  and is idle; not in development, `vite preview` on http, the desktop app or a frame;
  `VITE_LYDIE_SW=1` builds register on http too, for testing). `vite-startup.ts` builds it from
  `src/sw.ts` as a classic script and writes the build's manifest in (`swManifest`: `index.html`,
  `theme.js`, `boot-shell.js`, `favicon.svg`, the startup chunks and stylesheet, the font, the
  database worker and WASM). Its rules are in `src/sw-rules.ts` (unit-tested).
- Every build has its own cache (`lydie-<version>`), filled when its worker installs. The app's pages
  are answered with that build's `index.html` from the cache, and `assets/` from any cache, else the
  network (kept for next time). So a reload does not wait for the network, and this browser's notes
  open offline. A page always runs one build: the new worker takes over once installed, the open
  page keeps its build (its lazy chunks come from the previous cache, kept until the next update,
  or from the network, where old hashed files stay deployed), and the next load is the new build.
- It only handles GETs to its own origin: navigations below the base that are not a file (no `.`
  in the last segment) and not a same-origin API (`VITE_LYDIE_API_URL` starting with `/`), and
  `assets/` plus the precached files. The API on its own origin, OAuth and provider returns (pages
  of the app: `/oauth/consent`, `/reset-password`, `?login=`) and everything else are left alone.
- A database with a newer schema than the page (`StoreVersionError`) means a later build already ran
  here and this page is an older one from the cache: `src/newer-build.ts` updates the worker and
  reloads, once a minute at most, then shows "Lydie has been updated" with Reload. Never "update Lydie":
  a browser cannot.
- `sw.js` must be served with `max-age=0, must-revalidate` (as the deploy does for everything
  outside `assets/`); hashed assets must stay deployed after a release. To withdraw it, ship a
  `sw.ts` that deletes its caches and calls `self.registration.unregister()`.

## Modes and routes

- The address bar follows the focused tab (`syncUrl` from `@lydie/app`, started in `src/boot.ts`
  for browser tabs, not Electron): a tab's path is the URL
  (`/d/<title>-<docId>`, `/trash`, …; `/settings/<page>` for the settings overlay), under
  `/w/<slug>/` in a hosted workspace (its id where this browser has not cached the slug). The server must answer these with `index.html` (no
  segment has a dot). Top-level names taken by pages outside the app: `invite`, `s`, `oauth`,
  `reset-password`, `playground` (also listed in `public/boot-shell.js`, which paints no shell for
  them). Details: `packages/app/AGENTS.md`, "URLs".
- The URL says which workspace a window opens (`src/scope.ts`, used by `compose.ts`):
  `w/<slug or id>/…` is that hosted workspace (resolved from `lydie:hosted-workspace-slugs`, a
  cache of `session.workspaces()` that every `account.workspaces()` call refreshes, which
  `HostedBanner` makes in every hosted window, else by asking), the app's base is the workspace opened last (the
  `lydie.scope` preference), any other URL is this browser's own. A page any workspace shows
  (`opensLastWorkspace` in `src/routes.ts`: `template/<slug>`, a template's "Open in Lydie" link)
  opens the workspace opened last, as the base does; in a hosted window `compose-browser.ts` moves
  the URL under the workspace's prefix before the app reads it. Signed out: the browser's
  workspace opens with the sign-in dialog (`account.wanted`), the URL is left alone, and signing
  in reloads it (a provider sign-in comes back to it through `returnTo` in the sign-in intent).
  A page asked for without a workspace (`/settings/account`) opens in the one the sign-in leads to
  when every workspace has it (`pageAfterSignIn` in `src/routes.ts`; never another site's).
  Signed in, a workspace this browser has not listed before is looked up (`session.workspaces()`);
  one the user cannot open falls back to the last one with a toast (`Composition.notice`).
  Switching workspace goes to the other one's URL (`reopen` in `src/hosted.ts`).
- Links to pages are real links in a browser tab (`syncUrl` attaches them): Cmd/Ctrl- and
  middle-clicks open browser tabs at the page's URL, which open that page (see above). On
  Safari and mobile browsers that tab says "Lydie is open in another tab" (`single-tab.ts`).
- No page may frame the app (`frame-ancestors 'none'`): the marketing site mounts the try-out instead.
- `?seed=large` (dev, and builds with `VITE_LYDIE_SEED=1`): opens the workspace `bench` and, while
  its folder is empty, seeds a database in memory with `scripts/seed` (10k notes, a folder
  with 5k children, a 2k-block document) and writes it into the folder (`writeFolderFrom`) before
  it is indexed.
- `?relay=<ws url>?user=<name>` (dev and `VITE_LYDIE_E2E=1` builds; not in the code of any other,
  see `src/boot.ts`): page bodies are edited over `@lydie/relay` and that relay instead of the collab
  service or the folder (`src/relay.ts`), in any window. URL-encode the value. Titles and the tree stay the
  window's own, so two windows share a page only when it has the same id in both, and what a page
  already held in a folder is not shown. The app's policy names no relay: outside the dev server a
  browser has to bypass it. `&relayToken=<http url>` is asked for a token before every connection (the
  token as text, or 401 for signed out). Test: `e2e/relay.e2e.ts`.
- `/playground` (dev only): the design-system and editor playground.
- In-app "Playground" view (dev only, `src/playground/playground-plugin.tsx`, linked at the bottom
  of the sidebar): design explorations, switched at the top (`src/playground/Explorations.tsx`).
  "Avatars" (`src/playground/avatars/`) compares looks for people, workspaces and robots (MCP
  clients, API keys, automations), all built from `@lydie/ui`'s mark (`MARK_PIECES`, the
  canonical path) and its band, with a star per row and mocks that use the starred ones, plus
  mascot candidates (Lydie itself, a character of its own: bookworm, moth, ink drop, sticky note,
  blob, one shared face, each through idle, thinking, working, happy, oops and asleep;
  `avatars/mascot.tsx`), and scribbles (`@lydie/ui`'s `ScribbleIcon`, what workspace icons
  are). It opens with "Agents" (`avatars/agents.tsx`): scribble avatars for agents (sparkle,
  robot doodle, plotter, stamp, the person tagged, and the dark screen `BotAvatar` had before; the
  sparkle is `BotAvatar` now), each with the person
  it worked for as a badge, and mocks of a page's top-right "who worked on this" button (built in the versions
  plugin) and its popover, its states (an agent writing, an unreviewed draft, a page an automation keeps) and
  per-paragraph authorship in the margin. "Scribbles" (`src/playground/scribbles/`) shows the ten doodles, small, with the
  hand-drawn gestures (`gestures.tsx`) and monograms (`monograms.tsx`) below them; "Draw your
  own" (`scribbles/DrawPlayground.tsx`) is a pointer canvas on the beige squircle with the six
  pens, undo, clear, the ten as starting points, previews at 64 to 16 px and Copy SVG (kept in
  `app.storage`). "Mac
  icon" has the macOS app icon variants and theme colour (its mark is `MARK_PATH`).
  "Empty states" (`src/playground/empty-states/`) shows every empty-state drawing from `@lydie/ui`
  with the text it has in the app, in `EmptyState` or alone, light or dark, at panel and page
  sizes, and the collection view drawings at menu size. "Logo balls" (`src/playground/logo-balls/`)
  drops the mark many times over into a flat box. Each ball is the mark as a solid (`mark-ball.ts`:
  the band cut straight through a ball, exactly the mark from the front) drawn in one colour with
  no light, always facing the viewer. Rapier moves them in the plane and turns them only within
  it; three.js draws them. Both are dev dependencies of this app only.
  "Document icons" (`src/playground/doc-icons/`) compares looks for what a page, a page with
  pages inside and a collection show without an icon of their own: the current ones, the ones before them
  and five others (`icon-sets.tsx`, each drawn on `DocIcon`'s 16 px box), enlarged, in a sidebar in both
  themes and inside a line of text.
  "Workspace avatars" (`src/playground/workspace-avatars/`) tries changes to the notebook a
  workspace without a picture shows (`@lydie/ui`'s `NotebookIcon`): the flat cover as the app
  draws it, and versions with some depth, where the cover takes less of the squircle and the
  pages show under it (`icons.tsx`), each in ten colours, at sidebar sizes and in both themes.
  Above them is `NotebookEditor` itself, saving to this browser, to try without a cloud workspace.
- Pages outside the app, lazy-loaded (`App.tsx`), sharing one session and an inline sign-in form
  (`src/standalone.tsx`): `/invite?token=` (accept an invitation), `/s/<slug>` (a public page: the server's HTML, whose code blocks `ShareCodeBlocks.tsx` frames
  as the editor does, with `@lydie/ui`'s `CodeBlockToolbar` for copying) and
  `/oauth/consent?request=` (an app asks to use the hosted MCP server: client, scopes in plain
  words, workspace picker, Approve / Deny; logic in `src/oauth-consent.ts`, unit-tested). An
  account with no workspace yet (signed up to connect the app) gets "My notes", with the Getting
  started page, by approving. `/reset-password?token=` (`ResetPasswordPage.tsx`, the link of a
  password reset email for every client, the desktop app's too): a new password typed twice (the
  sign-up rule, `src/password.ts`, unit-tested), then the inline sign-in, then "Open Lydie" (the
  cloud workspace used last, or the account's first). A missing, used or expired link says so and
  asks for a new one. The inline sign-in asks for the two-step code where the account has it, and
  has "Forgot password?" (`ForgotPasswordForm`): the same answer whether or not there is an
  account for the address. Its steps (`auth-form.ts`, `SecondFactorForm`, `ForgotPasswordForm`)
  are shared with the desktop start screen.
- Provider sign-ins (`provider-sign-in.ts`, for the app and the pages outside it): what the page
  meant to do next is kept in localStorage under the sign-in's nonce, so a return in another tab
  has it.
- "Sign in" (command palette, Settings → Account) is the account plugin's dialog
  (`plugins/account`, `SignInDialog.tsx`); hosted sync wiring: `packages/sync/INTEGRATION.md`.

## Content-Security-Policy

`csp.ts` builds the policy; the dev and preview servers serve it (`vite.config.ts`), and production
serves the same directives. It mirrors the desktop renderer's (`apps/desktop/src/main/csp.ts`):
no inline or eval'd script (`'wasm-unsafe-eval'` for SQLite), inline styles, images and media from
anywhere on https, no frames, no form posts. `connect-src` lists the core's origins: locally the API
(`VITE_LYDIE_API_URL`, nothing extra when it is relative) and the sync (4180) and collab (4191)
ports, plus the lookup connectors' APIs (`CONNECTOR_ORIGINS`: Open Library, English Wikipedia,
Wikidata; plugins/connectors). The dev server adds `'unsafe-inline'` scripts (React Refresh's preamble) and `ws:` (HMR).
A new third-party origin the app fetches from, or a frame, needs the policy changed in both places.
A cloud workspace (web and desktop) and a share page narrow images further with a policy `<meta>`
(`image-policy.ts`: `img-src` self, `data:`, `blob:` and the API, whose image proxy serves remote
images); folder and browser workspaces keep the header's `https:`, since there is no proxy.

## Tests

- E2E builds set `VITE_LYDIE_E2E=1`, which exposes `window.__lydie` (`{ host, bootMs }`, from
  `src/boot.ts`) for the suites; the dev server has it too, builds for people do not.

- `bun run test:e2e`: builds `.e2e/main` (e2e builds live in gitignored `.e2e/<suite>`, outside
  `dist/`, so a plain `vite build` cannot empty them mid-run), serves it with `vite preview` on a free port and runs
  `e2e/flows.e2e.ts` (documents, undo/redo, tabs and splits, quick switcher, search, wiki links,
  backlinks, trash, palette, sidebar, two pages at once) and `e2e/local-folder.e2e.ts`
  (notes are `.md` files in the OPFS folder and survive a reload; a workspace from before folders
  moves into one and its old database goes at the next start; one tab hands over to the next
  without losing what was just typed) and `e2e/relay.e2e.ts` (two browsers in one page over a relay
  for tests; `e2e/relay-typing.ts`, by hand, measures a key). `?legacy[=<n>]` in E2E builds (`src/e2e-legacy.ts`, loaded
  by `main.tsx` only there) writes a workspace as it was before folders, with `n` more notes, then
  opens the app. `BROWSER=webkit|firefox` runs
  the same suite in another engine (`bunx playwright install webkit firefox` once). Each test uses
  a fresh on-disk profile (WebKit only offers OPFS to persistent profiles).
- `bun run test:e2e:screens`: the recordings of the shared screens (`packages/contract/src/screens`) on the real shell, for each
  screen with a `Reading` in `e2e/screens/` (the trash, search, signing in, deleting the account, comments). The page is a window over a remote backend; the store, its seed and
  what is held or fails are the recording's (`scripts/screens/harness.ts`), in the test.
  Recordings altered in one place are played too, and each has to be caught.
- `bun run test:perf`: `e2e/perf.e2e.ts` against the seeded workspace in a reused profile on a
  fixed port (`LYDIE_PERF_PORT`, default 5197); writes `/tmp/lydie-web-perf.json`. `LYDIE_PERF_ALLOWANCE` multiplies the
  time budgets (nightly.yml: 8).
- `bun e2e/playground.ts [url]`: the old playground smoke check against a running dev server.
- `bun e2e/storage-stress.ts kill|two-pages|low-disk [runs] [outDir]` (by hand, Chromium): repeats
  killing the browser mid-write, two pages writing at once, or a full disk (macOS disk image), and
  counts databases left unopenable (LYD-279: kill went from 4 of 10 to 0 of 10).
- Screenshots go to `/tmp/lydie-web-*.png`.

## Notes

- Dev server: `bun run dev:web` on http://localhost:3000 (`strictPort`).
- `server.fs.allow` includes the install root's `node_modules` (above `client/`); without it the
  self-hosted Inter font returns 403.
- PowerSync's worker and WASM files are excluded from dependency pre-bundling (`optimizeDeps`).
