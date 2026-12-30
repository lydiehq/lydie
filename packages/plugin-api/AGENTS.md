# AGENTS.md - @lydie/plugin-api

The public plugin surface and the `Backend` seam between the UI and the data layer. Built-in
plugins use it from day one; third-party loading comes later, so it is experimental and may break.

Licence: MIT.

## May depend on

`@lydie/contract`, `@lydie/platform`, `@lydie/ui`, `@lydie/editor`. `scripts/check-boundaries.ts`
is authoritative and runs in CI.

## Rules

- If a plugin needs something missing, extend this API rather than letting the plugin reach around it.
- No host internals here: `PluginContext` and `AppApi` are interfaces the host implements. Plugins
  run in the app's own JavaScript context and only built-in ones are loaded. Each gets its own
  `AppApi` (its storage, the capabilities its `permissions` allow), and its contributions' callbacks
  and components see that one: least privilege among built-ins and the seam a future loader builds
  on (it would ask the person to grant the declared permissions), not a security boundary. Untrusted
  code would need a different mechanism for UI contributions (React components, editor
  extensions), which run in the page itself.
- `backend.ts` is types only (the Electron main process and the renderer both build against it).
- Every user-visible action is an operation defined with `defineOperation` in `@lydie/contract`.
- Types that back `useSyncExternalStore` use property (arrow) members, not methods.

## What does not need React

`@lydie/plugin-api/core` is everything here that a backend, a native host or another renderer of plugins can use: it is
type-checked without React, the editor or a page (`tsconfig.portable.json`), as are `/sources` and `@lydie/app`'s backend.
`/backend`, `/templates`, and `/grid` but for `useStoreSelector` need none of them either. The main entry has all of `core`
too, so a plugin goes on importing from there.

- **Data** (`core`): the `Backend` and its rows; the hosted services and their operations; `AppCore`, which is `AppApi` without
  `editor` and `commands()`; and of each contribution its `…Base` (`src/plugin-core.ts`): id, title, order, keybinding, path,
  what it matches, when it shows and what it runs. `App` is the app its callbacks get, so another renderer gives its own.
  Also keybindings, dates, search, paths, routes, moving, the trash and who did something.
- **Said for another renderer** (`core`, types only): `ViewBase.screen`, a `ViewScreen { contract, openWith?(path), def }`. `contract`
  names the shared screen the view is (`@lydie/contract/screens` has its State, Action and Effect), and `def` is the `ScreenDef`
  the view's own component uses: `open` gives the driver over `ScreenTools`, `perform` does its Effects on the app. A
  renderer without React draws the State, dispatches Actions and never needs `component`; it gives the plugin's own app
  (`appFor`), since `def` is not scoped by the host. The trash and search have one (plugins/trash).
- **Drawn** (`src/plugin.ts` adds it to the `…Base`): `icon` everywhere is a `ReactNode`. `component` is one of React's in views,
  sidebar sections, panels, the status bar, settings pages, overlays, the workspace menu, link renderers, document slots, the
  document tree, the home page and layers, and so are a view's `tabTitle` and a menu item's `submenu`. An importer's
  `instructions` are too. Every hook, `ContributionBoundary`, `DocumentSlots` and the shared value editors belong here.
- **The editor's**: `EditorContributions` (TipTap extensions, slash items, selection actions) and `AppApi.editor`. They need
  ProseMirror as well as React.

So without React a command (but its icon and `choices`), a document menu item (but its `submenu`), a source, and the search
and order of settings pages work from their `…Base` alone. What has a `component` needs a second way to say what it shows.
`plugin.ts` stays the definition of each kind: a field that is not drawn goes in its `…Base`, one that is, there.

## Public API

Entry points. The plugin surface proper: `@lydie/plugin-api` (the block below),
`@lydie/plugin-api/backend` (types only), `@lydie/plugin-api/core` (above), `@lydie/plugin-api/ui` (re-exports `@lydie/ui`),
`@lydie/plugin-api/editor` (re-exports `@lydie/editor`). Shared code for the built-in features,
which changes with them and is not what a third-party plugin should build on:
`@lydie/plugin-api/databases` (database hooks, shared value editors, the contract's database
helpers), `@lydie/plugin-api/grid` (the grid engine), `@lydie/plugin-api/import` (plans and
`runImport`, under Importers), `@lydie/plugin-api/templates` (a workspace template's pages,
`templateBundle(slug)`; the main entry has the catalog, `TEMPLATES` and `templateSummary`),
`@lydie/plugin-api/hosted` (the host services in depth: the hosted
account API and its operations, collaboration, folder settings, teamspaces; under Hosted). The
main entry never re-exports those (lazily loaded plugins keep them out of the startup chunk); it
keeps the types `AppApi` and `PluginContext` name (`HostServices`, `PluginsApi`, `PluginInfo`,
`AboutInfo`, `Observable`, `ImporterDef`). Plugins import only these.

