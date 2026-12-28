# AGENTS.md - @lydie/mobile

The phone app: Expo SDK 57, Expo Router, React Native 0.86 with the new architecture, Hermes.
Commands and setup: `README.md`. Licence: AGPL-3.0-only.

## May depend on

`@lydie/contract`, `runtime`, `store`, `markdown`, `sync`, `sdk`, `platform`, `plume`, `plume-yjs`; `@lydie/editor`
only from `editor-web/` (it is DOM code) and tests (its schema). `client/scripts/check-boundaries.ts` is authoritative and runs in CI, but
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
src/core/hosted-body.ts   a hosted page's text: status, and the native view attached to it
src/core/hosted-replica.ts  the relay between the page's document and the replica in the native view
src/core/hosted-engine.ts the engine for hosted pages: `@lydie/markdown/hosted-schema` (bundled for the native view)
src/core/hosted-images.ts an image reference in a hosted page → a signed URL
src/core/local-images.ts  the same for the notes on this phone → a file, and adding one
src/core/page-cover.ts    a page's `cover` as a colour, a gradient or an image
src/core/local-workspace.ts  the workspace over an opened store; free of React Native, tested in Bun
src/core/page-tree.ts     the tree of @lydie/contract/screens over the store here
src/core/page-*.ts        the screens over the page tree (Home, a page's menu, head and properties, Move, the
                          trash, search, the inbox, comments):
                          page-hooks.ts opens their drivers, page-ports.ts and page-reads.ts are what
                          those are given; page-actions.ts is the same logic for the other screens
src/core/account-hooks.ts the account's screens and capture's over this phone's session: tokens stay here
src/core/live-cache.ts    shared live queries that linger; a press starts the page's query
src/core/pages.ts         what the screens do, each one contract operation
src/core/collection*.ts   the collection screen's driver over what is open here (collection.ts:
                          `openCollection`), and what only a phone needs: the layout, where a dragged
                          card would land, what a chart's drawing takes. What the screen shows and
                          does is @lydie/contract/screens (its README.md)
src/components/collection/  the collection screen: table, list, board, calendar, chart (plain views, no SVG),
                          the bar of the view (ViewBar) and the sheets behind it (routes collection-views,
                          collection-filter)
src/components/property/  a page's properties: the rows above its text, and the sheets that edit them
                          (routes property, properties, move)
