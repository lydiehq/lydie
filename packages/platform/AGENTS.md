# AGENTS.md - @lydie/platform

The interface between the React app and the shell it runs in (browser, Electron): folders, the save
dialog, windows and title bar, menu actions, secure storage, updater, app info, and a typed channel
to backend services in another process (on desktop the folder's database and file bridge run
there, so the page never touches files).
Shells (`apps/*`) implement it. Licence: AGPL-3.0-only.

## May depend on

Nothing internal. `scripts/check-boundaries.ts` is authoritative and runs in CI. No Node,
Electron or DOM-specific APIs: both the web app and the Electron preload import it. React is an
optional peer dependency, used only by the `./react` entry.

## Rules

- Types and tiny helpers only. Shell implementations live in the shells.
- UI code branches on `capabilities` and on which optional members a shell fills.
- The `scope` of a window never changes. Switching folder or account opens another window
  (`windows.open({ scope, replace: true })`).
- Errors that cross a process boundary lose their class. Use `toPlatformError(error)` to get the
  `code` back, and `isPlatformError(error, code)` only on errors you created yourself.

## Public API

`@lydie/platform` (`src/index.ts`):

- `type Platform`: `capabilities` (`os`, `customTitleBar`, `updater`, `browserTab?`, `trackpad?`),
  `app`, `scope`, `folders`, `dialogs` (`saveFile`), `windows`, `menus` (`onAction`), `secrets`,
  `updater`,
  `services` (`ServiceChannel | null`), `openExternal(url)`, `setColorScheme?(scheme)` (desktop: native
  menus and dialogs follow the app's theme), `downloads?` (`Downloads | null`: `save({ url, filename,
onProgress? })` → `DownloadResult` `saved` { name } | `started` | `cancelled`; a file from a
  hosted export or backup link, streamed to where the person picks; `DownloadProgress` { received,
  total: number | null }. Both shells have it (the browser's falls back to a plain link where it
  cannot write the file, `started`); without it the app hands the link to the browser). All member types are exported: `ColorScheme`,
  `Capabilities`, `AppInfo`, `WorkspaceScope` (`none` | `local` | `hosted`), `FolderRef`,
  `RecentFolder`, `Folders`, `Dialogs`, `Windows`, `WindowState`, `TitleBar`, `Menus`,
  `SecretStorage`, `Updater`, `UpdateState`, `Unsubscribe`.
- Chats with coding agents (`src/agents.ts`, types only): `AgentInfo`, `ChatOption`, `ChatTool`,
  `ChatToolStatus`, `ChatPage`, `ChatPermission`, `ChatPermissionKind`, `ChatErrorKind`,
  `ChatMessage`, `ChatWork`, `ChatMention`, `ChatSummary`, `ChatState`: what `@lydie/agents`'
  service answers and `@lydie/plugin-api`'s `AgentsApi` hands to plugins, defined once here.
- Errors: `PlatformError` (`code: PlatformErrorCode`, `detail`), `toPlatformError`,
  `isPlatformError`.
- Services: `defineService<Contract>(name)`, `serviceClient(channel, service)` (typed `request` and
  `subscribe`), `type ServiceChannel` (the transport a shell provides), `ServiceContract`,
  `ServiceHandlers`, `createLocalServiceChannel()` (in-process channel for tests).
- `getInjectedPlatform()` and `INJECTED_PLATFORM_KEY` (`"lydiePlatform"`): the platform a native
  shell exposed on `globalThis` before the page loaded, or null in a plain browser.

`@lydie/platform/react` (`src/react.tsx`): `PlatformProvider({ platform, children })`,
`usePlatform()`.

`@lydie/platform/testing` (`src/testing.ts`): `createTestPlatform(options?)`, an in-memory
`Platform` (`scope`, `capabilities`, `pickFolder`, `recent`, `initialRoute`). Its `test` member:
`trackpadScroll(event)` and the last `title` set.

`UpdateState`'s "available" carries `releaseUrl` (the release's page, or null) and `installable`
(false for a build that cannot install in place, such as an unsigned macOS build: it does not
download, and the UI links to the release instead).

## Implementing a shell

- A shell builds one `Platform` per window. The desktop shell builds it in its preload and exposes it
  under `INJECTED_PLATFORM_KEY`, so the web bundle picks it up with `getInjectedPlatform()`.
- `services` is a request/response + subscription transport. The host validates every input.
- `TitleBar.style`: `native` (the system's frame; the app draws no title bar), `hidden-inset`
  (macOS: traffic lights over the top left, `insetLeft`) or `overlay` (Windows and Linux: the
  system's buttons over the top right, `insetRight`). With either drawn style the shell reports
  `customTitleBar: true`; insets are 0 in full screen.

## Tests

`bun test` here, or `bun --filter=@lydie/platform run test` from a root. No DOM preload: the React
test renders to a string.

## Shortcuts and windows with a route

- `capabilities.browserTab?`: the page is a browser tab. The web shell sets it; the app then
  leaves the browser's own shortcuts to the browser (`isBrowserShortcut` in `@lydie/plugin-api`).
- `Platform.trackpad?: Trackpad | null` (`capabilities.trackpad?`): `onScroll(listener)` reports
  each trackpad scroll as a `TrackpadScroll`: finger and momentum phases, wheel-style deltas,
  whether the system allows two-finger page swipes, time and pointer position.
  The desktop shell provides it on macOS (its trackpad addon); the app turns it into swipe
  navigation. `createTestPlatform` drives it with `test.trackpadScroll(event)`.

- `Platform.appLock?: AppLock | null` (LYD-383): `state()` → `AppLockState { enabled, locked,
idleMinutes, touchId: { available, enabled }, retryAt, file }`, `onChange`, `setUp({ secret,
idleMinutes, touchId })`, `update({ idleMinutes?, touchId? })` (unlocked only),
  `changeSecret({ current, secret })` and `remove(current)` (false when `current` is wrong), `lock()`,
  `unlock(secret)`, `unlockWithTouchId()`. Desktop only; the shell draws the lock screen.

- `Platform.screenCapture?: ScreenCapture | null` (privacy mode, LYD-382): `state()` →
  `{ blocked, supported }` and `setBlocked(blocked)`, which applies to every window of the app and to
  new ones. `supported` is false on Linux. The browser has none.

- `Platform.keepRunning?: KeepRunning | null` (desktop on Windows and Linux, LYD-495): `state()` →
  `{ enabled, trayCertain }` and `setEnabled(enabled)`, false when no tray icon can be made. The app
  then stays in the system tray when its last window closes. `trayCertain` is false on Linux. null on
  macOS; the browser has none. `createTestPlatform` has it when `capabilities.os` is either system.

- `Platform.pdf?: Pdf | null` (desktop): `fromHtml(html, PdfOptions { paper: "a4" | "letter",
landscape?, margin? /* mm */, pageNumbers? })` → the PDF's bytes, laid out by the shell's own
  browser engine without a print dialog, for a page's export. Scripts in the document do not run.
  The browser has none: its print dialog saves a PDF.

- `Platform.sendTo?: SendTo | null` (desktop): pages handed to shortcuts (macOS, `shortcuts`) and
  programs on this computer. `targets()`, `add(SendTargetInput)` (the shell asks the person in a
  system dialog, and for a program has them pick it; null when declined), `remove(id)` and
  `run(id, SendFile[])` → `SendResult { ok, output }`. Targets are kept by the shell per device.
  The browser has none.

- `Platform.net?: Net | null` (desktop): `getText(url)` → `NetResponse { status, contentType, text,
url }`, an https GET made by the shell, outside the page's CORS rules (feeds such as Letterboxd's
  RSS send no CORS headers). No cookies; text up to `NET_MAX_BYTES` (5 MB); public addresses only:
  `isPublicHttpsUrl(url)` and `isPrivateAddress(host)` (`src/net.ts`, tested) are the rules a shell
  applies before the request, after resolving the name, and on every redirect. The browser has none.

- `Platform.shortcuts?: GlobalShortcuts | null`: `quickCapture()` and
  `setQuickCapture(accelerator | null)` manage the system-wide quick-capture shortcut. It is owned by
  the shell and defaults to `DEFAULT_QUICK_CAPTURE`; pressing it sends the menu action
  `QUICK_CAPTURE_ACTION` ("quick-capture.open"). `isAccelerator` checks Electron syntax (at least
  one modifier). The browser has none.
- `Platform.panel?: Panel | null`: set in a window that shows one overlay over other apps and has
  no pages of its own (the desktop's quick-capture panel). `openInApp(path)` shows a path in the
  workspace's app window, which gets the menu action `openAction(path)` (`pathOfOpenAction(id)`
  reads it back); `setHeight(px)` is how tall the content is; `copied()` is text copied since the panel was last shown, or null. `windows.close()` hides it.
- `windows.open({ scope, route })` always opens a new window, even for a scope that already has one. The
  new window reads the route as `windows.initialRoute` (a JSON object the app defines). The app
  does not use it at present ("Open in new window" was removed on 2026-11-13).
- `createTestPlatform` implements both (the `initialRoute` option).