```ts
// Backend (src/backend.ts) — what the UI needs from the data layer, wherever the database runs
type Backend = {
  info: { mode: "local" | "synced"; workspaceId; userId; persistent;   // only what cannot change while
          // the window is open: the name, picture and address are `workspace.get`'s row
          ephemeral? /* in memory on purpose (the site's try-out): the sidebar does not warn */;
          welcomeDocId? /* the Getting started page this open created (a new folder) */ };
  ops: BackendOps;                      // ops.doc.move(input, { scope?, coalesce?, history?, sessionId?, label? })
  newId(): string;                      // a version 7 id for something about to be created (doc.create's `id`)
  execute(id, input, options?);
  transaction(label, async (ops) => …, options?);   // one DB transaction, one undo step
  live(name, params): LiveHandle<Row>;  // { key, getSnapshot, subscribe } for useSyncExternalStore
  query(name, params): Promise<Row[]>;  // the same queries, once
  history: { undo(scope?), redo(scope?), canUndo, canRedo, state(scope) /* sync, stable */, subscribe };
  status: { get, subscribe, dismissRejected? };   // BackendStatus below
  attachments: { add({ workspaceId, documentId?, filename, contentType, data }), url(id),
    read?(id) /* the bytes when on this device, else null: for viewers that read the file, since
    a page's CSP does not let it fetch `blob:` URLs */,
    remoteImageUrl?(url) /* cloud workspaces: the image proxy's URL for a remote image; call it
    through useImageUrl / loadImageUrl */ };
  layouts: { load(id), save(id, layout) };
  documents?: { open(id) → DocumentSession, conflicts(), resolveConflict(id) };  // Electron folder
  //   windows only: the file bridge's editing sessions. DocumentSession { source, update(doc),
  //   save(doc), subscribe(event: steps | conflict | closed), close() }
  close();
};
LiveQueries: "doc.children" | "doc.tree" | "doc.get" | "doc.ancestors" ({ id } → { id, title }: the
  pages above, from the top down to the parent, as far up as this device has them) | "doc.search" | "doc.backlinks" |
  "doc.blockBacklinks" | "doc.unresolvedLinks" | "doc.withValue" ({ workspaceId, key, value } → the
  pages `doc.deletePropertyValue` changes) | "doc.unlinkedMentions" | "trash.list" | "attachment.list" |
  "database.get" ({ id } → 0/1 DatabaseDefinition) | "database.list" ({ workspaceId } → DatabaseSummaryRow) |
  "database.view" (DatabaseViewParams { databaseId, viewId?, view?: { type?, config? }, window?, today? }: "me" in its
    filters is `info.userId`
    → DatabaseViewItem: rows in order, then group headers, then { kind: "meta", total, offset, viewType };
    `database.setValues` and `doc.rename` paint into it optimistically; windows linger 1 s, not 10) |
  "workspace.get" ({ workspaceId } → 0/1 WorkspaceRow { id, name, image, slug }: the workspace's
    own row as it is now, in every kind of workspace (a folder's and this browser's are written
    on this device, a cloud one's syncs); renamed with the `workspace.rename` operation) |
  "workspace.members" ({ workspaceId } → WorkspaceMemberRow, hosted only) |
  "database.properties" ({ databaseId } → DatabaseProperty; works without the database row: a shared row) |
  "database.templates" ({ databaseId } → Document: its page templates in order, live ones only) |
  "doc.links" ({ id } → OutgoingLink: the document's links as written, `target` the live document or null) |
  "favorite.list" ({ workspaceId } → Favorite { id, workspaceId, documentId, createdAt }: the
    person's favorites in the order added, trashed documents included; synced per person when hosted)
LiveState<T> = { data: readonly T[]; isLoading; error }   // unchanged rows keep identity
BackendStatus = { sync: "local-only" | "signed-out" | "auth-expired" | "offline" | "connecting" |
  "syncing" | "synced" | "error"; pendingOperations; pendingUploads; conflicts; lastSyncedAt; error;
  rejected?: RejectedChange[];
  awaitingFirstSync? /* hosted: this window's first download is on its way; an empty tree may not
    have arrived yet */ }

// Plugins (src/plugin.ts)
definePlugin({ id, name, description?, essential?, optIn?, adminOnly? /* not out yet: loaded for Lydie
  admins only, and the host badges what it adds to the sidebar and the settings (`AdminBadge`) */,
  whenOff?(ctx) → void | cleanup /* runs in place of `activate` while an `optIn` plugin is off, for
  the way in only (a settings page with its switch, a notice); `app.plugins.setEnabled` takes the
  plugin's own id */,
  permissions?, activate(ctx) → void | cleanup })
//   id: kebab-case, unique ("core" is the shell's, "shared" is taken). A second plugin with an id
//   already started is not started. activate throwing removes everything it registered.
PluginPermission = "account" | "vault" | "device" | "plugins" | "agents"   // what the plugin's app may reach:
//   account → services.account; vault → services.vault; device →
//   appLock, screenCapture, keepRunning, shortcuts, updater; plugins → plugins.setEnabled (throws without); agents →
//   services.agents. Without the
//   permission the member is absent. services.collab and services.about are everyone's.
ctx: { plugin, app /* this plugin's */, fail(error) /* a lazily loaded plugin could not start:
  its registrations are removed, Settings → Plugins shows the error */, commands, views, sidebar,
  navigation, panels, statusBar, settings, overlays, documentMenu, links, editor, documents, workspaceMenu,
  documentTree, importers, home, layers, notices }    // each .register(def) → disposer
//   Ids are unique per kind: a second registration of an id is refused (a no-op disposer, recorded
//   in the plugin's errors), the first stays. Command ids start with "<plugin id>.".
//   Every callback that takes an `app` (CommandDef.run/when/paletteTitle/choices.list,
//   ViewDef.preload, SidebarSectionAction.run, DocumentMenuItemDef.run, SettingsPageDef.when/sections,
//   ImporterDef.read) gets the contributing plugin's app, whoever calls it. Document menu items,
//   sidebar actions and selection actions that throw become an error toast.
CommandDef { id, title, group?, icon? (ReactNode, shown in the palette), keybinding? ("Mod+O"), inText?, hidden?,
  keywords? (other words the palette finds it by, not shown: "database" for "New collection"),
  newMenu? ("Collection": it makes something new, listed under that name in the menu on the
  sidebar's "New document" row),
  bindable? (false: not in Settings → Keyboard shortcuts; sign out, export, What's new),
  operation?, when?, choices?, paletteTitle?(app), run({ app, source, args }) }
//   paletteTitle: for a switch, the palette's title for how things are now, so it says what
//   running it will do ("Remove from favorites", "Turn off full width"); synchronous. `title`
//   stays its name in Settings → Keyboard shortcuts, and the palette matches both
//   choices: CommandChoices { placeholder?, list(query, app) → CommandChoice[] | Promise }: the
//   palette opens them as a page of its own (the command as its pill; Escape or Backspace goes
//   back) and runs the command with the chosen id as `args`; run any other way, `args` is
//   undefined. CommandChoice { id, title, icon?, group?, current? (a check) }
ViewDef { path ("/trash", "/d/:id", "/reports/*": the pages it shows, and their URL on the web),
  component({ tab }), title? | tabTitle?({ path }), icon? (before `title` in the tab; a `tabTitle`
  draws its own), order?,
  preload?(path, app) → void | Promise<void> /* a route loader: starts what the page reads;
  nothing when it is all here, else a promise for when it is. The host holds the page on screen
  until then (150 ms at most), so the new one paints whole */ }
//   A tab shows a path (TabInfo.path). docPath(id, { heading?, blockId? }), parseDocPath(path),
//   docIdOf(path), HOME_PATH ("/"), matchesPath(pattern, path)
SidebarSectionDef { id, order?, title?, fill?, replaces?, actions? [{ label, icon, run(app) }], component }
//   actions: small buttons beside the title, shown while the section is hovered or focused; titles
//   use `sidebarSectionTitleClass` from @lydie/ui (sentence case, font-medium), as should a plugin's own;
//   a component that renders nothing hides the whole section, title included (Favorites with none)
NavigationEntryDef { id, title, icon, path /* a view path the plugin also registers: "/tasks" */,
  order? /* among the entries */, badge? /* component: a small count at the right, or nothing */ }
//   a row directly under Home in the sidebar, for a plugin with a page of its own: a link like
//   Home's, current while the focused tab is on (or going to) `path`. The shell draws it; kind
//   "navigation"
   PanelDef { id, title, order?, component({ activeTab }) }
StatusItemDef, SettingsPageDef, OverlayDef { id, component({ close, props, standalone? /* the overlay is the whole window (a
panel): no dialog around it */ }), url?: { path(props), parse(path) } /* its place in
the web app's address bar, below the base: opening adds a history entry, Back closes it */ },
DocumentMenuItemDef { id, label /* or (doc) => label, read when a menu opens: documentMenuLabel(def, doc) */,
  run(doc, app), icon?, group?, order?, when?, danger?,
  submenu?: Component({ doc, close }) /* opened beside the menu of a document in a list instead of running (a picker); such
  an item is left out of the page's ••• menu, and the palette calls `run` */,
  many?: { label(docs), run(docs, app) } /* the same for a selection of several, offered when `when` holds for each; without it the
  item is for one document only */ }
//   (the page's ••• menu shows the icon and puts each group between separators; group "new" also
//   follows "New document inside" in a list's menu),
DocumentSelection { docs /* in the list's order */, top /* not inside another selected one */,
  scope? /* the list's tab's undo scope */, clear() }   // two or more documents selected in a list
LinkRendererDef { id, kind: "link" | "embed" | "preview", match(target), component({ target, sourceId?, onTargetChange? }) },
EditorContributions { extensions?, slashItems? (array or getter), overlay?({ editor, docId, tabId }),
  anywhere? /* also in an editor that is not a page's (quick capture's box): docId "", no tab */ }
DocumentSlotDef { id, slot: "actions" | "top" | "header" | "body", order?, component({ docId, tab, fallback }) }
//   inside the doc view: actions at the right of the top bar, before the ••• menu (Share); top slots above the title, header slots under it (properties); body slots replace the
//   editor and chain (return `fallback` for documents a slot does not handle, e.g. non-databases).
//   The doc view renders them with <DocumentSlots slot docId tab? fallback? />.
useDocumentScroller() → RefObject<HTMLElement | null> | null   // (src/document-scroller.tsx)
//   the doc view's scroll container, for a body slot whose content scrolls with the page in both
//   directions instead of inside itself. Provided (`DocumentScrollerProvider`) only where the doc
//   view is laid out for it (a collection's own page): the container is a size container
//   (`100cqw`/`100cqh`: the room it shows) and its content as wide as its widest part, so a part
//   that stays put sideways is DOCUMENT_PINNED_X. Null elsewhere: the slot scrolls inside itself.
AppApi { backend, workspace, open(path, { mode: replace|tab|background|split, side?, state?,
  after? /* a page being created: the open waits for it, dropped if it fails */,
  focus? /* split only; false: the pane it was opened from stays the focused one */ }),
  navigateTab(tabId, path) /* shows another page in that tab, wherever it is */,
  openDoc(id, opts), modeFor(gesture { meta, ctrl, shift, alt, button }),
  href(path, title?) /* a page's URL for a link: the address bar's on the web, else the path */,
  linkClicks: "browser" | "app" /* who handles modified clicks on links to pages */,
  //   click replace, Mod, Mod+Shift and middle tab, Mod+Alt split (the editor too)
  //   (open "split" reuses the pane beside when the window is split)
  tabs() /* every tab of the window, pane by pane; `isActive`: the one its pane shows */,
  activeTab() /* TabInfo; `opening`: the page the focused tab is going to while it is held
  (preload, `after`). Lists that mark the open page use docIdOf(opening ?? path) */,
  subscribeActiveTab(fn), setTabState(tabId, state),
  historyScope(), runCommand(id), commands(), formatKeybinding(binding), keymap: { set, subscribe },
  keyCaps(binding) → [["⌘", "K"]] | [["G"], ["H"]], keybindings(commandId) /* the ones that work here */,
  bindingWorks(binding) /* false for the browser's own in a browser tab */,
  copied?() /* text copied since the window was last brought up (the desktop's capture panel), or null */,
  overlays: { open, close }, panels: { toggle, show },
  documentSelection: { get, subscribe, publish(selection) → withdraw }   // one per window: a
  //   list publishes while two or more are selected; with several published, the latest is current.
  //   The command palette offers its `selectionActions` before the open document's
  download({ url, filename, onProgress? }) → DownloadResult   // a hosted export or backup link
  //   saved where the person picks (`platform.downloads`), else the browser's download ("started")
  saveFile({ defaultName, content, filters? }) → Promise<boolean>   // a file the window made (a CSV
  //   export): `platform.dialogs.saveFile`, a save dialog on the desktop, a download on the web
  pdf?: { fromHtml(html, { paper, landscape?, margin?, pageNumbers? }) → Promise<Uint8Array> }
  //   a PDF of an HTML document the window made (`platform.pdf`): desktop only, no print dialog,
  //   scripts in the document do not run. Absent in a browser, whose print dialog saves one
  sendTo?: { shortcuts, targets(), add(input), remove(id), run(id, files) }   // "device": pages
  //   handed to shortcuts and programs on this computer (`platform.sendTo`, desktop only). The
  //   shell keeps the targets and asks the person before adding one
  confirm({ message, detail?, confirmLabel?, cancelLabel?, destructive? }) → Promise<boolean>
  //   in-app dialog (@lydie/ui ConfirmDialog), queued one at a time; not the native confirm
  notify({ title, description?, kind?: info|success|warning|error, action?: { label, onPress },
    duration? /* ms; 4 s, errors 6 s; Infinity stays */ }),
  setColorScheme("light" | "dark" | "system"),   // native menus and dialogs (desktop)
  editor: { fromMarkdown(md) → { content, source }, toMarkdown(original, content: JSON | editor.state.doc), extensions(), slashItems(),
    fromHtml(html) → Lydie Markdown (the editor's parse rules; for importers),
    toHtml(md, { resolveLink?, resolveAsset?, inlineCode?, override? }) → HTML that is safe to insert
    //   (@lydie/markdown's renderMarkdown); `override(node: { type, attrs, text })` gives a
    //   node's HTML instead, inserted as is: escape content with `escapeHtml(text)`;
    //   `inlineCode(text)` gives what a span of inline code shows instead, as plain text
    mathHtml(latex, display) → Promise<MathML>,   // needs no stylesheet or fonts
    splitFrontmatter(md) → { properties | null, body } },
  storage: { get, set, subscribe?, shared? },   // per device, the plugin's own (stored as
  //   `plugin:<plugin id>:<key>`); `shared` { get, set, subscribe? } is one area every plugin
  //   reads and writes (`plugin:shared:<key>`), for a setting one plugin writes for another
  shortcuts?: { quickCapture(), setQuickCapture(accelerator | null) },   // desktop only
  appLock?: AppLock   // @lydie/platform's; the lock screen is the shell's, desktop only
  updater?: Updater   // @lydie/platform's (state, onStateChange, check, download, restartToUpdate;
  //   UpdateState "available" has releaseUrl and installable); absent where the shell has none
  //   (`capabilities.updater` false: the browser, development builds)
  screenCapture?: { state() → { blocked, supported }, setBlocked(blocked) },   // privacy mode, desktop only
  keepRunning?: KeepRunning   // { state() → { enabled, trayCertain }, setEnabled(enabled) → applied }: stays in
  //   the tray without windows, the desktop app on Windows and Linux only
  net?: { getText(url) → { status, contentType, text, url } } }   // an https GET by the shell, outside
  //   CORS (desktop only; @lydie/platform `Net`): feeds without CORS headers. Everyone's, no permission
HomeLeadDef { id, order?, when?(app), component({ tab }) }   // what the home page leads with, in
  //   place of its box to find or create a page (the first whose `when` allows it); kind "home"
LayerDef { id, component }   // over the whole window, always there (docked chats); it places
  //   itself (`fixed`) and takes no room while it has nothing to show; kind "layer"
NoticeDef { id, order?, component }   // a `SidebarNotice` at the bottom of the sidebar; the sidebar
  //   shows one at a time, the lowest order in front; renders nothing while it has nothing to
  //   say; kind "notice"
DRAG_TYPES { doc, tab }    // drag-and-drop MIME types shared with the host

// React (src/react.tsx)
useBackend, useApp, useWorkspace, useWorkspaceDetails() (the `workspace.get` row, live; null until
loaded, which the host does before the first paint), useWorkspaceName() ("" until then),
useWorkspaceImage() (null: the generated picture), useQuery(name, params | null),
useQuerySelect(name, params, select),
useOps() (records on the tab's / active tab's undo scope), useStatus(),
<Portal container> (render into another element; plugins do not import react-dom),
useTab(), useActiveTab(), useTabState(key, initial) (the tab's persisted state bag),
useTabStateSnapshot(), useContributions(kind), <DocumentSlots slot docId tab? fallback? />
useSetTabTint() → (TabTint { color, tone?: "light" | "dark" } | null) => void   // paints the
//   view's tab (while active) so it runs on into the view's top (the doc view: a colour cover);
//   `color: null`: the top is no one colour; with `fill` (TabFill { image, x, y, width, height }:
//   a CSS background image over that box, px from the view's top-left) the tab shows it, mirrored
//   in the card's edge (a gradient cover), without it the tab stops at that edge (an image);
//   cheap enough to call per frame, no render; without `tone` the tab keeps its own ink; not
//   kept, cleared on unmount; host side `HostBridge.tabs.setTint?`
useShortcut(commandId) → key caps | null   // for the tooltip of a button that runs the command
<ContributionBoundary pluginId label? compact? resetKey? fallback?>   // where a contribution's
//   component renders: `useApp()` below is that plugin's app (outside any, the shell's), and a
//   crash stays inside (an error with "Try again", or `fallback`: a node, or (error, retry) =>
//   node). The host wraps views, panels, overlays, sidebar sections, status items, tab titles and
//   workspace menu items; a plugin that renders other plugins' components wraps each
//   (DocumentSlots, DocumentTreeView, hover previews, embeds, settings pages, editor overlays,
//   a collection's page panel). A crashed body slot shows its error above the rest of the chain.
Providers (host only): BackendProvider, HostProvider (HostBridge { app, appFor?(pluginId) /* the
  plugin's app, one object per plugin */, contributions, tabs }), TabProvider ({ tab, state? }:
  `state` is the state bag of a tab outside the layout, such as the collections' page panel,
  which `useTabStateSnapshot` reads when the host keeps none for it)

// Host services (types in src/hosted.ts); every part optional
app.services?: HostServices { account?: AccountApi, collab?: CollabApi, vault?: VaultApi,
  agents?: AgentsApi, about?: AboutInfo }   // the first four in depth:
  //   "/hosted" below
app.plugins?: { list() → PluginInfo[], subscribe?(fn), setEnabled(id, on) }   // per device,
//   applied on reload. PluginInfo { id, name, description, enabled, essential, permissions,
//   error? /* why it, or part of it, did not start in this window */ }; subscribe: the list
//   changed (a plugin that loads late failed)
app.storage.subscribe?(key, listener)
ctx.workspaceMenu.register({ id, order?, component({ close }) })   // the workspace switcher's menu
SettingsPageDef += { group?, description?, keywords?, icon?, when?(app),
  sections?: { title /* its SettingsSection's, or a [data-settings-section] row's */, keywords?, when?(app) }[]
    | (app) => that /* for the search; a function for what the page lists from data */ };
  component gets { path, navigate(path) } (`/settings/<id>/<path>`)
StatusItemDef += { replacesSyncIndicator? }   PluginDef += { essential?, optIn? /* off until turned on in Settings → Plugins */, permissions? }
Live queries += "workspace.teamspaces" | "teamspace.members" | "teamspace.memberships"
  ({ workspaceId, userId } → TeamspaceMemberRow: the teamspaces one person is in) | "doc.access" | "doc.grants" |
  "workspace.publicPages" ({ workspaceId } → PublicPageRow { documentId, includeSubpages }: pages
  with a live public link of their own) | "doc.publicAccess" ({ id } → 0/1 PublicAccess
  { documentId, sourceId, sourceTitle, links }: the nearest page whose link reaches this one,
  itself or one above with subpages, as the core's public read resolves it)
useObservable(obs) /* Observable { get, subscribe } */, useDeviceSetting(key, initial) /* in the
  calling plugin's storage; follows changes from other windows of the device too */   (src/react.tsx)

// Helpers
workspaceDetails(backend) → WorkspaceRow | null   // the workspace's row now, outside React
preloadWorkspace(backend, timeoutMs?)   // starts that live query and waits for it (startApp does)
gettingStartedId(workspaceId), GETTING_STARTED_TITLE   // the contract's: a new workspace's page
parseActorRef(ref), type DocumentVersion   // the contract's: who an `authors` entry is; a version
//   of a body (doc.listVersions / getVersion / restoreVersion through `backend.execute` and `ops`)
appName("claude-code") → "Claude Code"   // an agent's app as people know it (activity log, comments)
appMark("claude-code") → "claude" | null   // the AgentMark BotAvatar draws for it (@lydie/ui)
whoIs(actor, people, me) → { name, forName, avatar }   // who did something, as the activity log,
//   comments and a page's history name and draw them (src/who.ts): "You" for `me` and
//   LOCAL_USER_ID, a member by name or email, "A former member", agents by app; personName,
//   systemName, FILE_BRIDGE_ID; types Person, People, Who, WhoAvatar. usePeople() → People (the
//   live `workspace.members`); <ActorAvatar avatar size? behalf?> draws a WhoAvatar
activityPathFor(refs) → "by/<ref>/…", actorsInActivityPath(path) → refs   // Settings → Activity
//   filtered to these actors: the settings overlay's `path` for its "activity" page
actorRef(actor), types Actor, ActorRef, Activity, HistorySession   // the contract's: an actor as
//   the ref `activity.list`'s `actors` filter takes; an activity row; an agent session
ACTIVITY_TYPES, isWorkspaceActivityType(type)   // the contract's: every activity row type; the
//   ones about the workspace itself (members, sharing, tokens, publishing: hosted workspaces)
//   `FolderSettings.versionHistory`: "snapshots" | "git" | "off" (what keeps a folder's versions)
parseKeybinding, matchesKeybinding, formatKeybinding, firesInText; fuzzyScore,
fuzzyScoreLower (query and text already lowercased: score many prepared texts per keystroke)
loadFindCandidates(app) → FindCandidate[], withFindKeys, findScore(query, candidate), enterMode(app,
//   event), snippetParts(snippet)   // finding a page by title (src/find.ts): every title with its
//   folder path, scored on the title or path + title; Enter here, Mod+Enter a tab, Mod+Alt or
//   Shift+Enter to the side; a search snippet's `<mark>` runs as text (the quick switcher, Home)
keySequence("G H") → ["G", "H"], keyCaps(binding, mac), isBareKey(binding)   // sequences and bare
//   characters ("?" matches whatever Shift the layout needs), as in Linear
isBrowserShortcut(binding | keydown, mac)   // the browser's own shortcuts, which a browser tab
//   leaves alone (per platform; content keys such as Mod+K, Mod+F, Mod+P are not on the list)
formatDate(date, "YYYY-MM-DD"), parseDate(text, format), startOfDay, addDays   // Moment-style tokens
formatRelativeTime(iso, { now?, style?: "long" | "narrow", dateAfter? }) → "just now", "5 minutes
//   ago", "5m ago", "in 3 hours"; formatDateTime(iso) → "14:05" | "12 Nov, 14:05"; plural(n, one,
//   many?) → "1,204 pages"; formatBytes(n) → "12 KB" (src/format.ts: the one way to say these)
confirmMoveToTrash(app, ids, total?) → Promise<boolean>   // asks (app.confirm) only when one has
//   content (a non-blank body, documents inside, or a database). The
//   palette's "Delete document" and the sidebar tree both use it
moveToTrash(app, topmost docs, { total?, scope }) → Promise<boolean>   // a document menu's "Move
//   to trash": asks as above, one step (one undo), then a toast whose Undo restores them
documentMenuItems(doc, contributions) → ContextMenuItem[], runDocumentMenuAction(action, doc,
  contributions, app) → "open-tab" | "open-split" | "new-child" | "rename" | "delete" | null
//   (src/document-menu.ts) the context menu on a document in a list, the same wherever it opens
//   (the sidebar tree, Home): open in a new tab / to the right, new document inside, rename, the
//   `documentMenu` contributions (by `order`), move to trash, each with its icon. The list carries out the built-in
//   actions (rename is inline); a contribution runs and the call returns null
selectionActions(selection, contributions, app) → DocumentSelectionAction[] { id, label,
  paletteTitle?, icon?, danger?, run() }, selectionMenuItems(actions) → ContextMenuItem[]
//   (src/document-menu.ts) what can be done to a DocumentSelection, the same in a list's context
//   menu and the command palette: open them in new tabs (the first in front), the `documentMenu`
//   contributions with `many` (by `order`), move them to the trash (moveToTrash with `top`, the
//   total, `scope` or the active tab's; clears the selection when they went). The menu puts the
//   danger ones last under a separator
resolvePath(app, "Meta/Templates") → { id, missing };
//   createMissing(ops, workspaceId, match) in a transaction   // documents by title path
atTop(backend, workspaceId, parentId) → { beforeId? }   // spread into doc.create: new pages made
//   from the UI go first among their siblings (as in Notion); doc.create alone appends (API, MCP, CLI)
confirmMove(app, ids, to) → boolean   // before a move: asks when other people would see the pages, and
//   rejects with why when it is not allowed. The rule and the words are the phone's too
//   (`checkMove`, @lydie/contract/screens). `to`: { parentId } or { teamspaceId }. Needs "account"
createAndOpen(app, (id) => write, openOptions?) → id   // makes a page and opens it: the id is
//   minted first, so the open starts with the write and the new row is marked (`opening`) in the
//   frame it paints, not the page that was open. "New document" and the tree's "+" use it
useHoverPreview(target, sourceId?) → { trigger, preview, open }; docPreviewTarget(id, part?)
//   hover/focus card for links outside the editor, drawn by a `links` "preview" contribution
DocCard({ id, entry?, section? }), DOC_CARD_CLASS   // the one document preview card (cover, emoji,
//   title, excerpt, facts): tree hover cards and link popovers; `section` { label, missing,
//   select(content, markdown) } shows a `#heading`/`#^block` part. summarizeDoc(doc, title),
//   countWords, editedAgo(iso), wordsLabel(n) (src/doc-summary.ts)
DocumentTreeView(props: DocumentTreeProps)   // the registered `documentTree` contribution (the
//   document-tree plugin's virtualised tree) over part of the workspace; ctx.documentTree.register
//   ({ id, component }). Props: label, space { teamspaceId?, privateOwnerId? }, filterRoot, dragKey,
//   onForeignDrop(id, { parentId, beforeId?, afterId? }), createInput, expandedKey,
//   scroll "self" | "parent", emptyState
linkStyleOf(app) → { format: "wiki" | "markdown", path: "shortest" | "relative" | "absolute" } | null
//   (folder windows: `vault.settings.current()`, read when a link is made), linkTargetFor(backend,
//   fromId, toId, path) → "Projects/Plan" | "../Plan" | "Plan", markdownHref(target) → "My%20note.md"
PageLink({ path, title?, onOpen?(mode), ...<a> props }), pageLinkProps(app, path, { title?, onOpen? })
  → { href, onClick, onAuxClick }, linkMode(app, click) → OpenMode | null   // (src/page-link.tsx)
