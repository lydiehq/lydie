# AGENTS.md - @lydie/desktop

The Electron shell. It implements `@lydie/platform` over one typed IPC contract and loads the web app
(`apps/web`) as its UI, so the same bundle runs in the browser and here. Licence: AGPL-3.0-only.

Stack: Electron 45, electron-vite 6, electron-builder 26, electron-updater 6, @parcel/watcher 2.

## May depend on

`@lydie/app`, `@lydie/platform`, `@lydie/contract`, `@lydie/runtime`, `@lydie/store`, `@lydie/sync`, `@lydie/bridge-fs`, `@lydie/mcp-local` (the embedded
MCP server), `@lydie/agents` (chats with agents). `scripts/check-boundaries.ts` is authoritative and runs in CI.

## Layout

```
src/shared/ipc-contract.ts    THE contract: every invoke channel (zod input + output type) and every main→renderer event
src/shared/bootstrap.ts       per-window bootstrap passed to the preload via additionalArguments; scheme names
src/shared/diagnostics-service.ts  contract of the stand-in "diagnostics" service
src/main/index.ts             entry: single-instance lock, CLI args, protocol, security, windows, deep links
src/main/launch-args.ts       Electron-free: what a command line asks to open (links, folders, switches)
src/main/sign-in-return.ts    Electron-free: the listener on 127.0.0.1 a sign-in in the browser comes back to
src/main/linux-scheme.ts      Electron-free: an AppImage makes itself the lydie:// handler
src/main/keep-running.ts      Electron-free: staying in the tray without windows, and the tray menu
src/main/tray.ts              the tray icon (Windows and Linux)
src/main/spellcheck.ts        Electron-free: the spellchecker's languages on Windows and Linux
src/main/handlers.ts          one ipcMain.handle per contract channel (sender + zod checks in `handle`)
src/main/ipc-validation.ts    Electron-free: parseInput, checkSender, origin policy, external URL check
src/main/services.ts          ServiceRegistry for main-process services (zod-validated)
src/main/vaults.ts            VaultManager (one vault per folder) + backend/vault services routed by window
src/main/slots.ts             Electron-free: ref-counted vaults and hosted workspaces (shared by windows)
src/main/agents.ts            Electron-free: the agents service over the window's vault (chats with agents)
src/main/hosted.ts            Electron-free: HostedManager (session, synced workspaces, account service)
src/main/hosted-lazy.ts       what hosted workspaces load on first use (sync, collab, extractor)
src/main/shortcuts.ts         Electron-free: ShortcutRegistry, global shortcuts and quick capture
src/main/app-lock.ts          Electron-free: the app lock; app-lock-system.ts ties it to the system
src/main/net-get.ts           Electron-free: `net:get-text`, an https GET for feeds
src/main/pdf.ts               `pdf:from-html`: a PDF of an exported page (pdf-options.ts: Electron-free)
src/main/send-to.ts           Electron-free: `send-to:*`, pages handed to shortcuts and programs (run-program.ts runs them)
src/main/export-dialog.ts     where workspace.export saves a folder's zip
src/main/diagnostics-service.ts  the stand-in "diagnostics" service
src/main/windows.ts           WindowManager: one window per scope, bounds, title bar, state events
src/main/downloads.ts         Electron-free: which `will-download` items are the windows' own `downloads:save`
src/main/{security,protocol,asset-path,menus,secrets,state-store,measure}.ts
src/main/updater.ts           electron-updater behind the platform Updater; background checks, install on quit
                              (unsigned macOS builds and .debs only check: `updateMethod`)
src/main/update-feed.ts       Electron-free: which release a build updates from (channel, GitHub Atom feed)
src/main/update-state.ts      Electron-free: the updater's legal transitions (no check during a download)
src/main/trackpad.ts          loads the trackpad addon; converts its scroll events for the page
src/main/clipper*.ts          the web clipper's way to folders (native messaging), see "Web clipper"
native/trackpad.mm            the trackpad addon (Objective-C++, Node-API): scroll phases for swipes
native/clipper-host.c         the web clipper's relay (C, no dependencies), started by browsers
src/main/flatpak.ts           Electron-free: the Flatpak app id when running in a Flatpak sandbox
flatpak/                      the Flatpak (co.lydie.Lydie): manifest, wrapper, desktop entry, metainfo
src/preload/index.ts          builds the desktop Platform from the contract; exposes window.lydiePlatform
src/renderer/diagnostics.*    dev-only page exercising every Platform method (not packaged)
e2e/                          Playwright-on-Electron tests against the built app (bun:test, *.e2e.ts)
```

## Rules

- Every renderer → main call is a channel in `src/shared/ipc-contract.ts` with a zod input schema.
  Register its handler with `handle()` in `handlers.ts`, which checks the sender (known window, top
  frame, trusted origin) and parses the input before your code runs. Never call `ipcMain.handle`
  directly and never use `ipcRenderer.send`/`sendSync` from the preload.
- The preload imports the contract with `import type` only (zod stays out of the sandboxed bundle).
- The page has no file access of its own: a folder window's files are read, written and watched
  by its vault in this process (`@lydie/bridge-fs`, below), reached over services. Only folders
  the user granted (picker, recent list, command line) can be opened (`window:open`).
- Keep `contextIsolation`, `sandbox`, `nodeIntegration: false`, the CSP, the navigation/window.open
  lock and the deny-by-default permission handlers. Allow a permission only with a reason.
- Pages cannot download (`will-download` is cancelled). The one way in is `downloads:save`
  (`platform.downloads`, LYD-380): the URL must be the hosted API's export link
  (`/v1/workspaces/{id}/export.zip`) or a backup's content (`/v1/backups/{id}/content`) on the
  configured API origin (`checkDownloadUrl`); main asks where in a save dialog, starts it with
  `webContents.downloadURL`, and `DownloadTracker.claim` lets that item through (every URL of its
  redirect chain checked again), saves it to the picked file and sends `downloads:progress`.
  No navigation is allowed for it.
- Main-process modules that can run without Electron stay Electron-free so they are unit-tested.

## Adding a main-process service (database, file bridge, MCP server)

1. Declare its contract with `defineService<Contract>("name")` where both sides can import it (a
   client package, or `src/shared` for desktop-only services).
