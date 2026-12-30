# AGENTS.md - @lydie/app

The plugin host: shell layout, tabs on the layout tree, command registry and keymap, command
palette, global undo/redo, error boundaries and UI states; plus the `Backend` implementations and
their transport. No features of its own: those are plugins.

Licence: AGPL-3.0-only.

## May depend on

contract, runtime, store, markdown, editor, ui, platform, plugin-api. `scripts/check-boundaries.ts`
is authoritative and runs in CI.

## Rules

- UI package: never writes SQL, never touches the filesystem, never imports `node:*`, `fs`, SQLite
  drivers or `@powersync/*`. Data goes through a `Backend`.
- `src/backend/**` (`@lydie/app/backend`) has no React, DOM or Node imports: the Electron main
  process imports it to serve the renderer. `page.ts` alone is for a page: it makes object URLs.
  `tsconfig.portable.json` holds the rest to it.
- Shell components never test for a platform: title-bar metrics come from `@lydie/platform`
  (`useTitleBarInset`), behaviour from `capabilities`.
- Features live in `plugins/*`. The host's own contributions (`src/shell/core-plugin.tsx`: the
  "new tab" page and "New document") use the public plugin API.

## Public API

```ts
// "@lydie/app/backend"
createLocalBackend({ store, runtime, info, blob?, events?, status?, resolveRemoteUrl?, remoteSearch?,
  lingerMs? }): LocalBackend
// remoteSearch (hosted): doc.search shows this device's hits at once, then adds the server's for
// pages it did not find (bodies never fetched here, or edited elsewhere), asked 200 ms after the
// query settles; pages trashed here or not synced down are left out, and offline keeps the
// device's hits
// LocalBackend: Backend + readAttachment, remoteAttachmentUrl, runtime, settled() (every operation
// and layout save started so far has finished)
createEventHub(next?) → { port /* runtime events port */, subscribe }
backendService                       // defineService("lydie-backend")
serveBackend(localBackend) → ServiceHandlers   // channel.register(backendService, serveBackend(b))
createRemoteBackend(channel, { documents? }): Promise<Backend> // renderer side
                                     // `onProgress` crosses as a token: execute's `options.progress`
                                     // names the `progress` stream the renderer subscribed to
createVaultDocuments(channel): BackendDocuments // `Backend.documents` over the vault service
handledOperations()                  // contract ops that have runtime handlers (registry for createRuntime)
markdownExtract                      // @lydie/markdown's extractor for createRuntime({ extract })
// Transport internals, not exported (backend/live-registry.ts, local.ts):
// registry.get(key, source, { lingerMs? }): per-query linger (database.view windows: 1 s, VIEW_LINGER_MS;
// doc.search: 0, every settled query text is a query of its own)
// throttleFor(name): doc.search, doc.unlinkedMentions, doc.unresolvedLinks and doc.recent re-run
// at most every HEAVY_THROTTLE_MS (1.5 s) while saves keep coming (the first change still at once)
// touchesTrash(event, workspaceId, items): the live trash list re-runs only for events that put
// something in or take it out, or change an item in it

// "@lydie/app"
startApp({ backend, platform, plugins, storage?, poolSize?, holdMs?, layoutDebounceMs?, services? }): Promise<Host>
  // services → app.services; plugins turned off in Settings → Plugins (DISABLED_PLUGINS_KEY) are
  // not activated unless `essential`; `optIn` ones only when turned on (ENABLED_PLUGINS_KEY), and
  // while off only their `whenOff` runs. The sidebar's notices (`ctx.notices`, the beta notice
  // among them) are one stack: the lowest order in front, the rest behind it
<LydieApp host banner? framed? />
syncUrl(host, { base, workspaceId?, slug?, titles?, history? }): () => void   // see "URLs"
syncBrowserTab(host): () => void     // see "Browser tab"
createMemoryStorage()                // DeviceStorage in memory (the try-outs); startApp's default is
  // localStorage under "lydie:". A plugin's app.storage keeps its keys under "plugin:<plugin id>:",
  // the shared area under "plugin:shared:" (see "Plugin scope")
Host  // Host.app: the shell's own app (plugin "core"); Host.bridge.appFor(pluginId): a plugin's;
  // Host.pluginErrors: { pluginId, error }[] (also PluginInfo.error in app.plugins.list())

// "@lydie/app/url": without the shell
appUrl(base, path, workspace?, search?, title?) → string, parseAppUrl(below, hash?) → { workspace, path },
belowBase(base, pathname)
// The error boundary around contributions is @lydie/plugin-api's ContributionBoundary.
```