//   every element that opens a page is a link: a real href, a plain click opens it in the app
//   (`onOpen` for another way, such as a collection's peek), and modified clicks are the browser's
//   on the web (`linkClicks` "browser": a browser tab or window) or the app's tabs and splits
//   (`modeFor`) in the desktop app. No buttons inside a link: stretch the link over a row or card
//   (`before:absolute before:inset-0`, or `absolute inset-0`) and lift the buttons above it.
//   Pickers (palette, quick switcher, Home's find box) and links in the editor keep `modeFor`.
prefetchDoc(backend, id, collab?) → void | Promise<void>   // (src/prefetch.ts) starts the live queries the
//   doc view and its slots read (body, row, collection and the page's row view, links, the pages
//   it embeds, access, the pages above); they
//   keep their results for the backend's linger. The doc view's `preload`. With `collab`
//   (`app.services?.collab`, always pass it) a hosted page's collaborative body too
//   (`CollabApi.prefetch`, and the editor's collaboration chunk): waited for only when the page's
//   access row is here, so a page just made is not held.
lazyComponent(load, fallback?) → Component & { preload() }   // (src/lazy-component.tsx) a component
  // in a chunk of its own, without Suspense (whose fallback stays up some 300 ms once shown):
  // `fallback(props)` until the chunk is in, reported through `app.loading` so a starting window
  // waits for it; a failed load throws where it renders and the next mount tries again