2. Implement it in the main process and register it in `src/main/index.ts`:
   `services.register(definition, { requests: { m: { input: zodSchema, handle } }, streams: { s: { params: zodSchema, subscribe } } })`.
3. The UI calls it with `serviceClient(platform.services, definition)`. No new IPC channel is needed:
   requests and stream events travel over `services:request`, `services:subscribe`,
   `services:unsubscribe` and the `services:event` event. Subscriptions are released when the page
   reloads or the window closes.

## The data layer (local-folder windows)

- A window whose scope is a local folder gets that folder's vault (`openVault` from
  `@lydie/bridge-fs`): database, runtime and file bridge, in this process. One vault per folder,
  shared by all its windows (ref-counted by window id), opened when the window is created (indexing
  starts while the page loads) and closed when the last window on it closes, or on quit
  (`will-quit` waits for queued file writes).
- A folder opened again while its vault is closing gets a new vault once the close finished, never
  a second one beside it. A vault that failed to open is dropped, so the next request tries again.
  Once quitting began (`will-quit`), no window or vault opens, and a second quit waits for the first.
- The index parses Markdown on worker threads: `VaultManager`'s `extractWorker` starts the
  bundle's build of `@lydie/bridge-fs/extract-worker` (`?modulePath` in `index.ts`, built into
  `out/main/chunks/extract-worker-*.js`). Without it, extraction runs in the main process.
- Windows are served as soon as the database is open (`VaultManager.acquireServing`), while the
  folder is still being indexed: reads are answered from the database, writes (mutations,
  transactions, undo/redo, attachments) wait for the index. `acquire` resolves once indexed (the
  hand-off source, `onOpened`). When indexing failed, writes and `acquire` fail ("unavailable")
  instead of comparing with half of the folder; a folder indexed but not watched takes writes.
- The database is `userData/workspaces/<hash of the folder path>.sqlite`; nothing is written into
  the folder except `.lydie/`, and, the first time an empty folder is opened, the Getting started
  page (`openVault({ gettingStarted: true })`; its id goes to the backend's `info.welcomeDocId`).
- Two services, routed to the calling window's vault: `backendService` ("lydie-backend",
  `@lydie/app/backend`, `serveBackend(createLocalBackend(vault))`) and `vaultService` ("lydie-vault",
  `@lydie/bridge-fs/service`: status, rescan, open-document sessions with external-edit steps,
  conflicts, the MCP toggle). Every request has a zod schema in `vaults.ts`; `satisfies` makes a
  method added to either contract fail the type check until it has one.
- The MCP server of a vault is off until `mcpSetEnabled({ enabled: true })`; its token is in
  `userData/mcp/`. `@lydie/mcp-local`, with the MCP SDK and its HTTP server, is a chunk of its
  own that `index.ts` imports when the first folder opens: its index exports the server too, so a
  static import would put the SDK in the entry.
- The preload wraps the bridged platform in the page's world (`contextBridge.executeInMainWorld`) so
  `windows.state()` and `updater.state()` keep their identity: contextBridge clones every return
  value, which made `useSyncExternalStore` loop (React #185).

## Chats with agents (src/main/agents.ts)

- The agents service ("lydie-agents", `@lydie/agents/service`) in folder windows: the chats
  (`chats`, `create`, `rename`, `remove`, `messages`), a turn (`send`, `cancel`, `permit`),
  `agents`, `installed`, and the `chats`, `chat` and `messages` streams, routed to the calling
  window's vault (`chatHost`). The manager (`@lydie/agents`) is made with the first request, so
  nothing of it is evaluated at start. A window on a cloud workspace has no chats yet.
- A chat is not a page. A folder's chats are JSON files in `userData/chats/<hash of the folder's
canonical path>/` (`chatsDirectory`, mode 0600): on this device, not in the folder (`.lydie/` is meant to
  be synced), its database or its sync.
- Each chat's agent is a child process, started in `userData/agents/<chat id>/` (empty: the agent
  reaches the notes through MCP, not as files) with the login shell's PATH (macOS and Linux;
  Windows uses the app's own environment, which has the user's PATH). Agents stop when their
  vault closes (`VaultManager`'s `onClose`), which the quit path waits for, and after 15 minutes
  with nothing to do; stopping one stops everything it started.
- Windows: npm-installed agents (`npx`, `claude`, `codex`) are `.cmd` shims. `@lydie/agents`
  finds the command with PATH and PATHEXT and runs a shim through `cmd.exe` with escaped
  arguments, without a console window; nothing found is "not installed"
  (`packages/agents/AGENTS.md`, "Starting an agent's process").
- Each chat gets an MCP server of its own on 127.0.0.1 (`startHttpMcp`, a free port) with a token
  made for it and kept in memory, closed with the agent. The folder's MCP toggle and its token file
  are not touched. The server's sessions are the chat's history sessions.
- `chatHost.changes` passes on the vault's events that carry a session (`workspaceChange`):
  pages created, edited and moved to the trash by an agent, which a chat keeps when the session
  is one of its own. A created page whose parent is a collection carries `rowOf` (looked up with
  `database.get`), so a chat counts it on the collection.
- What agents last said they offer (their models) is `userData/agents/options.json`
  (`optionsCache`), so a model can be picked before an agent has started.
- No API keys: an agent runs on the sign-in it has in a terminal.
- `LYDIE_AGENTS` (unpackaged only): a JSON list of agents instead of the built-in ones; the tests
  use a scripted agent.

## Hosted windows (src/main/hosted.ts)

- Windows open from the stored session (`session.load()`): the token and user read from the
  keychain decide the scope at once, and the server's check (`session.check()`, in the
  background, at most 10 s) can then move the session to expired, which the renderer follows on the `state`
  stream. A folder window's scope waits for nothing. The sync engine, collab, Yjs and the Markdown
  extractor are `src/main/hosted-lazy.ts`, imported when a hosted workspace opens or the hand-off
  runs, so the main process does not evaluate them before its first window. With the file bridge
  and the MCP SDK also loaded on first use, `out/main/index.js` went from 1,286 KB to 537 KB
  (Nov 2026); 526 KB in Dec 2026, after a static import had brought the SDK back (760 KB). The entry imports nothing from node_modules but `electron`: the database driver
  (`@lydie/store/node`: PowerSync with undici, better-sqlite3's addon) loads with the first
  folder (`vaults.ts`) or hosted workspace (`hosted-lazy.ts`), `@parcel/watcher` with the first
  folder's watch (`@lydie/bridge-fs`). Before that, those were about 230 files read before the entry ran;
  in the packaged app the main script now starts about 30 ms sooner with a folder (whose first
  row then appears about as soon as before: the driver loads while the page does) and about
  120 ms sooner on the start screen, whose first paint comes about 120 ms sooner too.
- `HostedManager` holds the session (token in `SecretStore`, i.e. the OS keychain), decides each
  window's scope once (a folder window shows its folder; one without opens the remembered hosted
  workspace when signed in, else the web app shows a start screen), and opens one synced database
  (`userData/hosted/`), runtime and sync engine per hosted workspace, served over the backend
  service. The account service (`@lydie/sync`'s `accountService`) answers the renderer: sign-in,
  workspaces, hosted API requests, collab tokens, sync status. Collab runs in the renderer.
- Hosted HTTP from main goes through `nodeFetch` (node:http): Electron's `fetch` adds `Sec-Fetch-*`
  headers, which make Better Auth take the request for a browser's. The session's requests go
  through `asDesktopApp`, which sends `Origin: lydie://` (`APP_ORIGIN`, the deep-link scheme, the
  way Better Auth's Electron client names a native app; the core trusts it for sign-in and two-step
  verification) and the `Lydie-Desktop` User-Agent (the device name in the sessions list).