src/editor/               the editor's native side: WebView, toolbar, protocol
editor-web/               the editor's page (Vite, one HTML file), the only web code
modules/plume/            the native editor as an Expo module (iOS): a thin wrapper around PlumeKit
modules/photos/           photos made ready for a page, and the document scanner (iOS)
modules/capture/          quick actions that start the app, and photos as JPEG (iOS)
targets/                  the share extension and the widgets, plain Swift (@bacons/apple-targets)
plugins/                  Expo config plugins
```

What is free of React Native has moved to `@lydie/host`, `@lydie/sync/pages` and `@lydie/store`, with its
tests; the files of those names here re-export it, for this app until it goes. Change it there.

## Rules

- Screens are native. The editor's body is the only WebView, and Home never waits for it.
- The UI never writes SQL: it calls contract operations through the runtime and reads with
  `@lydie/store` queries. Nothing from `@lydie/app`, `ui`, `plugin-api` or `plugins/*`: DOM code.
- `src/core/polyfills.ts` is imported first. Add a polyfill there when the core uses something Hermes
  lacks; do not change the core for it. Bun has more than Hermes (`toSorted`, `toReversed`), so its tests
  pass on what throws in the app: only a probe shows it.
- A screen's list comes before its toolbars: the system collapses the large title, and fades what is
  under the bar, by the screen's first native view. In a sheet too, a list is that view, and a field above
  it goes in its header.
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
- A hosted page's text is its shared Yjs document (`hosted-body.ts`, "The editor of hosted pages"
  below). **No Markdown body is ever written from here**: the database has no hosted bodies, so to the
  runtime every page looks empty, and an uploaded Markdown body would replace the real one. The
  hosted runtime's handlers refuse body writes (`withoutBodies`), `saveBody` throws, and `d/[id]` (the
  Markdown editor) is a guarded route: hosted pages open in `cloud/[id]`.
- Text that never reached the server when its page went (access ended, deleted) stays in the
  database and is offered under Workspaces to copy, share or delete (`keptTexts`). Until then
  signing out counts it as unsent.
- The keychain outlives the app, so a missing `Documents/.installed` means a new installation and
  the account kept there is dropped. A hosted database without anyone signed in came with a
  restored backup and goes, unless it has unsent changes.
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
- A Google sign-in has a PKCE pair: the challenge goes with the start, the verifier with the one-time token.
  The newest attempt is named in the keychain while it lasts; an older one that comes back is dropped.
- Apple gets the SHA-256 of a nonce and the server the nonce itself (`signInWithApple`).
- Deleting the account (`account-data.ts`) confirms with the password, or by signing in again as the same
  account (`sameUserAs`): the server wants a session of the last ten minutes. The wording follows the
  web's `DeleteAccountDialog`. Until the server says yes nothing changes here; then the copy goes, unsent
  changes included.
- A build the server refuses as too old (426) is told so without the network for ten minutes at a time
  (`holdWhileOutdated`): PowerSync would ask every few seconds. `UpdateNeeded` says what to do.
- The account's screens draw `workspaces`, `signIn` and `deleteAccount` of @lydie/contract/screens
  (`account-hooks.ts`). A password or code stays in its field and goes to the core in one Action; no State
  has it, and nothing logs those Actions. Google's and Apple's sign-in, and every token, stay in
  `session-native.ts`.
- Signing out removes the account's database and token. With unsent changes it refuses until the
  person agrees to lose them.
- Probe (dev builds): `EXPO_PUBLIC_CLOUD_PROBE=1` with a local `EXPO_PUBLIC_LYDIE_API_URL` runs
  `src/core/cloud-probe.ts` at Home: signs in as the demo user, syncs, renames both ways, checks that a
  Markdown body is refused, edits a page in the native editor, signs out, and writes `Documents/cloud-probe.json` after each step. It signs out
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

- Native editor (iOS, off by default): `EXPO_PUBLIC_PLUME=1` opens every page in a `UITextView` driven
  by `@lydie/plume`. A page with a block the view cannot draw (`undrawnNode` in
  `src/editor/plume-session.ts`; none in the schema today) is read-only, with a line naming the block.
  The WebView is left for builds without the flag and for Android. The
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
- `components/EditorFrame.tsx` is what every editor stands in, folder pages and hosted ones: the head
  over the top of the text, subpages under its end, the toolbar and the `[[` and `/` lists. A drag on
  the head scrolls the text: the native view finds the frame's head and foot by their `testID`s
  (`beside`).
- The native editor does what the WebView editor does, in its own way:
  - A page decides once whether it can be edited (`undrawnNode` parses the whole body; on a long
    page that is hundreds of milliseconds on Hermes).
  - Leaving the text, turning editing off, leaving the screen and the app's going to the background
    report the document.
  - A body from elsewhere is dropped while the view has edits it has not reported; those are
    reported instead and win, as `setContent` in editor-web's document-session.
  - A save that throws keeps the edits in `plume-session.ts` (by document, while the app runs);
    opening the document again shows them, still unsaved, and saves them.
  - The placeholder is the WebView's ("Write something, or type / for blocks"), on an empty page and on
    the empty line being typed in.
  - Return in the title puts the caret in the text (`FocusText`, for both editors), also when the page
    has not opened yet: PlumeKit keeps the request for five seconds.
  - `onState` is sent only when the state changed.
  - A long page shows its first 60 blocks at once and gets the rest in turns (`opensInSteps`).
  - Engine errors reach `onError` instead of ending the app.
  - Tables are grids: cells drawn as text, one text view moved to the cell being edited, scrolling
    sideways when wide (PlumeKit's README, "Grids"); Tab, Shift-Tab and the arrows move between
    cells through the engine. A selection from outside a table into it takes the whole table.
  - Copy and cut put plain text and HTML on the pasteboard; paste prefers this view's own copy,
    then HTML, then plain text. Images are not pasted.
  - Images: the view asks with `onImage` (`{ src, fresh }`), `answerImage` in
    `src/editor/plume-native.ts` asks the resolver and calls back. An address that does not load is
    asked for once more with `fresh: true`; failures are not remembered, and images are kept by page
    and source, since a bare file name is another file on another page.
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

## Collection views

- `CollectionScreen` draws the State of the shared driver, dispatches Actions and does its Effects
  (`useCollection`, `perform`). Nothing under it asks the store or decides what is shown, except an
  image from a page's text. To change what a view shows or does, change `@lydie/contract/screens` and
  record it again; change here how it looks and feels.
- The sheets behind it are screens of their own (`collectionViews`, `viewOptions`, `moveCard`), over the
  same `viewChoices`. Moving a card, its sheet closes once the move is written.
- Under the title, in every view's head: the open view (a sheet with the others) and "View options":
  filter, sort, the properties shown and their order, and the grouping (table, list, board). Search, "New" and the templates are in the bottom bar, within reach of the thumb.
- What is changed there is the person's own (`viewChoices`, kept by collection in the store's
  layouts) until "Save for everyone". Every component gets the view as it is shown (`shownView`), and
  queries say its filter, sorts and grouping in full, since `viewId` names the saved one. A new page then takes
  what the shown view implies (`createRow` with `edited`).
- "Save for everyone" writes only what was changed. A move (`moveRow`) and a new page follow the
  grouping shown, not the saved one.
- The desktop's personal changes are its own: nothing of them is here, or the other way round.
- Filters are a list of conditions that all hold. Or-groups and expressions from the desktop are one
  entry that can only be removed; another condition goes around them, never into an "or".
- A table is a list inside a view that scrolls sideways. The head, the group lines and the titles are
  moved with it by the native driver (`scrollX`), so they stand still. The system does not inset a list
  in there: it is padded by the header's height. Only the columns near the screen are drawn.
- A tap on a cell edits it (`cellPress`): a checkbox at once, the rest in the sheet `property`; what
  cannot be edited opens the page.
- The pages on screen have their text fetched once the scroll has rested for 250 ms
  (`createRowPrefetch`): a workspace fetches only so many. A sheet's rows have none.
- A view that takes over 150 ms to read shows its own empty rows or cards (`Waiting`), in the sizes
  the real ones will have.
- A list's row has the view's first checkbox at its front. A screen reader has the row as one element,
  so ticking is also an action of the row and in its menu.
- What scrolls sideways has a strip over its left 20 pt (`BackEdge`), so a finger from the edge of the
  screen goes back. A table has it only while scrolled aside: nothing under it scrolls or opens.
- A card is dragged after a hold of 250 ms and a movement; held still, the system opens its menu. The
  view around the board takes the touch (`use-card-drag.ts`, on `use-hold-drag.ts`, which Home's tree
  uses too), which keeps both scroll views in it still. Where it lands is `collection-drag.ts`; what that
  writes is the driver's (`dropCard`): the group, and the place between its neighbours when the view has
  no sorts. A screen reader has "Change <property>…".
- A card's image (`collection-cover.ts`) has its room before it loads. A hosted page's text is not here,
  so a view that takes images from the text has none there.
- A board's page scrolls as one, so its cards are not recycled: 25 a column, then "Show more". A column
  is read when it is reached and stays.

## Calendar and chart

- A calendar reads one month (or week) at a time with the window's `range`, as the web does. The
  pager's scroll decides which: buttons and picked days scroll it, nothing else sets it.
- What a chart asks its view for (`chartQuery`) and whether the summaries answered (`chartSource`)
  are the contract's, shared with the web. `createChartReader` reads every page only when they did
  not (formulas, rollups, relation titles).
- Charts are React Native views: a line is rotated strips, a donut 120 marks round a centre. Marks
  take `marks` from `theme.ts`; `options` are chips, too pale on the page.

## Properties

- A page in a collection has its first six properties above its text (`headProperties`, pinned first by
  the page's layout), the rest in the sheet `properties`. The head lies over the editor and does not
  scroll it, so it must stay short; its height follows from the definition, not from the values.
- The head, the sheet of every property and the editor of one are the screens `pageHead`,
  `pageProperties` and `editProperty` (`useHead`, `page-hooks.ts`). What is typed or picked shows at once
  and goes back when it is refused; the title's draft is the driver's too. A sheet that picks one thing
  closes once that is written.
- Values are written with `database.setValues` only. Its checks and conversions are the contract's: the
  phone reports what they refuse. A new option name adds the option, and the runtime keeps the other
  side of a two-way relation.
- Text, numbers and addresses are edited in place, a checkbox is pressed, the rest opens the sheet
  `property` (from a table's cell, text too). A sheet's row (`isSheet`) has no text and shows its properties alone.
- The phone does not change a property's settings: an end date or a time is offered only when the
  property, or the value, already has one.

## A page's menu

- A long hold on a row that lists a page (the tree, search, a collection's list or board, subpages) opens the system's context menu
  (`PageMenu`: Expo Router's `Link.Menu`, iOS only). What it offers, and what each choice does, is the screen
  `pageMenu` of @lydie/contract/screens, opened for the row as it is pressed (`usePageMenu`); the sheet
  `page-menu` is the same one. Hosted, a person who may only view or comment gets
  what changes nothing, also until their access has been read.
- The row opens its page itself, as before; `Link` is there for the menu alone. It hands the row a
  `style` that would break a pressed style, so its child is a component that ignores it.
- The actions are native views and wait for live queries: a row has only "Open" until it is pressed.
- `Link`'s view has no size and iOS leaves what is in it out of the accessibility tree, so `PageMenu`
  puts a view around it that is the row to VoiceOver: its label, a button, and the menu's actions as
  custom actions (from the start while a screen reader is on, else from the first press). What a row
  has inside, as the arrow, must be an action there: an accessible view hides its children on iOS.
- No preview: it would render the whole page, editor included.
- Duplicate is `database.duplicateRows`, so only for rows, and not for a hosted page: its text is not
  in this database and the copy would lack it. A move checks access here first (`moveRefusal`); that
  a page cannot go into its own subtree is `doc.move`'s rule.
- A list that does not know what a page is leaves `kind` out, and the menu looks it up on the press. A
  board adds its own action ("Change Status…") beside the page's "Move to…".
- A page with text, with pages inside or that is a collection is asked about before it goes to the
  trash (`asksBeforeTrash`), by the rule every Lydie app has (`hasContent` in @lydie/contract).
- "Moved to trash" shows with Undo as a toast.

## Rows and toasts

- A page as a row is `RowSurface`: the desktop sidebar's rounded item at 44 pt. The list pads its content by
  `ROW.inset`; what stands above rows and lines up with them starts at `ROW.inset + ROW.pad`. Its colours
  are opaque, since a held or swiped row leaves the list's ground.
- Symbols are `Icon`, which grows with the text size; `SymbolView` alone does not.
- `toasts.show` (`core/toast.ts`) says what was done or failed; `alertFailure` is one with the error. An
  alert is for a question, or for what must not be missed (text that was not saved). One toast at a time, and
  its action only undoes what is already done: leaving does nothing.
- `Toasts` mounts its window overlay with each toast, which puts it over a sheet that is open. A sheet opened
  afterwards would cover it, so every screen that comes up mounts it again (`toasts.raise`, from the root
  stack's transitions), in place and with the time it had left.

## Home, search and the trash

- Home, the Move sheet, the trash and search draw the State of the drivers in @lydie/contract/screens
  (`page-hooks.ts` opens them) and end their switch over Effects in `unhandled`. What they show or do is
  changed there, with its recording; how it looks and feels, here.
- The tree gives Home its sections: "Jump back in", Favorites, then the pages; hosted, they stand
  in the teamspaces the person is in, Private and "Shared with you", named as on the web
  (`spaceName`). The web shows one list while a workspace has only its default teamspace. The phone
  always shows sections: its new pages are private, and one list would not say so.
- Nothing Home reads grows with the workspace: each open level and section is one query cut off at
  `LEVEL_FIRST` ("Show more" reads on), and favorites and opened pages are one query each. A test
  counts the rows read of 5,000 pages. Do not add a query per row or one without a limit.
- What was opened on this phone is kept per workspace (`mobile-opened` layout), recorded by
  `RecordVisits` from the path, so links count too. The rules are the web's (`jumpList`).
- `find-pages.ts` says where a page is (`queries.paths`) for its bar.
  `PageHeaderTitle` opens
  `page-menu`, the way up and the page's actions.
- Swipes (`SwipeRow`) are on Home's rows only: other screens are left by a swipe from the left. They
  repeat what is in the menu, which is what VoiceOver offers. A row mounts nothing for them until a
  finger moves sideways; keep it so, every row on Home's first paint pays for it.
- `PageBar` is the bar of an open page. The screen's `title` is always set, for the back button's menu;
  what the bar shows is `PageHeaderTitle`. It has no New button on a collection, which has one below.
- Pages likely to be opened next are fetched ahead (`hosted.prefetch`, bounded there): the tree's
  `onLikely`, and the first search results once typing stops.
- Home says something about sync only when it is not well (`homeNotice`).
- A page of the tree is dragged as a card is: held 250 ms, then moved. `homeItems` makes one list of Home's sections, and `tree-drag.ts` says where in it a page lands from
  the finger and the rows' places: before, into or after a row, and after the last of a level as deep as the
  finger is to the side. Not from Favorites or the cards, nor to the top of "Shared with you". A screen
  reader has "Move up", "Move down" and "Move to…".
- `createMover` in the contract is the one way to move a page, for the drag and the Move sheet: it asks first
  when other people would see it (`moveQuestion`). To the top of another section only the server can move it
  (`moveToSection`), so that takes a connection; `tree.send` shows it there until sync brings it.
- `TABS` in `home.ts` puts Home, Search, Inbox and New in the bar at the bottom. Off, the search field is
  there and the Inbox has a button at the top.
- `NEW_PAGES_GO` in the contract's `screens/pages/actions.ts` decides where the New button puts a page.
- A page made here in a teamspace has no space in its row until the server has it. `place` and the
  upload queue (`unsentPlaces`) say where it is until then.
- The trash is not a live query: the screen reads it when it is shown, when the app comes
  back and after each action. Hosted, restoring takes edit access and deleting for good full access.

## The editor of hosted pages

The app's JavaScript (Hermes) holds the page's Y.Doc, its storage and the connection. The native view's
JavaScriptCore holds a replica (`createCollabHost`, `packages/plume-yjs/AGENTS.md`). `hosted-replica.ts`
relays base64 Yjs and awareness updates between them. `components/HostedEditor.tsx` attaches the view
to the page's body; `HostedPageBody.tsx` lays it out and says what state the text is in.

**The script.** Two engines, since folder pages need Markdown's schema and hosted pages the web's:
`modules/plume/engine.ts` sets `globalThis.Plume`, `modules/plume/hosted.ts` sets
`globalThis.PlumeHosted`. `bun run build:plume` builds both, and `pod install` fails when either is
missing. A view evaluates a script when it first needs it, and a hosted view calls `PlumeHosted` for
everything, `dispatch` too. `prepareHosted()` of the module evaluates `PlumeHosted` ahead of the first page, off the main thread, and each
page opened has the next one's made. Before the first `openYjs`, Swift sets `globalThis.crypto = { getRandomValues }`: fill the typed array's bytes in
place from `SecRandomCopyBytes` and return the same array. The engine throws without it.

**Calls** (AsyncFunctions on the main queue, where the text view and the engine are). The relay makes
them one at a time through `replicaOf` (`src/editor/plume-native.ts`), which implements `Replica`.
`yjsStateVector`, `yjsState` and `closeYjs` are functions of the module, by the key `openYjs` was given:
as a screen goes React may have removed the view, and a call of the view then fails with the last key
pressed still in it. The module holds the replica until `closeYjs`.

| Call             | Engine function              | Argument                                                  | Answer      |
| ---------------- | ---------------------------- | --------------------------------------------------------- | ----------- |
| `openYjs`        | `openYjs(json)`              | `{ state` or `updates, user, editable }`, add `mac: true` | `YjsAnswer` |
| `applyYjs`       | `applyUpdates(id, json)`     | `updates: string[]`                                       | `YjsAnswer` |
| `applyAwareness` | `applyAwareness(id, base64)` | `update: string`                                          | `YjsAnswer` |
| `tickYjs`        | `tick(id)`                   | none                                                      | `YjsAnswer` |
| `yjsStateVector` | `stateVector(id)`            | none                                                      | `string`    |
| `yjsState`       | `state(id, vector)`          | `vector: string`                                          | `string`    |
| `closeYjs`       | `close(id)`                  | none                                                      | `YjsAnswer` |

The first `openYjs` of a page passes `updates`, the page's updates as the phone has them stored, which
saves encoding the loaded document; what they lack follows as a difference. A page with no stored copy,
and every opening after the first, passes `state`.

`YjsAnswer` is `{ yjs: string[], awareness: string[], editable: boolean, reason: string | null, gap: boolean }`:
those five fields of the engine's answer. The rest is the view's own update, applied to the text view
before answering. `closeYjs` then `openYjs` on the same view happens when editing is
allowed or withdrawn. Calls with none open reject. `openYjs` checks the page itself: an answer with `editable: false` and a
`reason` is a page that could not be edited without losing some of it, and nothing is taken from it.

**Events.** `onYjs` with a `YjsAnswer`, for every engine call the view makes itself (`dispatch`,
`setFocused`, commands), when `yjs` or `awareness` is not empty or `editable` or `reason` changed; send it
at once, not after 0.4 s, and never for the calls above, which answer it. `onError` with
`{ message }` when the engine cannot go on. A lost event is not lost text: `yjsState` fetches it.

**The view** also calls `setFocused(id, true | false)` when the text (or a grid cell) begins and ends
editing, takes no input while `editable` is false (the prop, or the last answer's), and does not use
`changes`, `document` or `onDocument`. It has no save timer, and no `tick` timer: the relay calls it every
ten seconds.

**In `HostedEditor`:** `body.attach(replica)` once the native view is there, `onYjs` to
`attached.received`, `onError` to `attached.failed`, `attached.detach()` on unmount. `HostedPageBody`
flushes as the slide starts and the core when the app leaves the foreground. The status is an error after `failed` until the person presses "Try again" (`body.retry()`). The native view is
there before the text and is replaced only when a text it showed goes.

**Opening fast.** Sync brings titles and properties, never text: that comes from the collaboration
server the first time a page is opened on a phone. A page with a copy here shows from it and can be
edited before the server answers; one without waits, since an empty document may only mean that
nothing has arrived (`hasBody`). So the text is fetched ahead (`hosted-prefetch.ts`):

- `hosted.prefetch(ids)`: pages that may be opened next. The workspace asks for favorites, the last edited
  and the top level once per time in the foreground, a page for the pages in it. A list that shows other
  pages should call it with the ones on screen. Two at a time, 200 pages or 10 MB while the workspace is open,
  none while an opened page is on its way or the app is in the background.
- `preparePage(core, id)` (`useOpenPage().prepare`, on press-in) reads the copy, or fetches it past those limits,
  and starts every query the page's screen waits for. A query added to that screen belongs there too.
- Neither shows this person on the page to others.
- A wait shows nothing for 150 ms, then `Skeleton`; no spinners.
- `open-marks.ts` names the steps of an opening; the cloud probe reports their times ("a long page opens,
  timed").

**Search.** The screen `search` (`useSearch`) lists titles and the text of pages with a copy
here at once, then adds what the server finds below them; rows that show never move. The words of stored
copies are in tables of their own (`createPageTexts`), written as a copy is stored and removed with it
(`search-hosted-index.ts`): never in `document_bodies`, which the runtime would take for Markdown.

**Comments.** `threads.ts` has the rules, `app/threads.tsx` the sheet (`?page`, `&thread`, `&new=1`), and
`threads-view.ts` what the sheet and the editor tell each other. `HostedPageBody` provides
`EditorComments` (`threads-editor.ts`), which the native editor takes with `useEditorComments()`:

- `decorations` goes to the engine as it is: `decorate(session, "comments", JSON)`, after `openYjs` and
  whenever the array changes. A passage is `{ id: threadId, type: "comment", quote, attrs: { current } }`:
  yellow, stronger when `current`. The answer's `unplaced` goes to `onUnplaced`, also when empty.
- A tap on a decoration of the group calls `onOpen(id)`; it does not place the caret.
- "Comment" in the edit menu, also on a page that is read-only, while `onComment` is not null and the
  selection has text: `onComment(quote(session))`.
- 1.5 s after the person's last edit inside marked passages (not after others' changes):
  `onEdited([{ id, ...quote(session, range) }])`, the range being the decoration's.

**Inbox.** `inbox.ts` makes it from synced rows (`saidTo`, `assignedTo` in `@lydie/store`): replies, comments on
one's pages, and being put on a row. What was read is on this phone only (`layouts`), and what was there
at the first look is not news. `useInboxCount()` for the way in. Notifications (`inbox-push.ts`) are offered in the
inbox, only when the server answers `GET /v1/account/push-devices`; `NotificationTaps` opens a tapped one.

**Images.** `useCore().hosted!.resolveImage({ documentId, src, fresh? })` answers `{ kind: "url", url }`,
`{ kind: "missing" }` or `{ kind: "later" }`. The URL is signed: no
headers, one hour. The view asks as on a folder page.

**Account data.** `core.ts` calls two synchronous functions of the `Plume` module:
`excludeFromBackup(paths)` for the databases (op-sqlite keeps them in `Library/`, which is backed up)
and, at sign-out, `clearNetworkCaches()`, which empties the image cache too. Android needs backup rules
in its manifest.

**Probe.** `EXPO_PUBLIC_CLOUD_PROBE=1` opens a page of its own against a local core. It checks that the
text shows, typing reaches the server, a change through the API appears with the keyboard still up, both sides' changes
arrive after the background, and typing right before leaving is kept. At "background" in
`Documents/cloud-probe-moment.txt` a script may send the app away and bring it back within 20 s; else
the probe only makes the calls, and says `wasAway: false`.

**What a kill loses:** what the view had not sent as `onYjs` yet, and, offline, up to half a second that
was not yet written to the database.

## Tools around the text

- `components/editor-tools/` over the native editor, reached through `EditorTools` (`core/editor-tools.ts`):
  `run` an engine command, `find`. An editor without them (the WebView's) shows none of the tools.
- "+" and "Block actions" open panels where the keyboard is, with the keyboard still up under them
  (`OverKeyboardView`), so the caret stays, also in a table's cell. What they offer is
  `core/insert-menu.ts`: the web's `/` list and its Turn into kinds, held to them by a test.
- Find: `core/page-find.ts` is the bar's state, the engine does the finding. The page's menu reaches the
  open page through `findable`.
- Photos: `core/photos.ts`, off until a phone has run the native parts (`PHOTOS_ON`), and until the engine
  has the command `insertEmbeds`. The system's picker needs no permission. Every image goes through
  `modules/photos` (`LydiePhotos`), which turns it upright, scales it down and leaves its place behind.
  Several go in with one command, and when the page no longer takes them their attachments are removed again.
  Images pasted into the text come as files (`onPasteImages`) and go the same way.
- Hosted photos (`core/hosted-photos.ts`) are kept in a folder of the account, which is also sync's `blob`:
  its upload queue sends them, offline ones later. They show from this phone until sent; the next start
  removes the files that were. One the server refused stays under `refused`, which `UploadLine` shows with
  its reason and "Try again".
- Mod-f without a caret: `modules/plume/ios/FindKey.swift` watches the hardware keyboard itself, since UIKit
  gives keys only to a first responder.
- "Delete" is the native view's own (`PlumeEditor.deleteBlock`): it selects the block, then deletes.

## Covers and local images

- `page-cover-fills.json` is generated from the web's colours and gradients (`bun run design` at the root), as
  the icon font is from its artwork (the same script). Tests fail until they are run again.
- A cover is `COVER_HEIGHT` tall whatever its state, so the head's height never changes under the text.
- `useCore().images` (null when hosted) finds and adds the images of the notes on this phone. The
  runtime has the same files as its `blob`.
- A hosted row made from a template has its properties only (`createRow` says `withoutText`): template
  text is not in this database.

## Quick capture

- The share extension (`targets/share`) has too little memory for the core. It writes each item whole into
  the App Group, `capture/queue/<id>/` (`item.json` and the files), under a dotted name until it is
  complete. `CaptureHost` empties the queue at launch, in the foreground and after a sign-in (`capture-queue.ts`).
- An item leaves the queue only once its page is saved; what is held shows in the route `capture`. The item's
  id is the page's and a file's id the hosted attachment's, so saving again finds what is there.
- For the notes on this phone it goes through the runtime, also while a hosted workspace is open: the
  local database is then opened beside it for the moment. For a hosted workspace it goes through the API
  (`doc.create` with its Markdown), private, since the database here takes no hosted text.
- `item.json`, `destinations.json` and `widget.json` have their other side in Swift: change both.
- The extensions derive the App Group and the scheme from their bundle identifier (`group.` + the app's).
- Widgets know titles and ids, never text, and no titles when the person turned them off.
- Links from outside: `capture-new`, `capture-search`. They take no parameters, since any app can open them.
- `expo-quick-actions` misses an action that starts the app with scenes; `modules/capture` keeps it.

## Not done yet

Creating an account, adding images
and files to a page, image covers in hosted workspaces, choosing a cover or an icon, making views,
changing properties, a board's lanes, moving a page to another section, a page's place among its siblings, menus on
Android.