useDocPrefetch(id | null) → { onMouseEnter, onMouseLeave, onMouseDown }   // spread on whatever
//   opens a document on click: fetches after a 60 ms rest and on the press (tree rows, breadcrumbs)
docPickerItem({ id, title, properties? }, extra?) → PickerItem   // a document as a PickerDialog row
//   (title, DocIcon): the palette, the quick switcher and the slash menu's link picker use it.
//   Without `properties` (search hits) the icon reads the page's own (`doc.get`, no body)
setDocumentMarks(owner, Map<docId, DocumentMark { connector, label }>), useDocumentMark(id)
//   (src/doc-marks.ts) what a plugin knows about a document that its icon should show: a
//   connected folder. One map per owner (a plugin id); an empty map clears it. DocIcon shows a
//   mark in place of the plain page or table icon (GitHub's mark for "github"); an emoji still wins
setConnectedPages(owner, Map<docId, DocumentMark>), useConnectedPage(id)   // the pages inside a
//   connected folder (not its root), apart from the icon marks: the properties panel adds keys to
//   such a page's own frontmatter instead of offering a collection
PersonAvatar({ userId, image?, size?, className?, style? }), useMemberImage(userId)   // a person
//   with their picture from the synced member rows (`image` wins when the caller has one); how
//   plugins draw people, never a bare `Avatar` (lint rule `lydie/person-avatar`)
DocIcon({ properties, id?, hasChildren?, className? }) (page icon, an emoji, a set's icon or a doodle, else the document icons:
  a page with lines, a shorter page with another popping out with `hasChildren`, a small table for a collection with `id`), useIsDatabase(id), useDatabaseIds(),
  pageIconOf(properties), PageIcon({ icon, size?, className? }) (draws the icon text: an emoji as
  is, `mingcute:pizza:blue` as the set's icon (`SetIcon`, its drawing loaded lazily),
  `doodle:star:blue` as the doodle; show an icon with it, never as bare text),
  fillPageIcon(element, icon) (the same into a DOM element; a set's drawing fills it when it
  arrives), PAGE_ICON_KEY "icon", PAGE_COVER_KEY "cover",
  PAGE_COVER_POSITION_KEY "cover-position"   // page icons and covers are frontmatter