## Design notes

- **Layers** (`shell/Layers.tsx`): `layer` contributions, each in its own boundary, rendered over
  the panes and under the overlays, dialogs and toasts (the chats plugin's docked chats).
- **Plugin scope** (`host/scope.ts`, `host/plugin-storage.ts`, the plugins loop in `host/host.ts`):
  every plugin gets an app of its own (`appFor`, one object per plugin, made once; "core", the
  shell's, is `host.app`). It shares the host's members and has its own `storage` (keys under
  `plugin:<id>:`; `storage.shared` under `plugin:shared:`; listeners keyed by the stored key), and
  only what its `permissions` reach: `SERVICE_PERMISSIONS` maps every `HostServices` member
  (account: "account"; vault: "vault"; agents: "agents"; collab and about:
  everyone), "device"
  adds appLock, screenCapture, keepRunning, shortcuts and updater (when `capabilities.updater`), and
  `plugins.setEnabled` throws without "plugins".
  The shell has everything. Contributions are stored scoped (`scopeContribution`): every callback
  that takes the app gets its plugin's, whoever calls it, and document menu items, sidebar actions
  and selection actions that throw become an error toast (commands already did, in `runCommand`).
  `<ContributionBoundary>` (plugin-api) gives components their plugin's app through `useApp()`
  and contains a crash; it reads the bridge from context and adds no state, so pooled views and
  render isolation are as before. This is least privilege among built-ins in one JavaScript realm,
  not a security boundary.
- **Plugin lifecycle**: plugins activate in order, each with its own list of disposers. A second
  plugin with an id already started (or the reserved "shared") is not started. A registration
  whose id is already taken in its kind (the first stays), or a command not named
  `<plugin id>.…`, is refused with a no-op disposer. `activate` throwing, or `ctx.fail(error)`
  later (`lazyPlugin` in the web app, when its chunk or its activate fails), disposes everything
  the plugin registered. All of these land in `host.pluginErrors` and in Settings → Plugins
  (`PluginInfo.error`, live through `plugins.subscribe`); an essential plugin that fails also
  shows an error toast. `core.openSettings` works before the settings plugin's code is in: the
  overlay shows when it arrives. Test: `shell/plugin-scope.test.tsx`.
- **Other windows**: `DeviceStorage.subscribe` (localStorage's `storage` event, which every
  other tab or desktop window of the origin gets) hands a key another window changed to this
  window's `app.storage` listeners and the keymap, so a theme, a shortcut or a plugin's setting
  follows at once. Test: "what another window changes…" in `shell/plugin-scope.test.tsx`.
- **Plugin storage keys**: before areas, plugins' keys sat directly under `plugin:` by convention.
  `migratePluginStorage` runs at every start and moves the ones that changed name
  (`LEGACY_STORAGE_PREFIXES`: `plugin:editor.*` and `plugin:appearance.*` to settings',
  `plugin:shell.*` to core's, `plugin:team.spaces.expanded:*` to the document tree's, and
  `plugin:<id>.*` to `plugin:<id>:*` for account, changelog, databases, threads, team and the
  playground), keeping a value already at the new name. Keys that were `plugin:<id>:…` already did
  not move. `apps/web/public/theme.js` reads the theme at its new name, then its old one. Test:
  `host/plugin-storage.test.ts`.
- **Live queries** are deduped by key and keep running 10 s after the last subscriber leaves, so a
  tab that comes back paints at once. The remote backend streams row diffs (`[start, count]` runs of
  previous rows or new rows), so unchanged rows keep identity in the renderer, and delivers once per
  animation frame; a query's first result and an optimistic patch are delivered at once (`emit(state, { now: true })`), so it
  paints in the task of the input that made it (LYD-319).
- **Databases** (`src/backend/databases.ts`): `database.get` is the store's
  `liveDefinition`; `database.view` wraps `store.liveView` and patches `database.setValues`
  (and row renames) into the window before the write commits; one-shot `query` runs `queryView`.
  View windows linger 1 s: every live window re-runs on each change, and a scrolled table leaves many.
- **Optimistic paint**: `doc.rename` and `doc.move` patch the cached results of the live queries
  that show them before the write commits (`patchers` in `local.ts`); the store's emission replaces
  the patch, a failure restores the real rows. Undo/redo wait for in-flight operations, so Cmd+Z
  right after an action undoes that action.
- **First screen** (`Host.firstScreen(limitMs = 600)`): resolves once the window as it starts has
  what it reads: a navigation still held has landed, the focused page's `ViewDef.preload` has
  resolved, and no running live query is without its first result (`Backend.pendingReads`) for two
  frames in a row, since a result paints a frame after it arrives and what it paints reads more.
  What a mounted component loads besides queries counts when it says so (`AppApi.loading`, which
  `lazyComponent` calls: the properties panel, a collection's views).
  Whoever mounts `LydieApp` keeps it transparent until then (the web shell, over its boot frame),
  so a reload shows the sidebar, the tabs and the page at once instead of part by part. The
  network is not waited for. Test: "the first screen waits…" in `shell.test.tsx`.
- **Held navigation** (`whenReady` in `host/host.ts`, after TanStack Router's loaders and pending
  threshold): `open` (replace, tab) calls the target view's `ViewDef.preload`. When it
  returns a promise, the layout changes once it resolves or after `holdMs` (150), so the page on
  screen stays instead of an empty or half-filled one; when it returns nothing (the data is here:
  prefetched on hover, or still lingering), `open` is synchronous as before. Any other layout
  action drops a waiting page. Back and forward are not held. A background tab only starts its
  preload: it opens at once and leaves a waiting page waiting. `host.open(path, options, settled)`
  says whether the page landed or was dropped, before the action that dropped it applies
  (`syncUrl` keeps the address bar out of the way until then). Test: "a page with a preload…" in
  `shell.test.tsx`. While a page waits, `activeTab().opening` names it (not for background tabs),
  so the sidebar marks it at once; on landing the new path and the cleared `opening` are one
  notification. `OpenOptions.after` (a page being created, `createAndOpen`) is waited for first,
  without the 150 ms limit, and a failure drops the open (a split too, which the next layout
  action also drops). Tests: "while a page is held…", "a new page is where the tab goes…".
- **Tabs**: the layout tree comes from `@lydie/runtime/layout`, saved per workspace and window
  (`window:<workspaceId>:<windowId>`) through `backend.layouts`. Views subscribe per tab
  (`subscribeTab`/`subscribeGroup` with selectors), so a change in one tab re-renders nothing else.
  A window always has a tab: closing the last one leaves Home (the reducer's rule), so there is
  no empty pane.
  A pool (`host/tab-pool.ts`, default 8) keeps recently used tab views mounted but hidden
  (`visibility: hidden; content-visibility: hidden; inert`), so switching mounts nothing; evicted
  views remount and restore from the tab state bag (scroll, selection).
  The visible tab also keeps the pages one step back and one step forward in its history mounted,
  hidden the same way (`TabSlot`, `TabPage` in `LayoutView.tsx`): going there shows a page that
  is already here, with its scroll and state, and a swipe slides the real page. One that is not
  mounted yet is mounted 400 ms after the tab rests on a page; a tab that is not visible keeps
  only its own page. A kept page is its view in a tab of its own outside the layout
  (`<tab id>:kept:<page>`, `TabProvider`'s `state` from its history entry), so what a view
  registers or writes by tab id (outline, comments, find, tint, scroll) stays apart from the page
  shown. Pages are in the DOM in the order they were mounted and never move in it, which would
  lose their scroll.
- **Per-workspace device settings follow a hand-off** (`host/workspace-storage.ts`): plugins key
  some settings by workspace id (Home's recent pages, expanded folders; favorites are data and
  move with the hand-off itself). The host wraps `services.account.handoff`: once a run succeeds, every `app.storage`
  key with this workspace's id as a `:` segment is copied under the hosted workspace's id, with the
  ids the hand-off changed (`outcome.renamed`, the Getting started page) changed in the values.
  Keys the target already has on this device are kept. Test: `workspace-storage.test.ts`.
- **Trashed documents**: the host watches each document its window's tabs show (`doc.get`, no
  body). When one that was live goes to the trash (here, by undo or from elsewhere), its tabs go
  back, else to its parent, else to a new tab page (`leaveDocs`), and it leaves their history. A
  page landed on that was trashed with it (a deleted folder) is left too. A document opened from
  the trash stays, with its banner. Test: "tabs leave a document…" in `shell.test.tsx`.
- **Undo**: Cmd+Z outside a text field runs `backend.history.undo(activeTabId)`; in the editor,
  ProseMirror's history handles it. `useOps()` records on the tab's scope. A step that no longer
  applies shows "Could not undo" with the runtime's cause (`details.cause`) after its message.
- **Command palette** (Mod+K, `shell/Overlays.tsx`): every
  command with an icon (`CommandDef.icon`; the host's own and the operations' in
  `host/command-icons.tsx`). Every mutation with `ui.commandPalette` is a command; the host does
  not import the runtime's handlers to check (a desktop window never runs them), so
  `host/palette-operations.test.ts` checks that each has one. Empty: grouped (`GROUP_ORDER`), registration order within a group.
  Its context is a pill whose actions lead the list (`usePaletteContext`): the documents selected
  in a list (`app.documentSelection`, "N documents"; `selectionActions`: open them, `documentMenu`
  items with `many`, delete), else the open document (its document-scoped commands and
  `documentMenu` items; Delete or Restore). While a selection is the context the open document's
  actions are left out. Removing the pill (its button, or Backspace in the empty search) moves to
  the next context, the open document, then to none. `app.documentSelection` is one store for the
  window (`selections` in `host.ts`), shared by every plugin's app; the latest published is current.
  Typing: up to 4 commands whose title contains the query lead without a heading (group as a
  breadcrumb), then full-text document hits (`doc.search`, 8), then the other matches by group. A
  document opens like the quick switcher (Mod+Enter: new tab). A command with `choices` ("Set
  page icon", "Set page cover") opens a page of them in the same dialog, the command as its pill
  in place of the document's; Escape, Backspace in the empty search or the pill's button go back,
  and the chosen id runs the command as `args` (`useChoices`, `nestedId` in `CommandPalette`).
  A command's `keywords` find it as its title does, ranked a little lower (`keywordScore`).
  A switch shows its `paletteTitle` (what it will do now: "Add to favorites" or "Remove from
  favorites") in place of its `title`; a query matches either (`titleScore`). The host reads it
  in `commandInfo`, only while the command is enabled.
- **Toasts** (`shell/Toasts.tsx`, after Sonner): `app.notify` only appends to `host.toasts` (at
  most 10); the toaster times them out, so hovering, keyboard focus, a swipe or a hidden page
  pauses every timer. The newest three stack at the bottom right, older ones peeking 14 px above
  and scaled down; hovering fans them out. Swipe right or down (45 px or a flick) or the hover
  close button dismisses. CSS transitions only, positions from measured heights.
- **Panel** (`PanelApp`, `shell/PanelApp.tsx`): the app in a window that is one overlay
  (`platform.panel`, the desktop's quick-capture panel). It renders the open overlay with
  `standalone` and nothing else, reports its height (`panel.setHeight`, with room for a menu under the caret while one is open), runs the commands the
  shell sends as menu actions, and closes the window when the overlay closes (Escape too). In
  such a window `app.open` goes to the app window (`panel.openInApp`), which reads the menu
  action back in `LydieApp` (`pathOfOpenAction`).
- **Confirm** (`Confirms` in `shell/Overlays.tsx`): `app.confirm` appends to `host.confirms` and
  returns a promise; the shell shows the first request in `@lydie/ui`'s ConfirmDialog, above any
  overlay, and answering it removes it. Keybindings are off while one is open (like
  `window.confirm`); `dispose()` resolves pending ones false. Destructive operations from the
  palette ask first (`confirmOperation` in `host.ts`), except `doc.delete` on a document without
  content (`confirmMoveToTrash`). `platform.dialogs.confirm` is no
  longer used by the app.
- **Keymap**: commands carry default keybindings; overrides are stored per device
  (`DeviceStorage`, key `keymap`). Mod+key combinations fire in text fields; bare keys do not.
  Defaults follow Notion where it has one: New document Mod+N (and Mod+Alt+N), Go to parent
  page Mod+Shift+U (`core.goToParent`), Copy link to page Mod+L (`core.copyLink`: `[[Title]]`, or
  the folder's link format), back/forward Mod+[ / Mod+], new tab Mod+T. In a browser tab
  (`capabilities.browserTab`) the browser's own shortcuts (`isBrowserShortcut`: windows and tabs,
  history, address bar, reload, developer tools, bookmarks, settings) are never taken: a
  capture-phase listener in `LydieApp` stops them before anything in the page (editor, tables,
  plugins) sees them, `handleKey` skips them, and commands do not list them. The desktop app
  uses them freely.
- **Linear's keys**: a binding can be a sequence ("G H": G, then H within 1.5 s) or a bare
  character ("C", "/", "?"). Bare keys (`isBareKey`) fire only outside text fields, open overlays
  and widgets that use letters themselves (dialogs, menus, listboxes, grids, comboboxes; a list
  that types to select prevents the key first), and never on key repeat. A key that does not
  continue a pending sequence is read on its own. Defaults: C new document, / search, ? keyboard
  shortcuts (also Mod+/), G then H home, G then T trash, G then S settings.
  Settings records only chords with a modifier, so sequences and bare keys are defaults only.
- **Shortcuts in tooltips**: a button that does what a command does shows the command's first
  binding as key caps in its tooltip (`useShortcut(commandId)` → `tooltipOptions={{ hotkeys }}`),
  as in Linear: the sidebar toggle, back/forward, new tab, right panel, close tab, and the
  sidebar's Home and Trash rows. Labels stay plain. The sidebar's Search (the palette, Mod+K) and
  New document rows show theirs at the row's end instead (`ActionRow`).
- **Swipe navigation** (`shell/swipe.ts`, `shell/SwipeNavigation.tsx`): with `platform.trackpad`
  (scroll events with their finger phases; wheel events have none), a two-finger horizontal swipe
  runs `core.back` / `core.forward`, as in Linear's desktop app and Chrome. Its direction follows
  the content, as in Chrome: scrolling left past the start goes back (fingers moving right with
  natural scrolling, left without; the deltas already follow the setting). A swipe is one touch:
  it needs nothing under the pointer that scrolls that way
  (wide tables, code blocks, text fields) and no overlay or confirm open. Its first 14 px must be
  twice as horizontal as vertical. The pages slide in the tab's card as Safari's do
  (`shell/swipe-cards.ts`, one loop that writes to the DOM once per frame): going back, the page
  follows the fingers to the right one to one, with the page before it lying still underneath;
  going forward, the next page comes in from the right over this one. The moving page has
  rounded corners on its bare edge and casts a wide, faint shadow from it (a gradient strip of
  its own: a box-shadow that soft stops short of the page's top and bottom). Pages are flat and
  the page underneath is not dimmed: the active tab is cut from its card and runs on into
  whichever page is under it, so a tray, lifted cards or a darker page there leave the tab
  standing apart. Lifting navigates once the page is 40% of the card's width across (420 px at
  most), or after a flick (100 px at 1.4 px/ms); otherwise the page goes back, also when the
  fingers pull back. At that point the tab's label rolls over to the page it would go to (a
  clone of what the tab said for it, `shell/tab-labels.ts`) and the trackpad ticks
  (`platform.trackpad.tick`). The other page is the one the tab keeps mounted (Tabs, above), so
  the tab navigates as the page lands and nothing is swapped; one that is not mounted yet is a
  blank page that fades out over the real one. With no history that way the page gives up to
  90 px and springs back. With reduced motion, an arrow follows the fingers in from the window
  edge instead and turns solid at 240 px, as in Chrome, and the end of the history shows nothing.
  Momentum after the lift is ignored. Mouse back/forward buttons are handled in `LayoutView`.
- **Back/forward buttons** (`shell/NavigationButtons.tsx`): arrows at the start of the top-left tab
  row (after the sidebar toggle when the sidebar is collapsed), disabled when the focused tab has
  no history that way. Not in a browser tab (`capabilities.browserTab`), which has its own.
- **URLs** (`host/url.ts`, `host/url-sync.ts`; the web shell starts `syncUrl`): the address bar
  follows the focused tab. A tab's path (`Tab.path`: `/`, `/d/<docId>#heading`, `/trash`,
  whatever a view registers) is its URL below the base, with a `w/<slug>/` prefix when
  `workspaceId` is passed (hosted; the slug of the live `workspace.get` row, else `slug`, the
  one this device saw before, else the id; the id and every slug seen while the page is open are
  read, and a new slug rewrites the current entry). A document's URL carries its title, `d/<title>-<id as 32 hex>`: the title is read
  live for the focused tab and rewrites the entry when it arrives or changes; only the id counts
  when a URL is read, so stale titles and bare ids open the same page. The window's query
  string is kept. The focused tab navigating adds a history entry; a focus change, a closed tab or a
  trashed document rewrites the current one, so splits and other tabs stay out of the history.
  Each entry carries its tab id (`history.state.lydie`): Back and Forward focus that tab and move
  it with its own back/forward (state restored); a closed tab's page opens in the focused tab.
  The app's own Back and Forward (`core.back`, `core.forward`) are the window's there
  (`host.attachWindowHistory`, set by `syncUrl`), so there is one history, not two.
  `syncUrl` also gives links to pages their URLs (`host.attachLinks`: `AppApi.href`, the same
  `appUrl` with the workspace and title) and the browser their modified clicks
  (`AppApi.linkClicks` "browser"); without it (desktop, try-out, embed) hrefs are paths and every
  click is the app's.
  An overlay with `OverlayDef.url` is an entry over the page, under the same workspace prefix:
  Back closes it, closing it goes back. On load a URL wins over the saved layout: the entry's tab after a reload, else a tab
  that shows it, else a new tab; a path no view shows stays until a later plugin's overlay
  claims it; another workspace's URL is left to whoever chose the window's workspace (the web
  app's `compose.ts`). `UrlHistory` is the seam for
  tests (`url-sync.test.ts` runs against a history in memory).
- **Browser tab** (`host/browser-tab.ts`, `host/favicon.ts`; the web shell starts `syncBrowserTab`,
  not in the embed): the window's title is the focused page's, and its favicon is the Lydie icon
  with the page's own icon in a cut-out at the bottom right (an emoji, a doodle, else a small page
  or table), both live. A view that is no document has its `title` and the plain icon. The favicon
  is an SVG data: URL in literal colours, since it sees neither the stylesheet nor the theme; it is
  seen at 16 px, so look at it there when changing it. Its Lydie icon repeats
  `apps/web/public/favicon.svg`: change both.

- **Shell layout** (as in v1): the sidebar flush on the window background; per tab group a row of
  tabs on the background over a card (`tab-group-card`); the right panel as a card of its own
  with its panel tabs in the same row. As in Dia, the active tab is cut from its card
  (`ActiveTabShape`: the card's colour and hairline run up around it, and its feet curve out into
  the card's top edge; the tab list runs 2px into the card to cover its hairline and, in dark
  mode, the inset highlight under it; its top edge catches the light, `--depth-shine`, fading
  into the hairline down its sides, in dark mode only); a view can tint it (`useSetTabTint`, kept in
  `host.tabTints`, not saved): the shape takes the colour in place of the card's and the tab's ink
  turns white or black by the tint's tone (`TINT_INK`); a gradient (`fill`) covers the whole
  shape, feet included (`TabGradient`: one element masked to the tab's outline), as the view's
  top mirrored in the tab's bottom edge, so the two meet on the same row, laid out against the
  card (measured again when the card resizes or the row moves); as it leaves the view's top its
  end comes down through the tab, and the tint's ink goes once that passes the label's middle
  (`TAB_LABEL_RISE`); a tint without either (an image
  cover, which its feet would lie over) has it stop on the card's edge, without feet; a first tab on
  the card's left edge (a group other than the top-left one) has no left foot and squares the
  card's corner instead. Split gutters are `ResizeHandle`s between cards. Cards (and
  the status banner under them) are `surface-depth` from `@lydie/ui`. The sidebar's toggle
  starts the top-left tab row, open or collapsed (as in Dia), with a divider after the row's
  buttons while its first tab is not the active one (drawn in the gap, taking no room, so the
  tabs stay put). The right panel's toggle (`PanelToggle`) stays at the window's top right while
  the panel opens and closes: it sits over the end of the top-right tab row, or of the open
  panel's own row, and both leave it room (`panelToggleRoom`). As in Linear, the sidebar's
  top differs by frame: with a drawn title bar (`inset.custom`, macOS desktop) a row of its own
  holds the window buttons above the workspace row; otherwise (web, native frame, full screen) the workspace
  row is level with the tab row. Search (the command palette) and New document are rows in the
  sidebar (`ActionRow` in `Sidebar.tsx`) with their shortcuts at the end, grouped under a leading
  section that is itself a row (Home). While any command has `newMenu`, hovering "New document"
  shows a menu button in the shortcut's place (`NewRow`; always there on touch): Document, then
  those commands by their `newMenu` name (Collection).
  With the sidebar
  collapsed, being offline shows at the right of the top-right tab row (`OfflineStatus` in
  `LayoutView.tsx`: the status item with `replacesSyncIndicator`, else `SyncIndicator`), since the
  sidebar footer that says it is out of view; there is no offline banner.
- **Top row height** (`TOP_ROW_HEIGHT`, `topRowPad` in `shell/title-bar.ts`): the rows along the
  window's top are 40 px. A drawn title bar that is taller (`inset.height`, 44 on macOS) puts the
  difference above them as padding, so the tabs keep clear of the window's edge: the tab rows of
  the groups along the top (`corners().top`, not a group under a split), the right panel's row,
  `PanelToggle`, the sidebar's window-button row, the peek and its ledge.
  `apps/web/public/boot-shell.js` reads the same height.
  With 44 the active tab's top is 6 px from the window's edge, the gap the cards keep to the
  other edges.
- **Window buttons and dialogs**: where the system draws its window buttons over the page,
  `LydieApp` sets `--window-buttons-height` on `<html>`, for dialogs that reach the window's top
  (`Modal`'s `size="screen"`, the settings). Unset on the web, with native frames and in full screen.
- **Window corners** (`inset.corner`, from the platform's `WindowState.cornerRadius`; `windowCorner`
  in `shell/title-bar.ts`): where the window's corners are rounder than a card's (macOS), what
  sits in a bottom corner takes the radius concentric with the window's (`--window-corner`, the
  window's less the 6 px gap, set on the shell): the layout's bottom-left and bottom-right cards
  (`corners()`; `--corner-bl` while the sidebar is closed, `--corner-br` while the right panel
  is), the right panel's card, or the banner when one shows under them. Unset elsewhere, so
  every corner falls back to `rounded-lg`.
- **What follows the sidebar's edge** (`followSidebar` in `LydieApp.tsx`, `useElasticPanel`'s
  `onWidth`): closed, the sidebar leaves a 6 px gap left of the content and, with a drawn title
  bar, the room for the window buttons in the top-left tab row. Both are a function of the
  sidebar's width as drawn (`max(0, 6 - width)` on `main`; `--sidebar-width` on the row marked
  `data-window-inset`, whose padding is `max(0px, inset - width)`), written every frame, so the
  row's buttons and tabs slide with the edge. Deriving them from `sidebarOpen` made them jump
  under the window buttons when the sidebar started to open.
- **Elastic panels** (`useElasticPanel` and `ElasticHandle` from `@lydie/ui`, `layout/use-elastic-panel.ts`,
  motion in `layout/elastic.ts`; also used by the collections plugin's page drawer): the sidebar and the right panel
  collapse to 0 and reopen from their toggles in the tab row. Drags rubber-band past the limits, snap past the midpoint with hysteresis
  and settle on a spring carrying the release velocity; toggles ease. Widths are written to the DOM
  every frame, never through React state, and the contents keep their width while collapsing so
  they clip instead of reflowing. Escape cancels a drag; a double-click resets the width. The full
  sidebar stays mounted (hidden, inert) while collapsed. No animation library.
- **Sidebar peek** (`shell/sidebar-peek.ts`, as in Linear and Notion): collapsed, resting on the
  window's left edge (an 8 px ledge below the tab row) for 100 ms shows the
  same mounted sidebar as a card over the content (fixed, so the collapsed panel does not clip
  it), floating 4 px inside the content card like the collections' page sheet: `shadow-popover`,
  `rounded-lg`, its left corners following the card's (8 px less hairline and gap). It slides in and out (WAAPI), and closes 300 ms after the
  pointer leaves card and ledge, when it leaves the window, or on Escape. Hovering the sidebar
  toggle does not peek: pressing it expands the sidebar. One document
  `pointermove`/`dragover` listener decides from what is under the pointer; anything drawn
  outside the shell (menus and their underlays) holds it as it is, so a menu opened from it keeps
  it open. After a collapse the ledge waits until the pointer has been elsewhere. Opening the
  sidebar for good ends the peek at once. Test: "collapsed, the left edge…" in `shell.test.tsx`.
- **Narrow windows** (phones, under 768 px, `NARROW` in `LydieApp.tsx`): the sidebar is a drawer
  over the content (`sidebar-drawer`, `min(300px, 85vw)`, a backdrop that closes it), never a
  column beside it, and the window starts with it closed whatever was saved (a layout effect,
  before the first paint; `apps/web/public/boot-shell.js` paints the same). It closes when the
  focused tab goes to another page, on Escape, or on a tap on the backdrop. Without a hovering
  pointer (`(hover: none)`) there is no peek ledge, and the sidebar's rows hide
  their shortcuts (`pointer-coarse:hidden`). Test: "on a phone the sidebar…" in `shell.test.tsx`.
- **Framed** (`LydieApp`'s `framed`): the app fills a box on a page that is not its own (the
  try-out, `apps/web`) instead of the window. The shell takes the box's height and has layout
  containment, so `fixed` inside the shell means the box's edges (peek, toasts). Anything drawn
  inside the shell at viewport coordinates must subtract the box's corner (`[data-framed]`; the
  dragged tab does, `tab-drag.ts`) or be rendered in the body, as menus, dialogs and
  `ContextMenu`'s anchor are.
- **A pane opened beside** (`Pane` in `shell/LayoutView.tsx`) comes in from the edge it was
  opened towards (a transform and a fade over its own place, WAAPI; the panes beside it take
  their size at once). Not when the window is restored, and not with reduced motion.
- **Drop indicators** (`shell/LayoutView.tsx`, after Dia): dragging a tab or document over a group
  shows `DropPreview`, a frosted inset card over the half (or whole) it would take, with a pill
  naming the result ("Split right"). It glides between zones (top/right/bottom/left transitions)
  and fades out where it was. Neutral greys, no accent colour.
- **Dragging a tab** (`shell/tab-drag.ts`, as browser tabs): the tab itself follows the pointer.
  The drag is a native one with its drag image hidden; the store says where the tab is drawn
  (`position: fixed`, out of the row's flow). Over a tab row (its own or another group's) it docks:
  it slides along the row and the other tabs glide aside (transforms; a spacer keeps its room).
  Away from the rows it floats under the pointer as a small card. Pressing a tab selects it. A
  document dragged in from the sidebar still opens a ghost pill in the row (`TabDropGap`).
- **Tab titles** run to the tab's padding and fade out at the end (a mask on the title, also over
  a plugin's `tabTitle`; no ellipsis). The close button takes no room: where it shows (active,
  hovered) the fade ends a few px before its left edge (`--tab-fade-end`), so it lies over the
  title with a gap. As in Dia, its × is as tall as the title's capitals and centred on them,
  as the icon is.
- **Title marquee** (`shell/tab-marquee.ts`): the pointer resting on a tab for 1 s runs a title
  that is cut short through to its end (45 px/s), and it goes back when the pointer leaves or
  the tab is pressed. It moves the text indent of the innermost element in the label that is cut
  short, so a plugin's `tabTitle` gets it too; what has passed the left edge fades out there.
  Not under reduced motion. Test: `tab-marquee.test.ts`.
- **Opening a tab**: a tab that joins a row grows in from no width and fades in (CSS
  `@starting-style`), pushing what follows along. The growth is 160ms on `ease`, which starts
  gently, so the new tab button glides over rather than jumps (an ease-out did); the fade waits
  30ms and takes 120ms, so the label does not show squeezed.
- **Closing a tab**: the row keeps a closed tab where it was (`leaving`, `withLeaving` in
  `TabBar`), drawn as it last was but inert and without its tab role, while it fades (120ms)
  and collapses (200ms), so what follows slides back; it goes on `transitionend`. Not a tab
  that moved to another row, and not under reduced motion. As in a browser, closing with the
  pointer (close button, middle click) holds the row's other tabs at the width they had
  (`frozen`, `--tab-frozen-width`), so the next close button slides in under the pointer;
  they ease back to their own width when the pointer leaves the row: measured before paint and
  animated from the frozen width (WAAPI, 350ms), since a CSS transition would run to the 190px
  basis, which the row caps long before it ends. Not the tabs a row starts with (a restored
  layout, a new split), nor a tab a drag drops there.
- **Stray file drops** (`shell/file-drop-guard.ts`): a file dragged over the window where nothing
  takes it (the editor, the import dialog, a collection's file cell cancel the event first) is
  refused on the window (`dropEffect` "none", drop cancelled), so the browser never opens it in
  place of the app. Test: `file-drop-guard.test.ts`.
- **Workspace menu**: the sidebar's workspace button opens a popover of `workspaceMenu`
  contributions (`shell/WorkspaceMenu.tsx`); without any it runs `core.openSettings`, which opens
  the settings plugin's overlay. Under the workspace's name the button says where the notes are
  kept (`shell/workspace-place.ts`: "Lydie Cloud", "On this Mac" / "On this computer" for a
  folder, "In this browser"). Nothing is said in a window that keeps nothing (the try-out, no OPFS).

## Tests

`bun test`: `src/backend/backend.test.ts` runs one suite against the local and the remote backend
(over `createLocalServiceChannel`); `src/shell/shell.test.tsx` checks pooling (no remount on
switch), render isolation, global undo, keyboard tab commands and layout restore;
`src/shell/plugin-scope.test.tsx` the plugin scope (storage, permissions, callbacks, `useApp()`),
failing plugins and contained crashes. End-to-end and
performance tests are in `apps/web/e2e`.