- Sign in with Google: the app opens the system browser and listens on `127.0.0.1`, on a port
  the system picks, until that attempt ends (`sign-in-return.ts`, RFC 8252 7.3). The core sends
  the browser there with a one-time token and the attempt's random state; the listener answers
  with a page saying how it went, and the window comes forward. Nothing depends on the system
  knowing the `lydie://` scheme, which a bare AppImage, a sandboxed browser or a dismissed "open
  this link?" prompt break without the app noticing. Not a server-side hand-over the app polls
  for: a sign-in link someone was sent would then sign the sender's app in. The deep link is used
  only when listening fails.
- `LYDIE_API_URL` overrides the API origin (default: https://api.lydie.co in packaged builds,
  http://localhost:4100 in development).

## Commands

```bash
bun run dev               # web dev server (reused if already on :3000) + electron-vite dev; app window
bun run dev:diagnostics   # same, but opens the diagnostic page (also: Developer → Platform Diagnostics)
bun run build             # builds apps/web and the trackpad addon, then main/preload/diagnostics into out/
bun run build:native      # the trackpad addon (macOS; native/build/trackpad.node) and the clipper
                          # relay (native/build/clipper-host/<platform>-<arch>/)
bun run package           # dmg+zip (mac arm64/x64), nsis (win), AppImage (linux) into dist/
bun run package:dir       # unpacked app for the current platform only
bun run test              # unit tests, bun test ./src (src/**/*.test.ts)
bun run test:e2e          # trackpad addon + electron-vite build, then bun test ./e2e/*.e2e.ts (playwright-core _electron)
                          # smoke.e2e.ts: the platform API from the diagnostic page: isolation, file
                          #   access confined to the folder, IPC, windows
                          # vault.e2e.ts: operations → files, disk → live queries, renames keep ids, MCP
                          # The script first builds apps/web/.e2e/desktop (`build:e2e:desktop`), the
                          # web build the UI tests load (never the stale apps/web/dist):
                          # restore.e2e.ts: a plain launch reopens the last folder; a deleted one
                          #   falls back to the start screen, which lists and forgets it; the
                          #   workspace menu switches folders in place
                          # ui.e2e.ts: the real UI on a folder, served over the app scheme
                          #   (LYDIE_WEB_DIST); typing, outside writes, folder link settings
                          # optimistic.e2e.ts: input → next paint for rename/move/cell edit in the
                          #   real window, quick-capture rebinding (LYDIE_WEB_URL)
                          # swipe.e2e.ts: two-finger swipes through the trackpad addon (macOS)
                          # second-instance.e2e.ts: Lydie started again opens a folder path,
                          #   a new window (--new-window), or nothing
                          # keep-running.e2e.ts: staying in the tray (Windows and Linux)
                          # clipper.e2e.ts: a test extension in Playwright's Chromium reaches the
                          #   app through the real relay (LYDIE_CLIPPER_HOSTS, LYDIE_CLIPPER): folders listed, a
                          #   clip in the folder's Inbox; with the app closed, the cached folders,
                          #   the relay starting the app, the clip, and that app quitting idle
                          #   (macOS and Linux; needs `bunx playwright install chromium`)
                          # chat.e2e.ts: the home page's box, a message to a scripted agent (LYDIE_AGENTS),
                          #   the chat in the sidebar and not among the notes, a page the agent
                          #   writes opening beside the chat (through the chat's MCP server), a
                          #   permission answered, the model picked, the chat docked in the corner,
                          #   still there after a restart, saved as a page, deleted
bun run dist:mac          # unsigned (ad-hoc) arm64 Lydie.app in dist/mac-arm64/, no dmg/zip
bun scripts/check-release.ts [--arch arm64,x64] [--signed]   # checks dist/ after packaging and
                          # copies the release files to dist/release/ (used by the release workflow)
bun scripts/win-channel-file.ts [--arch x64,arm64]   # alpha.yml and the blockmaps from the Windows
                          # installers in dist/ as they are (after signing; RELEASING.md)
bun run measure           # S6 baseline against dist/mac-<arch>/Lydie.app (run package:dir first):
                          # first paint, workspace ready (`lydie:ready`), first sidebar row, memory;
                          # each run opens a new folder of 20 notes (--start-screen: no folder)
bun run check:core        # signs in to the hosted API as the packaged app does (LYDIE_API_URL, default
                          # https://api.lydie.co) and asks it to send a Google sign-in back to
                          # where the app listens; fails when the core refuses either. The
                          # release workflow's `core` job, before the draft release
bun run typecheck
```

Dev ports: web 3000, diagnostic page 5184. Command-line switches: `--open-folder=<path>`,
`--diagnostics` (unpackaged only), `--new-window` (the Windows jump list's task), `--clipper`
(started by the web clipper's relay: no window), a plain folder
path or `file://` URI (what Explorer's "Open with" and Linux file managers pass; only existing
directories), `lydie://…` links (packaged builds only, where the scheme is registered):
`lydie://auth/callback` is where a Google sign-in returns when the app could not listen, taken by
`HostedManager.takeSignInLink`; any other link only brings Lydie forward, as a plain second start
does. macOS delivers links and folders
in `open-url`/`open-file`; Windows and Linux put them on the command line, at launch and in the
`second-instance` event's argv (with its working directory), both parsed by `main/launch-args.ts`
(Electron-free: Chromium's switches are skipped wherever they are, `--` ends them, an unpackaged
run's first argument is the app path). On Windows the scheme is registered as `Lydie.exe -- "%1"`,
so a link can never pass a Chromium switch. A second start with nothing to open brings the last
window forward. Windows' AppUserModelID is `co.lydie.app` (electron-builder's appId;
`co.lydie.app.dev` unpackaged), Linux's desktop file name `lydie.desktop` (`co.lydie.Lydie.desktop`
in the Flatpak). Environment: `LYDIE_BACKGROUND` (unpackaged only: no Dock icon,
windows shown inactive and never focused, no background throttling, and Chromium's
`disable-backgrounding-occluded-windows` and `disable-renderer-backgrounding`, without which a
covered window gets no frames and closing dialogs never finish; the e2e launches set it through
`e2e/env.ts`, `LYDIE_E2E_FOREGROUND=1` turns it off to watch a run), `LYDIE_USER_DATA` (profile
directory; dev uses "Lydie Dev"), `LYDIE_AGENTS` (unpackaged only: the agents chats offer, as JSON), `LYDIE_WEB_URL` (dev UI URL, unpackaged only), `LYDIE_WEB_DIST` (another web build served over
the app scheme, unpackaged only; e2e), `LYDIE_MEASURE*`,
`LYDIE_DISABLE_UPDATER`, `LYDIE_MEASURE_UPDATE`, `LYDIE_CLIPPER_EXTENSION_IDS` (more Chrome
extension ids the relay serves, comma-separated: an unpacked clipper), and unpackaged only
`LYDIE_CLIPPER_HOSTS` (NativeMessagingHosts folders to register in instead of the browsers'),
`LYDIE_CLIPPER` (`1`: the clipper without a Lydie admin signed in) and `LYDIE_CLIPPER_IDLE_MS`; at package time `LYDIE_UPDATE_REPO` (owner/repo of the GitHub
releases feed, default `GITHUB_REPOSITORY`, then lydiehq/lydie; `none` for no feed),
`LYDIE_UPDATE_URL` (a generic feed instead), and the signing variables in `electron-builder.config.ts`.

## Title bar

- macOS: `titleBarStyle: "hiddenInset"`, the traffic lights over the top left (`TitleBar` style
  `hidden-inset`, 44 px, `insetLeft` 80, 0 in full screen).
- Windows and Linux: `titleBarStyle: "hidden"` with `titleBarOverlay` (Window Controls Overlay):
  the tab row is the title bar and the system draws minimise, maximise and close over its right
  end (style `overlay`, 40 px, as tall as the tab row). Main sends a fixed `insetRight` (138 px,
  Windows' three buttons); the preload replaces it with the width measured from
  `navigator.windowControlsOverlay` (and its `geometrychange`), so scale, zoom and Linux's own
  buttons are right. 0 in full screen.
- The overlay's colours are the canvas behind the tab row and a symbol colour per theme
  (`overlayStyle` in `windows.ts`, mirroring `--color-canvas`). They follow `nativeTheme`, which
  the app's theme sets over `app:set-color-scheme`; `nativeTheme`'s `updated` restyles every
  window, so a theme change (or the system's, with "System") needs no channel of its own.
- The bootstrap's `customTitleBar` is decided per window here, not in `index.ts`.
- Drag regions are the app's (`dragStyle`/`noDragStyle` in `@lydie/app`'s `title-bar.ts`; the
  start screen has a strip of its own). Double-clicking empty title bar maximises (Windows, and
  Linux window managers that honour it).
- `LYDIE_NATIVE_TITLE_BAR=1` keeps the system's frame on Windows and Linux, for desktops where the
  overlay does not work (some Wayland compositors) or for people who prefer it.
- Wayland (most Linux desktops): a hidden window may never paint, depending on the graphics driver,
  and then `ready-to-show` never comes (electron/electron#48859), so on Linux a window also shows
  once its page has loaded. An app cannot raise its own window either: `bringToFront` (index.ts)
  hides and shows it again, which GNOME does put in front.
- Scrollbars: the desktop sets `data-os` on `<html>` (`apps/web/public/theme.js`), and
  `apps/web/src/index.css` makes them thin and theme-coloured on Windows and Linux only.

## Global shortcuts, menu actions and routes

- `main/shortcuts.ts` (`ShortcutRegistry`, no Electron import) holds the one system-wide
  shortcut, quick capture. Its accelerator
  is stored in `state.json` (`quickCapture`, null = off) and registered at startup. Pressing it
  (or File → Quick Capture, or the tray's item) does nothing in a packaged app unless a Lydie
  admin is signed in (quick capture is an `adminOnly` plugin). For an admin it shows the capture panel (below) when the app
  window focused last has a workspace open. Otherwise (no window, the start screen, a locked
  app) it focuses that window, or reopens the last workspace (below), then sends
  "quick-capture.open". macOS keeps running with no window open, so quick capture works then too;
  Windows and Linux quit when the last window closes (`window-all-closed`) unless the app stays in
  the tray (below), so there it works while a window or the tray icon is there.
- The capture panel (`WindowKind` "capture" in `main/windows.ts`): a frameless, always-on-top
  window, 560 px wide, on the same scope as the app window (so the same vault or hosted
  workspace), one per scope, made on first use and then hidden and shown. On macOS it is an
  `NSPanel` (`type: "panel"`): it takes the keyboard without bringing Lydie's windows forward,
  and shows over full-screen apps. Its bootstrap has `panel: true`, so the page gets
  `platform.panel` and renders only the capture box (`PanelApp` in `@lydie/app`).
  - It appears centred on the display the pointer is on, and only once its page has said how
    tall the box is (`panel:set-height`, which also resizes it), so it never shows empty.
  - It hides on blur, on a second press of the shortcut and when the page closes it
    (`window:close` hides a panel). The page stays loaded, so the next press is instant.
  - "Send and open" is `panel:open-in-app`: the app window on that scope comes forward and
    gets the menu action `openAction(path)`.
  - Each time it is asked for, main reads the clipboard's text: what differs from the last
    reading is that panel's `copied` (`panel:copied`), which the box offers once. Nothing is
    read at other times. `LYDIE_CLIPBOARD` (unpackaged only) names a file that stands in for
    the clipboard, so tests leave the real one alone.
  - It never saves bounds, is never the "last focused" window, and is destroyed with the last
    app window on its scope (it would otherwise keep the vault open).
  - Not checked by a test: focus and blur. The e2e launches show windows inactive
    (`e2e/capture-panel.e2e.ts` covers the rest).
- The default menu (`defaultMenu` in `main/menus.ts`) leaves Mod+key combinations to the page
  where the app uses them as Notion does: its View menu has zoom and full screen but no Reload
  (Mod+R fills right in a database table); Reload is in the Developer menu on Mod+Shift+R.
  The same menu on every system: macOS's is the application menu; on Windows and Linux each
  window has it (`applyWindowMenu`, `win.setMenu`) for its accelerators, with the menu bar hidden
  and not brought back by Alt (the page draws its own title bar). Electron's default
  menu (Reload on Ctrl+R) is never used: `Menu.setApplicationMenu` runs before the first window.
  The View menu's Mod+=, Mod+- and Mod+0 change the documents' text size: they send the settings
  plugin's `settings.textBigger`, `settings.textSmaller` and `settings.textReset` as menu actions
  to the focused app window. Zooming the whole window is on Mod+Alt+= / -; its "Actual Size" has
  no shortcut (Mod+Alt+0 is the editor's "Turn into text"). Each "=" has a hidden "Plus" twin,
  which needs Shift on most layouts.
  Its File menu sends the export plugin's `export.export` (Mod+Shift+E) and `export.print` to the
  focused app window.
  Its Help menu sends the feedback plugin's commands (`feedback.bug`, `feedback.idea`,
  `feedback.email`) as menu actions to the last focused app window, reopening the last workspace
  when there is none, as quick capture does.
- "New Window" is on the Dock icon's menu (macOS) and in the taskbar's jump list (Windows,
  `app.setUserTasks`), which starts Lydie again with `--new-window`.
- Editable fields get a context menu (`attachEditContextMenu`) with spelling suggestions, "Add
  to Dictionary" and the edit roles, on every system. Spellchecking is macOS's own there; on
  Windows and Linux it is Hunspell, set at start to the system's preferred languages that have a
  dictionary (`main/spellcheck.ts`, at most three). Chromium downloads each dictionary from
  Google's CDN the first time a language is used (a network call; no text is sent);
  `session.setSpellCheckerDictionaryDownloadURL` would change where from.
- Swipes: Chromium drops scroll phases before the page sees a wheel event, so two-finger swipes
  come from the trackpad addon (`native/trackpad.mm`, loaded by `main/trackpad.ts`, as Linear's
  desktop app does). An AppKit local monitor per app window reports every scroll that has a phase,
  unconsumed; the main process converts it to the page's CSS pixels and wheel-style deltas and
  sends it on `trackpad:scroll` (`platform.trackpad`), and the page decides. Each event carries
  `NSEvent.isSwipeTrackingFromScrollEventsEnabled` ("Swipe between pages"), so the system setting
  applies at once. `scripts/build-native.ts` compiles it with `xcrun clang++` into a universal
  `native/build/trackpad.node` (gitignored; `node-api-headers` for the headers): `build`,
  `build:shell` and `test:e2e` run it and fail without Xcode's tools; `dev` runs it with
  `--optional` and starts without swipes. Packaged, it is unpacked from the asar. Its `simulate`
  posts trackpad-like events into AppKit for `e2e/swipe.e2e.ts`. Three-finger swipes arrive as
  the window's `swipe` event and are delivered as the menu actions `core.back` ("left") /
  `core.forward` ("right").

## Web clipper: saving to folders (LYD-538)

The clipper extension (`apps/clipper`) saves to folders through the app over native messaging; the
protocol is `@lydie/contract`'s clipper-native.ts. Alpha, for Lydie admins only (`clipper-gate.ts`):
the socket and the browsers' manifests are there while the signed-in account has the server's
`admin` flag, and are removed when it does not or signs out. Quitting leaves the manifests. Never on
in a Flatpak or a packaged run with `LYDIE_USER_DATA`; unpackaged runs only with
`LYDIE_CLIPPER_HOSTS`, so development and CI never touch a browser profile, and there
`LYDIE_CLIPPER=1` turns it on without an account (tests).

- **The relay** (`native/clipper-host.c`) is what browsers start. The app's fuses turn off
  `runAsNode`, and Electron itself would take a second or more and a Dock icon per popup, so it
  is a C program of a few hundred lines that passes bytes between the browser's stdio and the
  app's socket without parsing them; protocol changes never touch it. `scripts/build-native.ts`
  builds it (macOS universal with Xcode's clang; Linux with `cc`, and `aarch64-linux-gnu-gcc` for
  arm64 on x64; Windows with clang) and fails when an arch in `LYDIE_RELAY_ARCHS` cannot be built;
  it is packaged as `resources/clipper-host/`, and `check-release.ts` fails a package without it.
- **Where it lives** (`clipper-setup.ts`): when it is turned on, the app copies it to
  `userData/clipper/` (when it differs) and writes `host.conf` next to it: the socket, a secret,
  how to start the app, the cached folder list. The browsers' manifests point at that copy, so
  moving or updating the app, running it translocated or as an AppImage never leaves them
  dangling.
- **Registration** (`clipper-hosts.ts`, after the first window, best effort; `unregisterHosts` takes
  back only what names this profile's relay): a manifest
  `co.lydie.clipper.json` in the `NativeMessagingHosts` folder of each browser whose profile folder
  exists (Chrome and its channels, Chrome for Testing, Chromium, Edge, Brave, Arc, Vivaldi; Firefox
  with `allowed_extensions`), on Windows an HKCU key per vendor set with `reg.exe`, pointing at a
  manifest in `userData/clipper/`. Written only when different. `allowed_origins` lists
  `CLIPPER_EXTENSION_IDS` (contract) plus `LYDIE_CLIPPER_EXTENSION_IDS`; no Chrome id means no
  Chromium manifest.
- **The socket** (`clipper-server.ts`): `userData/clipper/app.sock` (0600, folder 0700), or in a
  0700 folder of its own in `XDG_RUNTIME_DIR`/the temp folder when that path is too long for a
  socket address; app and relay both refuse a folder that is another user's or open to others. On
  Windows a named pipe named after the profile. A connection's first message must carry the secret and an
  allowed extension (Chrome's origin argument, Firefox's add-on id), else it is dropped; messages
  are capped at 24 MB (an image of up to 15 MB, in base64) and parsed with the contract's schemas.
  Only `hello`, `destinations`, `upload`, `capture` and `show`: nothing reads notes.
- **Folders** (`clipper-app.ts`): those open in windows, then the recent list (still on disk);
  ids are hashes of the path, so the extension can name nothing else. A clip runs `inbox.capture`
  on the folder's vault from `VaultManager` (held as `clipper:<folder>` for two minutes after),
  as `agent(app "web-clipper")`, which the activity log shows as "Web Clipper"; the answer's
  `inbox` names where it landed (the inbox, or the collection that takes its type). A clip's images
  come first, one `upload` each (an image type, checked against its SHA-256), into the vault's
  `Blob` (staged until the capture's `attachments` names them); a capture naming bytes that are not
  there is refused. While the app lock is on, no folders are listed and nothing is stored.
- **Lydie not running**: the relay answers with `userData/clipper/destinations.json` (the list
  the app last wrote; nothing while locked), and starts the app only when the extension saves to
  one (`open -g -j` on macOS; the executable or AppImage, detached and out of the browser's job,
  elsewhere) with `--clipper`, then waits up to 20 s for the socket. The app opens no window and
  has no Dock icon; it quits a minute after the last relay left unless a window was opened (or
  the tray icon is on). A second start with `--clipper` is ignored.
- **Safety of the files**: only this process writes a folder (the same vault the windows use),
  never a second one: two file bridges on one folder would fight over `.lydie/`.

## Staying in the tray (Windows and Linux, LYD-495)

`state.json`'s `keepRunning` (Settings → General → Desktop app, `platform.keepRunning`, off by
default) over `app:keep-running` / `app:set-keep-running`. `main/keep-running.ts` (Electron-free)
decides: the tray icon shows while it is on, and only while the icon exists does the app outlive
its last window, so there is never a process without a sign of it. An icon that cannot be made
counts as off, and turning it off with no window open quits. `main/tray.ts` makes the icon and its
menu (Open Lydie, New window, Quick capture, Quit Lydie) from the functions the menus, the shortcut
and `second-instance` use. With no window, a second launch or a deep link reopens the last workspace.

- Linux: Electron reports no failure where nothing shows tray icons (GNOME without an extension).
  Looking for a StatusNotifierWatcher would not settle it: Electron falls back to X11's tray, and
  registers again when a watcher appears. So the setting's description says it (`trayCertain`).
- The icons are `build/tray/`, imported with `?asset`, which copies them into `out/main/chunks` and
  so into the package. They are `build/icon.png` without its margin (`sips -c 832 832`, then
  `sips -z <n> <n>`): `tray.png` 24 px and `tray-large.png` 48 px for Linux, and `tray.ico` with
  16, 20, 24, 32, 40 and 48 px for Windows, which picks one by the display's scale.

## App lock (LYD-383)

`main/app-lock.ts` (Electron-free): a PIN or password, scrypt-hashed with a salt in
`userData/app-lock.json` (mode 600), whether Touch ID unlocks it, and the idle time. Locked from
the start of every run once set up, on `lock()` ("Lock now", the `core.lockApp` command), when the
screen locks or the computer sleeps, and after the idle time without system input
(`main/app-lock-system.ts`: `powerMonitor`, `systemPreferences.promptTouchID`). Five wrong tries,
then each waits, doubling from 30 s to 15 min. Changing or removing it needs the current secret;
nothing changes while locked. Channels `app-lock:*`, state broadcast on the `app-lock:state` event,
`platform.appLock`. The lock screen is `apps/web/src/AppLock.tsx`: the gate waits for the state
before rendering the app, so a locked window never paints notes (the workspace opens meanwhile:
only rendering waits); a lock that comes later covers
the window and makes the rest of `<body>` inert and swallows keys. A forgotten lock is removed by
deleting the file with the app closed (the lock screen says where): it locks the app, it does not
encrypt the notes.

## Privacy mode (LYD-382)

`state.json`'s `blockScreenCapture` (Settings → General → Privacy, `platform.screenCapture`):
`BrowserWindow.setContentProtection` on every window, at creation and when it changes
(`WindowManager.setContentProtection`), over `privacy:screen-capture` /
`privacy:set-screen-capture`. Lydie's windows then show blank in screenshots, recordings, screen
sharing and window previews on macOS and Windows; Linux has no such thing (`supported: false`).
Lydie never puts a document's title in the window title (it is the folder's name or "Lydie"), so
there is nothing to hide there.

## Fetching for the page (`platform.net`)

`net:get-text` (`main/net-get.ts`, unit-tested with a fake fetch and DNS): an https GET from the
main process for feeds that send no CORS headers (the connectors plugin's Letterboxd and RSS). It
refuses anything but https, local names, and addresses on this computer or the local network: the
URL, every address the name resolves to, and every redirect (followed by hand, at most 5). 15 s
timeout, 5 MB cap while reading, no cookies (`credentials: "omit"`). The renderer's CSP already
allows https for its own fetches.

## PDFs of pages (`platform.pdf`)

`pdf:from-html` (`main/pdf.ts`): the export plugin's HTML of a page, laid out by `printToPDF` in a
hidden window that runs no scripts, in a session of its own that keeps nothing and loads only the
file itself, inline data and https images. The HTML goes through a temporary file (a `data:` URL
is too short for a page with pictures), removed afterwards. Paper, margins (millimetres, given to
Chromium in inches: `pdf-options.ts`, tested) and page numbers are options. `ui.e2e.ts` exports a
note through the dialog and reads the file.

## Sending pages to shortcuts and programs (`platform.sendTo`)

`main/send-to.ts` (unit-tested with fake dialogs and a fake process) is the only place the app
runs something for a page, so the rules are in the main process, not the page:

- A target (a shortcut by name on macOS, or a program with arguments) is kept in `state.json`
  only after the person agreed in a system message box that shows what will run. A program is
  the file they picked in the system's open dialog: `send-to:add` takes no path.
- `send-to:run` names a saved target by id. The page's files (JSON, PDF, Markdown) are written to
  a folder of the run's own under the app's temporary folder, names cleaned so none leaves it,
  and swept an hour later at the next run (what was started may still be reading them).
- Programs start with `execFile`, never a shell, with a two-minute limit (`run-program.ts`); a
  shortcut is `/usr/bin/shortcuts run <name> --input-path <file>…`. `{json}`, `{pdf}` and
  `{markdown}` in a program's arguments become the files' paths (`commandArgs`).
- Targets are this device's: nothing in a workspace or a synced setting can add or change one.

`ui.e2e.ts` adds a program in Settings (dialogs stubbed in the main process) and reads what it
received.

## Reopening the last workspace

- Focusing an app window records its workspace in `state.json` (`lastWorkspace`: a folder id, or
  `synced` once a hosted window's page has loaded).
- A launch without `--open-folder`, a Dock click with no windows, and quick capture reopen it
  (`StateStore.folderToRestore`). `synced` opens a window without a folder, and the remembered hosted
  workspace (`account.json`) decides. A folder that cannot be opened falls back to the start screen
  without an error dialog. Profiles from before `lastWorkspace` reopen the newest recent folder
  unless a synced workspace is preferred.
- The start screen (`apps/web/src/DesktopStart.tsx`) asks "Where do your notes live?" with two
  tiles: a folder on this computer (opens the folder picker) and Lydie Cloud (a dialog to sign in,
  with Google or email and password, or when signed in the account's cloud workspaces). Under them
  the recent folders and, when signed in, the cloud workspaces; "Remove from the list" calls
  `folders.forget`.
- The sidebar's workspace menu lists the same (`desktopAccount` in `apps/web/src/desktop.ts`:
  `localWorkspaces` are the recent folders). Switching replaces the window: a folder opens with
  `windows.open({ replace: true })`, a synced workspace opens in a new window and the folder window
  closes.
- Menu actions go through `WindowManager.deliverAction`. A page that has no listener yet (still
  loading) gets them when its first `menus.onAction` listener asks (`menu:take-pending`).
- `window:open` takes `route`, a JSON object of at most 16 KB, passed through the window bootstrap.
  The new window is offset from its sibling.

## Packaging notes

- Bundle id `co.lydie.app`, icon `build/icon.icns` (generated with `build/icon.png`; unpackaged runs
  set a blue Dock icon, `build/icon-dev.png`, to tell them from the installed app), `lydie://` registered, folders open
  with "Open With" (CFBundleDocumentTypes `public.folder`, handled by `open-file`).
- Windows: NSIS, one installer per arch (`buildUniversalInstaller: false`), per user, icon made
  from `build/icon.png`; `build/installer.nsh` adds "Open in Lydie" (`--open-folder="%V"`) to
  folders and folder backgrounds in Explorer, removed on uninstall.
- Linux: AppImage and .deb. The binary is `lydie` (`executableName`) and the desktop entry
  `lydie.desktop` (`extraMetadata.desktopName` + `syncDesktopName`): Electron takes the app id
  (Wayland app_id, X11 WM_CLASS) from desktopName, so `StartupWMClass=lydie` matches the
  windows. Category Office, `x-scheme-handler/lydie` from `protocols`, hicolor icons from
  `build/icons/` (sizes of `build/icon.png`, see the config), and a "New Window" action
  (`--new-window`). The AppImage uses electron-builder's static runtime (`toolsets.appimage`):
  it needs no libfuse2, and its `AppRun` adds `--no-sandbox` only where Chromium's sandbox cannot
  work (an AppImage cannot carry the setuid helper). Nothing installs an AppImage's desktop
  entry, so at every start it writes `~/.local/share/applications/lydie-url-handler.desktop`
  (hidden, `Exec` this AppImage's path from `$APPIMAGE`) and makes it the `lydie://` handler with
  `xdg-mime` (`linux-scheme.ts`); the smoke test checks it. A path with a `%` is left alone: GLib
  cannot start one. The .deb installs to
  `/opt/Lydie` with electron-builder's AppArmor profile (Ubuntu 24.04 restricts the user
  namespaces Chromium's sandbox needs).
- Flatpak (`flatpak/`, app id `co.lydie.Lydie`; not on Flathub yet, where the manifest would live
  in the `flathub/co.lydie.Lydie` repository): repackages the release's .deb on
  `org.electronjs.Electron2.BaseApp`, started through `zypak-wrapper` (`lydie.sh`; the setuid
  `chrome-sandbox` is removed), with git built in for git version history. It sees the home
  folder (`--filesystem=home`): a folder picked through the portal would be a
  `/run/user/…/doc` path that gets no file events. In the sandbox (`flatpak.ts`: `/.flatpak-info`)
  the desktop name is `<app id>.desktop`, `lydie://` comes from the exported desktop entry rather
  than `setAsDefaultProtocolClient`, and the updater does not check (`updateMethod`: `none`).
  `x-checker-data` follows new GitHub releases. Build and lint it with `flatpak-builder` and
  `flatpak-builder-lint` (`org.flatpak.Builder`) on Linux. Agents installed on the host are
  outside the sandbox.
- asar is on. `@powersync/**`, `comlink`, `better-sqlite3`, `@parcel/watcher*` and `*.node` are in
  `asarUnpack`; PowerSync's worker and extension paths come from its module URL, so `VaultManager`
  opens stores with `store: { workerUrl: unpackedAsar }` (`@lydie/store/node`), which maps
  `app.asar` to `app.asar.unpacked` (in file URLs, and in paths with either separator). Fuses
  `onlyLoadAppFromAsar` and `enableEmbeddedAsarIntegrityValidation` are on. better-sqlite3 (N-API prebuild) and @parcel/watcher
  load in Electron 45 without a rebuild (`npmRebuild: false`).
- Only native code stays a package in node_modules (`scripts/runtime-dependencies.ts`:
  `@parcel/watcher`, `@powersync/node`, `better-sqlite3`). Every other dependency
  (electron-updater with js-yaml, fs-extra, semver, …) is bundled into `out/main`, and `files`
  leaves out the packages only they need, plus `node-addon-api` (build-only), the sources and docs
  of the packages that stay and better-sqlite3's `deps/src/docs/node_modules`. A new dependency
  is bundled unless it is added to `EXTERNAL_DEPENDENCIES`.
- The web build is copied without what only the browser loads: the wa-sqlite builds and OPFS file
  systems (the desktop's databases are in main), `sw.js` and KaTeX's woff/ttf fallbacks.
- Size: `scripts/after-pack.ts` removes other platforms' and arches' binaries from
  `app.asar.unpacked` (better-sqlite3 prebuilds, PowerSync's `.dylib`/`.so`/`.dll`, the
  `@parcel/watcher-<os>-<arch>` packages; Linux keeps glibc and musl builds); `check-release.ts`
  checks what is left. Mac arm64 (Nov 2026): 283 MB `.app`, `app.asar` 3.6 MB (was 5.1),
  `app.asar.unpacked` 3.9 MB (4.4), `Resources/web` 6.2 MB (14.7).
- The fuses block Playwright on the packaged app. `bun scripts/smoke.ts <executable>` smoke-tests
  it on any OS (Linux: under `xvfb-run`): it opens a folder with `--open-folder` and a fresh
  `LYDIE_USER_DATA`, waits for the notes in the folder's database (better-sqlite3, PowerSync)
  and for one note written once while they are still being indexed (@parcel/watcher, listening
  before the index), reads `LYDIE_MEASURE` (workspace ready, a sidebar
  row), and expects the app to quit by itself (`LYDIE_MEASURE_QUIT`, so no signal is needed on
  Windows) with "[lydie] databases closed" and exit code 0. The release workflow runs it on every
  build.
- SIGTERM/SIGINT quit like Cmd+Q: `will-quit` waits for every vault (including ones whose last
  window just closed, or still opening) and for `state.json`'s write, and logs "[lydie] databases
  closed".

## Releases and updates

How to cut a release, the signing secrets and the channels are in `client/RELEASING.md`
(workflow: `.github/workflows/release.yml`: macOS, Windows and Linux, each on its own runner,
then one draft release).

- Version: `package.json` here, the same as `apps/web`. Its first prerelease identifier is the
  update channel (`2.0.0-alpha.1` → `alpha`), set explicitly on the publish config:
  electron-builder only derives it for generic feeds, and a github feed got `latest-mac.yml`.
- Channel files differ by OS (`channelFileName` in `update-feed.ts`, tested against
  electron-updater's own naming): `alpha-mac.yml` (both Mac zips), `alpha.yml` (Windows, both
  installers; the updater takes the one whose name has its arch), `alpha-linux.yml` (x64) and
  `alpha-linux-arm64.yml`. `generateUpdatesFilesForAllChannels: false` keeps each version to its
  own channel's files.
- `app-update.yml` names a GitHub repository. `update-feed.ts` resolves one release per check (an
  alpha build takes the highest newer alpha in `/releases.atom` whose release has its channel file,
  since the feed lists tags without a published release too; a stable build reads
  `/releases/latest`) and reads it as a generic feed with single-range requests (GitHub's asset
  storage answers multi-range requests with 501). electron-updater's GitHub provider is not
  used: it would move an alpha build to whatever release is newest, stable included. The
  resolved release is the same on every OS; electron-updater adds the OS part to the channel.
- Signing: with `CSC_LINK` the Mac build uses the hardened runtime, `build/entitlements.mac.plist`
  and notarises (APPLE_API_* required); without it, ad-hoc and every Mac artifact name ends in
  `-unsigned`. The dmg is signed too, then notarised and stapled by the release
  workflow after packaging; it is left out of the channel file (`writeUpdateInfo: false`), since
  stapling changes it and Mac updates only use the zip. The Mac job may run 6 hours: Apple's
  notarisation took more than 90 minutes for the team's first submissions. Windows is unsigned (`-unsigned`) until `WIN_SIGNED=true` (RELEASING.md, "Signing
  on Windows"). Linux packages are not signed.
- Which builds install updates: `extraMetadata` writes `lydie: { signed }` into the packaged
  package.json, and `updateMethod` (update-feed.ts) reads it on macOS only. Windows builds and the
  AppImage install whether signed or not; a .deb (`resources/package-type`) only offers the
  release page, since installing needs root; any other Linux copy does not check. An unsigned macOS build cannot install an update
  (Squirrel.Mac wants the running app's signature), so it never downloads one: its "available"
  state has `installable: false` and the release page (`releaseUrl`), and `download()` rejects.
  `check()` does nothing once an update is downloaded (checking again would report it as
  "available", and `restart` installs only from "downloaded"). `check-release.ts` verifies the
  mark in each Mac app.
- Restarting into an update (Windows, AppImage): `restart` quits first and installs from the
  `quit` event. `quitAndInstall` on its own starts the installer while vaults are still closing,
  and the Windows installer kills a Lydie that is still running after about a second.
- `scripts/update-test.ts` (with `update-server.ts`; workflow `update-test.yml`) updates an installed
  app for real on Windows and Linux: RELEASING.md, "Update tests". `LYDIE_MEASURE_UPDATE=quit|restart`
  ends the app once its background check is done. `scripts/packaged-app.ts` is what it shares with
  the smoke test.
- The UI: the changelog plugin's sidebar footer pill ("Restart to update", or "Update available"
  linking to the release), its "Check for updates" command and Settings → About's Updates row,
  all over `app.updater`.
- Cross-arch packaging: Bun installs only the host's `@parcel/watcher-<os>-<arch>`, so packaging
  the other arch needs `bun install --os=<darwin|win32|linux> --cpu='*'`; `after-pack.ts` keeps
  each app's own. Every native module is a prebuild and the clipper's relay is cross-compiled, so
  each OS packages both arches on one runner; the arm64 builds are smoke-tested on arm64 runners.

## Not done yet

No IME/spellcheck checks on Windows and Linux. No signed macOS release yet (needed for updates to
install in place on macOS). Windows builds are not code signed. Linux has no "Open with" for folders from the file manager.
The clipper relay is run in tests on macOS only (Linux: built and smoke-run in a container;
Windows: registry and pipe code untested); browsers from Snap or Flatpak cannot start it; the
Chrome Web Store id is not in `CLIPPER_EXTENSION_IDS` yet.
Tracked in the Lydie issues (LYD-68 and follow-ups).