pageFullWidthOf(properties, collection = false) → boolean, PAGE_FULL_WIDTH_KEY "full-width"
  // `full-width: true`; off is the key's absence (the doc view's page menu and "Toggle full
  // width" set and unset it). A collection's own page (`collection`) is full width without the
  // key and normal with `full-width: false`.
pageColumnClass(fullWidth), PAGE_WIDTH_TRANSITION, PAGE_WIDTH_TRANSITION_MS (300)   // the title
  // column (`--page-text-width` of @lydie/ui's editor-content.css with 1rem of padding, so it
  // follows the text size and line width; full width: `--page-pad` of padding, 5rem unless an ancestor sets it); the class glides max-width and padding (ease-in-out) while an ancestor has
  // `data-width-transition`, which the doc view sets only while full width toggles
PAGE_OPTION_KEYS (the four keys above), isPageOptionKey(key), userPropertyEntries(properties)
  → [key, value][]   // page options are frontmatter but not properties: whatever lists a page's
  // properties (the properties panel) leaves them out; doc.setProperties still sets them
useAsyncAction(fn), useInlineEdit({ value, commit })   // @lydie/ui's, for guarded actions and
  // inline renames (client/AGENTS.md, "State")
useImageUrl(src | null) → URL | null, loadImageUrl(backend.attachments, src, onUrl) → cancel
  // every image whose address comes from content (pages, properties, profiles, lookups): an
  // attachment (id, `attachment:<id>`, API URL) its file, data:/blob:/relative as is, a remote one
  // through the image proxy in a cloud workspace (null until signed), as is in a local one.
  // scripts/image-sources.test.ts fails on code that draws an image without them
pageCoverOf(properties) → { cover, position } | null, useCoverUrl(cover, docId) → URL | null (an
  http(s) URL through useImageUrl, else the attachment with that file name; null for a colour or
  gradient)
useAttachmentNamed(filename | null, documentId?) → { attachment | null, isLoading }   // by file
  // name (or a path ending in one), case-insensitive, as page `documentId` means it (its own file
  // first, `attachmentForPage`): one shared name map per `attachment.list` result, and a caller
  // renders only when its own attachment changes
useAttachmentUrl(id | null) → URL | null   // the attachment's URL (links, viewers; images take
  // useImageUrl) for this id only (null while it loads); object URLs are revoked on change and unmount
useAttachmentBytes(id | null) → { bytes: Uint8Array | null | undefined, retry() }   // undefined
  // while loading; null when they cannot be had, asked for again when the browser is back online
  // or on retry();
  // loadAttachmentBytes(backend.attachments, id): `read`, else a fetch of the server's signed link
