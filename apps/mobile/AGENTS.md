# AGENTS.md - @lydie/mobile

The phone app: Expo SDK 57, Expo Router, React Native 0.86 with the new architecture, Hermes.
Commands and setup: `README.md`. Licence: AGPL-3.0-only.

## May depend on

`@lydie/contract`, `runtime`, `store`, `markdown`, `sync`, `sdk`, `platform`, `plume`; `@lydie/editor` only from
`editor-web/` (it is DOM code). `client/scripts/check-boundaries.ts` is authoritative and runs in CI, but
does not tell `editor-web/` from the rest: keep the editor out of `src/` yourself.

## Layout

```
index.ts                  entry: polyfills, then the database starts opening, then Expo Router
src/app/                  routes: index (Home: tree and search), d/[id] (a page; the contract's docPath)
src/components/           native views
src/core/polyfills.ts     what Hermes and Expo lack of what the core uses
src/core/core.ts          which workspace is open, and opening another (native stores, account, tree)
src/core/core-host.ts     the open workspace as one state, and the move between two
src/core/session.ts       the account: keychain adapter, requests, Google; session-native.ts binds it
src/core/hosted-workspace.ts  a hosted workspace over its synced database, sync's words, sign-out
src/core/local-workspace.ts  the workspace over an opened store; free of React Native, tested in Bun
src/core/page-tree.ts     the tree as flat rows, one live query per open level
src/core/live-cache.ts    shared live queries that linger; a press starts the page's query
src/core/pages.ts         what the screens do, each one contract operation
src/core/collection*.ts   a collection's views: the open one, its rows by window, new rows, the list's
                          layout; the model is @lydie/contract/collection
src/components/collection/  the collection screen
src/editor/               the editor's native side: WebView, toolbar, protocol
editor-web/               the editor's page (Vite, one HTML file), the only web code
modules/plume/            the native editor as an Expo module (iOS): a thin wrapper around PlumeKit
plugins/                  Expo config plugins
```

## Rules

- Screens are native. The editor's body is the only WebView, and Home never waits for it.
- The UI never writes SQL: it calls contract operations through the runtime and reads with
  `@lydie/store` queries. Nothing from `@lydie/app`, `ui`, `plugin-api` or `plugins/*`: DOM code.
- `src/core/polyfills.ts` is imported first. Add a polyfill there when the core uses something Hermes
  lacks; do not change the core for it.
- Anything that can be free of React Native is, so `bun test` covers it.
- Follow the platform: system navigation bars, search, symbols, colour scheme and text size.
- Two type-check programs: `tsconfig.json` (the app, no DOM) and `tsconfig.test.json` (tests, which use
  the store's Node driver). `editor-web/` has its own.

## Notes

- Workspace: one database, `lydie-local.db`. The workspace id and whether the Getting started page was
  made are in its `meta`, so they can never be apart from the notes.
- Hosted workspaces need `EXPO_PUBLIC_LYDIE_API_URL` in the bundle. There is no default: without it
  `cloud` is null, nothing about accounts shows and the app is its local workspace.
- One workspace is open at a time (`coreHost`), chosen at launch from the last choice. The local one is
  never merged or sent: signing in adds `lydie-hosted-<user>.sqlite` beside it, with every workspace
  of the account, and "Notes on this phone" under Workspaces goes back. A move unmounts the screens,
  closes the one left, then opens the other.
- **Hosted bodies are blocked.** The body is a shared Yjs document the phone does not read, so every
  hosted page looks empty here, and an uploaded Markdown body would replace the real one. The hosted
  runtime's handlers refuse body writes (`withoutBodies`), `saveBody` throws, no collab pool is made,
  and `d/[id]` (the editor) is a guarded route: hosted pages open in `cloud/[id]`. Do not lift one of
  these before the editor works on the page's Yjs document.
- New top-level pages in a hosted workspace are private (`teamspaceId: null`); left out, every member
  would see them.
- Requests go without cookies and with `Origin: lydie://` (`asMobileApp`): the system would keep the
  sign-in's cookie, and a request with a cookie and no Origin is refused.
- SecureStore takes neither the session's key (it has an address) nor, on some systems, more than
  2 KB: `createSecrets` encodes keys and leaves out a drawn profile picture.
- Google signs in through the system's browser session with `lydie://auth/callback`, also in the
  development build: iOS hands that scheme to the session that asked, registered or not. On Android
  the return is an ordinary link, so there only a build with the `lydie` scheme gets it. The nonce
  lives in the one call that waits; a return that arrives as a link is dropped (`+native-intent.ts`).
- Signing out removes the account's database and token. With unsent changes it refuses until the
  person agrees to lose them.
- Probe (dev builds): `EXPO_PUBLIC_CLOUD_PROBE=1` with a local `EXPO_PUBLIC_LYDIE_API_URL` runs
  `src/core/cloud-probe.ts` at Home: signs in as the demo user, syncs, renames both ways, checks that a
  body is refused, signs out, and writes `Documents/cloud-probe.json` after each step. It signs out
  any account on the app first, and refuses an address that is not this computer or a local network.
- FTS5: op-sqlite reads its settings (`"op-sqlite"`) from this package's `package.json` on Android, but on
  iOS from the first `package.json` above `node_modules`. `plugins/with-sqlite-fts5.js` sets it for iOS.
- Metro finds the install's `node_modules` by walking up (it can be above this repository) and watches
  that and `packages/`. `lib0/webcrypto` is mapped to its plain build for Yjs.
- Links and blocks are indexed with the runtime's own extractor, not `@lydie/markdown`'s
  (`markdownExtract` is in `@lydie/app`), which also keeps the Markdown parser out of the start.
- The splash screen stays until Home has its rows.
- Editor: the WebView scrolls itself, so the title lies over it and follows its `onScroll`. Leaving a page
  flushes the editor as the slide starts (`transitionStart`); a change is saved to the document it
  names (`changedId`), which can be the previous one.
- The editor's page is loading or ready (one generation per start: a restarted page is a new one, and
  flushes to a dead page resolve at once). A document the page has not said it rendered is shown
  after 5 s anyway. Edits whose save failed stay in the page (`document-session.ts`) and come back,
  still unsaved, when their document is opened again.