decodeEntities(text, names = HTML_ENTITIES) → string   // character references and named
  // entities without a DOM; a reference that is no character becomes U+FFFD (XML_ENTITIES for XML)
COVER_COLORS (name → class, type CoverColor), COVER_GRADIENTS (name → { color, image }, type
  CoverGradient; `coverGradient("dusk")` → "gradient:dusk", as kept in the file), both the same in
  both modes; coverFillOf(cover) → { className, style? } | null
  // a cover that is no image: a palette name (`cover: blue`), a hex or a gradient; null for an image
app.editor.outline(markdown) → { headings, blocks }, app.editor.assignBlockId(markdown, index)

// "@lydie/plugin-api/databases" (src/databases/)
useDatabase(id | null) → { definition, isLoading, error }
useDatabaseView(DatabaseViewParams | null) → ViewWindowState { rows, offset, total, groups, viewType,
  summaries, answers, isLoading, error }   // keeps the previous result while a new window/query
  // loads (`answers`: the params the result is for);
  // with `aggregates: true` in the params, `summaries` (and each group's, when grouped once) holds
  // the view's `config.summaries` the backend computed (null or a missing key: compute it from rows)
useViewRows(DatabaseViewParams | null) → ViewRowsState { rows, total, groups, isLoading, error }
  // every row of the view, live, in windows of 1,000 (an edit to any row arrives): the fallback
  // for summaries and chart measures a backend did not compute (formulas, rollups, older backends)
pageValues(properties, definition | null, row | null) → PageValue[] { id, key, name, text }
  // a page's own values as text: the collection's properties through its row, else its frontmatter
inlineValueKey(code) → string | null       // `= this.total` (Dataview's inline syntax) → "total"
inlineValueText(key, title, values) → string | null   // by key, then name (case and spaces
  // aside); `file.name` is the title; null: no such value, the code stays as written
pageRowViewParams(definition, { id }) → DatabaseViewParams   // the view a page's own row
  // (computed values: relation titles, rollups, formulas) is read from: the properties panel's,
  // and what prefetchDoc starts
useMembers() → Map<userId, WorkspaceMemberRow>
PropertyEditor({ property: PropertyLike, value, related?, initialText?, rowId?, onChange(value),
  onClose("commit" | "cancel" | "tab" | "shiftTab") })   // per-type editors, shared by every plugin
  // (the relation picker offers only the pages `relation.filter` matches, with "Show all"; the
  // option picker's ••• edits one option: its name, colour, deletion; outside a collection, a
  // page's own value (a tag) has "Delete from every page", `doc.deletePropertyValue` after a
  // confirmation with the number of pages). Needs the host above it
OptionList({ property })   // a select, multi-select or status property's options in their order,
  // which sorting and grouping follow: drag (the option follows the pointer and the others glide
  // aside, as a dragged tab; no drop line), the up and down buttons, rename, recolour, add,
  // delete (always shown; the arrows on hover); a status by group, moved between groups too. Each change is an operation. In the
  // column's menu and the properties panel's
EditorPopover({ anchor, label, cover /* anchor height */, onClose, fill?, strong?, nonModal? })
  // the popover an editor opens in, over the value (it pops out of its cell or row, as in Notion);
  // fill: as wide as the anchor (text fields), else the editor's own width (pickers). The table
  // (nonModal) and the properties panel use it
ButtonValue({ property, rowId, isDisabled? }), buttonLabel(property)   // a button property on one
  // page (LYD-501): pressing it runs `database.pressButton` (one undo step on the app's history
  // scope, an error toast on failure); it keeps pointer and key events from the cell, card or row
  // around it, so the table does not start editing. PropertyValueView knows no row, so the table,
  // cards, the list and the properties panel render this for `button` properties instead
PropertyValueView({ property, value, related?, wrap?, maxRelated? }), OptionPill({ name, color?, onRemove? /* an X in the pill */ }), RelationChips
  ({ rows, wrap?, max? }: pills; with `max`, one line of as many as fit (at most `max`) and the
  rest as "+N" on that line; hover preview via `links` "preview"
  contributions, click opens), fileLabel
PropertyLike { id, name, type, key, config, databaseId? }; rowValue(property, row), relatedRows,
  valueText, isEmptyValue, formatNumber, numberConfig, formatDate, parseDateValue, joinDate, todayIso,
  TYPE_LABELS, TYPE_ICONS / <TypeIcon type /> (MingCute icon per type: use these wherever a type
  shows), TYPE_GLYPHS (plain text, only where an icon cannot go), ADDABLE_TYPES, PAGE_TYPES, OPTION_COLORS, optionsOf, optionFor,
  isEditableType, isListType, convertPageValue, VIEW_LABELS, VIEW_ICONS (per view type: the
  collection's view tabs and the sidebar tree)
// re-exported from the contract: operatorsFor, sortable, convertValue, checkValue,
// parseExpression, ExpressionError, tryParseExpression, isStoredType, isUuid, normalizeId, COLORS, PROPERTY_TYPES,
// VIEW_TYPES, ROLLUP_FUNCTIONS, SUMMARY_FUNCTIONS, LIST_TYPES, STORED_TYPES + database entity types,
// CAPTURE_TYPES, CAPTURE_FIELDS, clipProperty (web clips a collection takes: ClipRule)
// for a collection a plugin owns: sameOwner, ownedId, statusGroupOf, TASKS_OWNER, TASKS_PLAN
```

## Adding a feature as a plugin

1. `plugins/<name>/` with `package.json` named `@lydie/plugin-<name>` depending only on
   `@lydie/plugin-api` (React as peer).
2. `definePlugin({ id, name, activate(ctx) { ctx.views.register(…); ctx.commands.register(…) } })`.
3. Add it to the app's plugin list (`apps/web/src/plugins.ts`).
4. Data: `useQuery` for reads (never the full tree), `useOps()` for writes, `useTabState` for anything
   that must survive tab switches, eviction and restarts.

## Tests

`bun test` (DOM preload: `@lydie/ui`'s `test/setup.ts`, see `bunfig.toml`). The shared property
editors: `src/databases/PropertyEditor.test.tsx`. The Backend contract is tested in `@lydie/app`
(`src/backend/backend.test.ts`, run against the local and the remote implementation).

## Hosted (`@lydie/plugin-api/hosted`, `src/hosted-entry.ts`)

The host services behind `app.services` in depth and the built-in features' hooks over them
(src/hosted.ts, src/hosted-operations.ts, src/hosted-react.tsx, src/teamspaces.ts). Shared code
that changes with the hosted service, not the stable plugin surface.

```ts
AccountApi { apiUrl, scope, wanted, state: Observable<AccountState>, signIn /* rejects with code
  "two_factor_required" */, verifySignIn({ code, method: "app" | "backup" }), twoFactor: { hasPassword(),
  enable(password) → { uri, backupCodes }, confirm(code), disable(password), backupCodes(password) } | null
  /* AccountUser.twoFactorEnabled; AccountUser.admin: a Lydie admin, who sees features not out yet */, setImage(image | null) /* a URL or a drawn SVG data: URL;
  null: the generated avatar */, signUp, signOut, deleteAccount?({ password?, code? }) /* account.delete,
  then signs out and removes the device's copy; rejects with the reason as `code` */,
  signInWith("google", { then? }) /* web: leaves the page; desktop: system browser */,
  cancelSignInWith(), takeProviderReturn() /* { then, error } once after the web app returns */,
  workspaces(), createWorkspace({ name, gettingStarted? /* the server adds the Getting started page */ }),
  localWorkspaces() /* this browser's, or recent folders (desktop); { id, name, kind, path?, current } */,
  openLocalWorkspace(id) /* in place of this window */, forgetLocalWorkspace?(id) /* a folder off the
  list, its files untouched; not the one open in this window; desktop only */, openFolder: (() => Promise<void>) | null
  /* pick a folder, in place of this window; null in the browser */, openScope(scope) /* reopens */,
  call(hostedOperationId, input) /* typed by hosted-operations.ts */,
  callContract?(operationId, input) /* a contract operation on the server, not the replica
  (workspace.export) */, handoff: { plan, run /* outcome.renamed: local → hosted ids that
  changed */, changedSince?(since) /* pages here the cloud may lack */, discard?() /* a move:
  forgets the local workspace after a complete run; browser workspaces only */ } | null,
  sync: { details: Observable<SyncDetails>, retry(), reloadTabs?() /* web: reload the app in
  every tab of this browser, what frees a stuck sync */ } | null, webUrl(path) }
SyncDetails += { stuck? /* sync cannot start: another tab of this browser probably stopped
  responding and holds what sync needs */ }
CollabApi { open(docId) → CollabSession { ydoc, awareness, user, state, loaded, release() },
  prefetch?(docId) → void | Promise<void> /* fetches a body ahead of `open` and keeps it a few
  seconds; nothing when it is here, else a promise for when it is (`prefetchDoc` calls it) */ }
VaultApi { folder, mcp: { status, setEnabled } | null, settings: { get, current, set(FolderSettingsPatch),
  subscribe } | null }   // a folder workspace (desktop); FolderSettings, McpServerStatus
AgentsApi { installed() → ids of the agents whose command is on this device's PATH, list() → AgentInfo[] { id, name, signIn, options: ChatOption[] { id,
  name, category, value, choices } /* its models, once it has run here */ },
  chats: Observable<ChatSummary[] { id, title, agentId, updatedAt, options }>,
  create(agentId, options?) → ChatSummary, setOption(chatId, optionId, value),
  rename(chatId, title), remove(chatId), chat(chatId) → Observable<ChatState>,
  messages(chatId) → Observable<ChatMessage[] { id, role: user | agent, text, at }>,
  read(chatId) → Promise<ChatMessage[]>,
  send({ chatId, agentId, text }), cancel(chatId), permit(chatId, requestId, optionId | null) }
  //   chats with coding agents on this computer (desktop folder windows; src/agents.ts). A chat
  //   is not a page. ChatState { chatId, agentId, status: idle | starting | working | waiting |
  //   error, text /* the message being written */, tools: ChatTool[] { id, title, status, name
  //   /* "create_doc" */, subject /* a title, a query */, docId } /* this turn's, or the last one's */,
  //   pages: ChatPage[] { id, change: created | edited | trashed }, turn { startedAt, endedAt |
  //   null }, permission, error { kind: not-installed | auth | failed, message }, sessionIds
  //   /* for history.undoSession */ }. The chat types are @lydie/platform's (src/agents.ts).
TEAMSPACES_UI (false: hidden for the alpha; the one switch), teamspacesShown(teamspaces) /* the
  switch, or `workspace.teamspaces` rows other than one default teamspace */,
  useTeamspacesShown(), spaceName(teamspace, shown) /* "Workspace" for the default one while
  hidden */, WORKSPACE_SECTION (src/teamspaces.ts)
useAccount() /* the calling plugin's account: null without "account" */,
useHostedQuery(id, input | null) /* needs "account" */
  → { data, error, isLoading, reload, setData }, useCollabDocument(docId)
  → { session, readOnly, unavailable, level } | "loading" | null (re-renders only when access
  changes; read session.state for the rest)
  // (bound before the first paint when the document is already loaded; waits for the Yjs chunk too)
src/hosted-operations.ts: generated by @lydie/sdk's scripts/generate.ts (do not edit)
```

## Screens (`@lydie/plugin-api/screens`, `src/screens/`)

The screens every platform shares (`packages/contract/src/screens/README.md`) in React, for the built-in plugins: not part of
the stable plugin surface. It re-exports `@lydie/contract/screens`.

```ts
useScreen(def: ScreenDef<Open, State, Action, Effect>, open: Open, onPassed?(effect)) → [state, dispatch]   // a driver while
  // the component is mounted; unchanged parts of `state` are the same objects. `open`: a string or null, another opens another
ScreenDef { open(open, tools: ScreenTools) → Screen, perform(effect, { app, dispatch, open, isClosed(), pass(effect) }) }
  // one object per screen, at module level (one per editor for the comments beside it). `perform` outlives the component (a
  // question or a write can), so it reaches the app; what is only the component's (a field to clear) it hands on with `pass`
ScreenTools { workspaceId, hosted, writer, reads, newId, wait, app, backend }   // the drivers' ports over `Backend`
  // (`src/screens/ports.ts`); `writer` records on the tab's undo stack, and who may do what with a list of pages is one query
pagePlaces(backend, me, opened)   // which section a page stands in, for screens that say where a page is
showToast(app, effect), askFirst(app, effect, dispatch), unhandled(effect)   // what `perform` does with the shared Effects; its
  // switch ends in `unhandled`, which the ledger asks for (`scripts/screens/uis.ts`)
```

The recordings are replayed on the web app by `bun run test:e2e:screens` in apps/web: a screen needs a `Reading` in
`apps/web/e2e/screens/`. Examples: plugins/trash, plugins/search,
plugins/account/src/screens.ts, plugins/threads/src/screen.ts.

## Grid

`@lydie/plugin-api/grid` (`src/grid/`): the engine for spreadsheet-like grids (the collections
table; boards and lists can share its selection and keyboard model). Plain TypeScript with
co-located tests, plus one React hook.

```ts
createGridStore() → GridStore { getState, subscribe, dispatch(GridEvent), setLayout(geometry, order, scroll),
  scrolled(scroll) /* moves the rendered window only when it changes */, revealTarget(cell, scroll) }
useStoreSelector(store, selector, isEqual?)   // re-renders only when the selected slice changes
reduce(state, event)   // modes: idle | selecting | editing | filling | resizing | rowDragging | columnDragging;
                       // selection { anchor, focus }; rows (picked ids + anchor); escape unwinds one step.
                       // Edits, drags, the selection and the pick anchor hold rows (`RowRef`: id + group);
                       // "layout" (the rows now shown) moves their indexes, and ends them when a row is gone
keyCommand(key, state, { page, editable, checkbox, isBlank }) → GridCommand | null   // select, edit,
  // toggle, open, peek, clear, toggleRow (X), selectAllRows (Mod+A), escape, filter (Shift+F),
  // fill { source, target } (Mod+D down / Mod+R right), ignore (Mod+D/R with nothing to copy:
  // handled so the browser does not bookmark or reload)
createGeometry({ columnWidths, frozen, rowHeight, header, footer, inset?, leading, trailing, items,
  rowToItem }) → Geometry; cellBox, rangeBoxes (frozen / scrolling parts), columnLeft, itemTop,
  stickyStart, onScreen, nextViewport, reveal, hitTest(g, x, y, scroll), nearestRow, withColumnWidth
selection: single, rectOf, isRange, inRect, moveSelection (Mod: data edges), tabSelection, dataEdge,
  rowsSelection, columnsSelection, allSelection
clipboard: toTsv, parseTsv, toHtmlTable, parseHtmlTable, clipboardMatrix({ html, text }), pasteTargets
  (one value fills a range, one row fills rows, an even divisor tiles)
parse: parseNumberText (separators, currency, %, accounting), parseDateText / parseDateRangeText,
  parseBooleanText, splitList, matchName