- Native editor (experiment, iOS, off by default): `EXPO_PUBLIC_PLUME=1` opens a page in a
  `UITextView` driven by `@lydie/plume` instead of the WebView, when every node on it is one the view
  draws (`plumeDraws` in `src/editor/plume-session.ts`); any other page stays in the WebView. The
  Swift code that edits is PlumeKit (`packages/plume/native/ios`), with no React Native in it;
  `modules/plume` wraps it and `plugins/with-plume-kit.js` adds its pod. The engine runs in
  JavaScriptCore inside the view from `modules/plume/ios/plume-engine.js`, built by
  `bun run build:plume` (not committed; `install:ios:simulator` and EAS builds build it), with
  tables as grids; `--define PLUME_TABLES='"object"'` builds them as one object edited in a sheet.
  0.4 s after the last edit and on `flush` the view reports what changed: the engine's `changes()`,
  the top-level blocks replaced since the last report. `plume-session.ts` saves those with
  `@lydie/markdown`'s `saveChanges` into the text last written, keeping its parse and the
  engine's document as the next save's baseline. When they do not fit (`saveChanges` throws, or
  the block count differs) it asks the view for its whole document once (`document`) and `save`s
  that. Nothing else may call `changes`: each call moves the baseline. `flush` answers with the
  changes instead of sending `onDocument`: a page flushes as it is removed, and events from a
  native view on its way out never reach JavaScript.
- The native editor does what the WebView editor does, in its own way:
  - A page decides once whether it opens natively (`plumeDraws` parses the whole body; on a long
    page that is hundreds of milliseconds on Hermes).
  - Leaving the text, turning editing off, leaving the screen and the app's going to the background
    report the document.
  - A body from elsewhere is dropped while the view has edits it has not reported; those are
    reported instead and win, as `setContent` in editor-web's document-session.
  - A save that throws keeps the edits in `plume-session.ts` (by document, while the app runs);
    opening the document again shows them, still unsaved, and saves them.
  - The placeholder is the WebView's ("Write something, or type / for blocks").
  - Return in the title puts the caret in the text (`FocusText`, for both editors).
  - Engine errors reach `onError` instead of ending the app.
  - Tables are grids: cells drawn as text, one text view moved to the cell being edited, scrolling
    sideways when wide (PlumeKit's README, "Grids"); Tab, Shift-Tab and the arrows move between
    cells through the engine. A selection from outside a table into it takes the whole table.
  - Copy and cut put plain text and HTML on the pasteboard; paste prefers this view's own copy,
    then HTML, then plain text. Images are not pasted.
  - PlumeKit's own sheet: Mod-k edits a link's address.
  - Typing `[[` or `/` opens `TypeaheadList` above the toolbar: pages from the store's search, each
    with where it lives ("In <parent>" or "At the top"), or the web editor's `/` list as the
    engine commands that do the same (`typeahead.ts`; columns are left out); a pick replaces the
    typed text.
    The WebView editor on the phone has the `/` menu but no `[[` picker (`searchDocuments` is not
    passed to it).
- Probe (dev builds): with `EXPO_PUBLIC_PLUME=1 EXPO_PUBLIC_PLUME_PROBE=1` Home starts
  `src/editor/plume-probe.ts`, which makes a page and edits it through the native view, then checks
  the save (and that saving the changed blocks wrote what saving the whole document would), the
  store, the live query, a change from elsewhere, leaving the screen, the link sheet, a missing
  page, the `[[` and `/` lists, typing in a table's cells, the placeholder and the keyboard. It writes
  `Documents/plume-probe.json` (`xcrun simctl get_app_container <udid> co.lydie.app.dev data`) and,
  at moments worth a screenshot, their names to `Documents/plume-probe-moment.txt`.
  `EXPO_PUBLIC_PLUME_PROBE=long` times a 2,000-block page instead (Hermes parse and save, the JSON
  crossing, the engine's and the view's open, a save). Home loads it behind that check, so other
  bundles leave it out; the views talk to it through `plume-probe-hooks.ts`, which does nothing
  without it. The data container's path changes between installs: look it up after installing.
  Building for a phone: `RELEASE.md`.

## Not done yet

The text of hosted pages (step by step: read it, then edit it live), a hosted tree by section (private
and teamspace pages are one list), creating an account, attachments and images, a collection's board, calendar and chart (each shows as a list), a row's properties on its page, moving
and deleting pages, Lydie's own page icons (`doodle:`).