delimited: parseDelimited(text, delimiter), detectDelimiter, parseTableText (CSV and TSV to cells),
  inferColumn(cells) → { type, config } (the property type a column's values all read as, else text)
fill: fillTarget(source, cell), fillShortcut(rect, "down" | "right") (a range copies its top row /
  leftmost column; one row or column copies the row above / column to the left; null at the edge),
  extendSeries (numbers/dates by constant step; days or months),
  extendTextSeries ("Week 1, Week 2")
virtual: visibleRange, windowFor, prefixSums, visibleColumns, indexAt, PAGE, MAX_WINDOW
```

Rules: no DOM measurement of cells (geometry comes from the model; only the viewport size is
measured); fixed row height per grid; keep interaction state in the store, data elsewhere.

## Threads (LYD-399)

- Live query `"thread.list"` (`{ documentId }` → `ThreadRow[]`: a document's threads and replies
  as stored, resolved ones included, deleted ones not); build `Thread[]` with `assembleThreads`.
  Also re-exported from the contract: `findQuote`, `describeQuote`, `sameAuthor` and the types
  `Thread`, `ThreadAnchor`, `ThreadKind`, `ThreadReply`, `ThreadRow`.
- `EditorContributions.selectionActions`: `SelectionAction { id, label, icon, run(editor,
{ docId, tabId }), readOnly? }`, buttons in the selection toolbar after the formatting ones
  (the editor-view plugin draws them). `readOnly: true` actions are also shown, on their own, to
  someone who may comment on the page but not edit it.

## Sources (`@lydie/plugin-api/sources`, `src/sources/`)

Connectors that fill a collection from somewhere else, and the one engine that writes what they
read (the built-in ones are in plugins/connectors; no contribution kind yet, so a source is used by
the plugin that defines it). Shared code for the built-in features, not the stable plugin surface.

```ts
defineSource(SourceDef { id /* stored in the collection's config.source.connector: never change */,
  name, description, kind: "feed" | "lookup", settings: SourceSetting[] /* not secrets: they sync */,
  fields: SourceField[] { key, name, type, card? }, cover? /* a files field: card image */,
  board? { name, groupBy, options?, direction? } /* the board connecting adds */,
  defaults? /* values for pages a sync creates, e.g. { Status: "To read" } */, needsNet?,
  describe?(settings), homepage?(settings),
  pull?(settings, ctx) → SourceItem[] /* feed */, search?(query, settings, ctx) → SourceItem[] /* lookup */ })
SourceItem { link /* identity, written to Link */, title, values /* by field key; null leaves it */,
  markdown? /* text of a page it creates */, subtitle?, image? /* result lists */ }
SourceContext { getText(url) → { status, contentType, text }, signal? }
sourceContext(app, source, signal?)   // app.net for needsNet sources, else the page's fetch
sourceAvailable(app, source)          // needsNet sources only where app.net exists
LINK_FIELD                             // { key: "Link", type: "url" }
// Engine. Pages match by Link (case and a trailing slash aside). A sync writes only the source's
// fields; the title, text and every other property are the person's after creation. Never deletes.
planSync({ properties, rows, items, fields, defaults? }) → SyncPlan { addProperties, writes, created,
  updated, unchanged }; planFill({ properties, row, item, fields }); resolveFields(properties, fields)
  (a field is the property with its key, else its name in any case); rowsWithoutLink; titleKey;
  normalizeLink
syncFeed(backend, databaseId, source, items, { history?, scope?, label? }) → SyncResult
  // reads first, then one transaction (one undo step; history: false for the sync on opening)
addItems(...) (label "Add from …"), fillRows(backend, databaseId, source, Map<rowId, item>, options)
readRows(backend, databaseId), writePlan(ops, databaseId, plan)
parseFeed(xml) → FeedEntry { get(name), attr(name, attribute), xml }   // RSS and Atom, no DOM
entryLink, firstImage(html), htmlToText(html), decodeXml
```

Tests: `src/sources/*.test.ts`; the engine against a real local backend in @lydie/app
`src/backend/sources.test.ts`.

## Importers (`@lydie/plugin-api/import`, `src/import/index.ts`)

Sources Settings → Import and export offers (the settings plugin draws the list and the dialog).
`ImporterDef` is in the main entry (`ctx.importers.register` takes it); everything else below is
`@lydie/plugin-api/import`, shared code for the built-in importers, not the stable plugin surface.
An importer only reads; writing is `runImport`, so every source writes the same way, in every
kind of workspace (operations reach a folder, this browser's database and a cloud workspace's
replica alike).

```ts
ctx.importers.register(ImporterDef { id, name, description, icon?, order?, accept /* ".zip" */,
  instructions? /* ReactNode: how to get the files out of the source */,
  read(files, { app, onProgress({ done, total, label? }), signal }) → Promise<ImportPlan> })
//   contribution kind "importer"; throw an Error with a message for the person

ImportPlan { rootTitle, pages: ImportPage[] /* parents first */, files: ImportFile[], warnings }
ImportPage { id /* newImportId() */, parentId /* a plan page or null: the root */, title, markdown,
  properties? /* frontmatter, icon, cover */, database?: { titleName?, properties: ImportProperty[],
    templates? /* ids of pages under it that are row templates */,
    definition? /* DefinitionInput: the whole collection as a .base file has it (views and
      settings too), applied as it is in place of the other fields; ids are new ones */ },
  values? /* a row's, by ImportProperty.id; relations hold page ids, files importFileRef */ }
ImportProperty { id, name, type, key?, config? /* relation.databaseId: a plan page;
  a two-way relation is a property on each side, naming the other in relation.reversePropertyId */ }
ImportFile { id, name, contentType, pageId, size, read() }
ImportWarning { message, source? }
importLink(pageId), importDatabaseEmbed(pageId), importFileRef(fileId)   // placeholders in bodies:
//   [[importLink(id)|alias]], ![[importDatabaseEmbed(id)]], ![[importFileRef(id)]]
newImportId()   // version 7 UUID

skipUnattachable(plan, { hosted }) → ImportPlan   // drops files the workspace won't take (shortcuts,
//   programs, scripts; in a cloud workspace also types the core refuses) with one warning naming
//   them; OS files go silently. The import dialog calls it after reading; runImport calls it again
//   (no second warning). The type rules are @lydie/contract's `attachment-types.ts`, re-exported.
runImport(app, plan, { onProgress?({ phase, done, total }), signal? }) → ImportResult
//   { rootId, rootTitle, pages, databases, files, failedFiles, warnings, stopped }
//   phases: pages (all created, no bodies), databases (database.create on every one, then
//   addProperty, or database.setDefinition for a `definition`), bodies (doc.updateBody, placeholders resolved), files (attachments.add), values
//   (database.setValues, a value at a time for a step the database refuses), then the sides of
//   two-way relations are connected. Small transactions, history: false. The root page goes at
//   the top level with a number if its title is taken; attachment names get one too. Links are the
//   page's path from the top ("Notion/Projects/Plan") or its id when the path is not unique or has
//   [ ] | # ^ / (a collection: `![[<id>.base]]`).
//   Titles are cut to 255 characters, property names (the title's too) to 200: an export's are
//   free text, and a name the collection refuses would stop the import.
importTitle, importName, uniqueName, uniqueFileName, linkTargets, resolvePlaceholders   // its pure
//   parts; importName is also for an importer's option names, so values still name their option

importEntries(files, { stripRoot?, keep? }) → ImportEntry[] { path, size, read(), text() }
//   picked files flattened: zips opened (and zips at their top), hidden paths left out (but
//   those matching `keep`)
readBase(text, FromBaseOptions) → Promise<FromBaseResult>   // a .base file as a collection: the
//   contract's `fromBase`, with its YAML parser loaded on first use
openZip(blob) → ZipEntry[] { path, size, modified, blob(), read(), text() }   // one entry
//   inflated at a time, from slices of the file (zip64 aware); ZipError
```

Tests: `src/import/*.test.ts` (zip, placeholders, names, ids); `runImport` against a real local
backend in @lydie/app `src/backend/import.test.ts`; `fromHtml` in @lydie/app
`src/host/editor-facilities.test.ts`.
