import type { ServiceChannel } from "./services.ts";

export type Unsubscribe = () => void;

export type OperatingSystem = "macos" | "windows" | "linux" | "other";

// What the shell can do. UI code branches on these flags, so a new shell only has to report what
// it supports.
export type Capabilities = {
  readonly os: OperatingSystem;
  // The app draws its own title bar and must leave room for `TitleBar` insets.
  readonly customTitleBar: boolean;
  readonly updater: boolean;
  // The page runs in a browser tab: the browser's own shortcuts (Mod+T, Mod+L, Ctrl+Shift+I…)
  // stay the browser's. Absent means false.
  readonly browserTab?: boolean;
  // `trackpad` reports scroll gestures with their phases, so two-finger swipes can go back and
  // forward (macOS desktop). Absent means false.
  readonly trackpad?: boolean;
};

// A finger phase of a trackpad (or Magic Mouse) scroll gesture, as AppKit reports it.
export type ScrollPhase =
  "none" | "mayBegin" | "began" | "changed" | "stationary" | "ended" | "cancelled";

// One trackpad scroll event with what wheel events lack: when fingers touch, rest and lift, and
// which events are momentum after the lift.
export type TrackpadScroll = {
  // Fingers on the trackpad; "none" during momentum.
  readonly phase: ScrollPhase;
  // Coasting after the fingers lift ("began", "changed", "ended"); "none" while they touch.
  readonly momentumPhase: ScrollPhase;
  // As a wheel event's deltaX/deltaY: CSS pixels the content would scroll, positive right/down.
  readonly deltaX: number;
  readonly deltaY: number;
  // The system allows swiping between pages with two fingers ("Swipe between pages" on macOS).
  readonly swipeEnabled: boolean;
  // The system's event time, in milliseconds.
  readonly timeStamp: number;
  // The pointer, in the page's CSS pixels.
  readonly x: number;
  readonly y: number;
};

export type Trackpad = {
  onScroll(listener: (event: TrackpadScroll) => void): Unsubscribe;
};

export type AppInfo = {
  readonly name: string;
  readonly version: string;
  readonly os: OperatingSystem;
  readonly arch: string;
  readonly locale: string;
  // Present on desktop only.
  readonly electron?: string;
  readonly chrome?: string;
  readonly packaged: boolean;
};

// A folder the user granted access to. `id` is opaque: an absolute path on desktop, a key into the
// stored directory handles on the web. `path` is for display and exists only where it is known.
export type FolderRef = {
  readonly id: string;
  readonly name: string;
  readonly path?: string;
};

export type RecentFolder = FolderRef & { readonly openedAt: number };

// The workspace a window is bound to. Chosen when the window opens and never changed afterwards:
// switching folder or account opens a different window, so signing in or out can never silently swap
// the database under a running UI.
export type WorkspaceScope =
  | { readonly kind: "none" }
  | { readonly kind: "local"; readonly folder: FolderRef }
  | { readonly kind: "hosted"; readonly serverUrl: string; readonly accountId: string };

export type Folders = {
  // Shows the OS folder picker. Resolves null when cancelled.
  pick(options?: { title?: string }): Promise<FolderRef | null>;
  recent(): Promise<RecentFolder[]>;
  forget(id: string): Promise<void>;
};

export type FileFilter = { name: string; extensions: string[] };

export type Dialogs = {
  // Saves outside the workspace (export). On the web this is a download. Resolves false when cancelled.
  saveFile(options: {
    defaultName: string;
    content: string | Uint8Array;
    filters?: FileFilter[];
  }): Promise<boolean>;
};

// The paper a PDF is laid out on, and the room around the text in millimetres.
export type PdfOptions = {
  paper: "a4" | "letter";
  landscape?: boolean;
  margin?: number;
  // "1 / 3" at the foot of each sheet.
  pageNumbers?: boolean;
};

// A PDF of an HTML document the app made itself (a page's export), laid out by the shell's own
// browser engine without a print dialog. Scripts in the document do not run.
export type Pdf = {
  fromHtml(html: string, options: PdfOptions): Promise<Uint8Array>;
};

// What a page is sent as: its data (title, properties, Markdown, HTML) as a JSON file, a PDF, or
// its Markdown.
export type SendPart = "json" | "pdf" | "markdown";

// Somewhere on this computer a page can be handed to: a shortcut of the Shortcuts app (macOS) or a
// program. Kept by the shell, for this device only: a workspace cannot bring one along.
export type SendTarget = {
  readonly id: string;
  readonly name: string;
  readonly kind: "shortcut" | "command";
  // The shortcut's name, or the program's path.
  readonly target: string;
  // A program's arguments, where `{json}`, `{pdf}` and `{markdown}` stand for the files' paths.
  // Empty: the files, in the order of `parts`. Unused for a shortcut, which gets them as input.
  readonly args: readonly string[];
  readonly parts: readonly SendPart[];
};

export type SendTargetInput =
  | { kind: "shortcut"; name: string; shortcut: string; parts: readonly SendPart[] }
  | { kind: "command"; name: string; args: readonly string[]; parts: readonly SendPart[] };

export type SendFile = { part: SendPart; name: string; content: string | Uint8Array };

// `output`: what the shortcut or program printed, for saying why it failed.
export type SendResult = { ok: boolean; output: string };

export type SendTo = {
  // Whether this system runs shortcuts (macOS).
  readonly shortcuts: boolean;
  targets(): Promise<SendTarget[]>;
  // The shell asks the person itself, in a dialog of the system's, before it keeps a target; a
  // program is the one they pick in that dialog, never a path the page names. null: declined.
  add(input: SendTargetInput): Promise<SendTarget | null>;
  remove(id: string): Promise<void>;
  // Writes the files to a temporary folder and runs the target with them.
  run(id: string, files: readonly SendFile[]): Promise<SendResult>;
};

// How much of a download has arrived. `total` is null when the server does not say (a zip made
// as it is sent).
export type DownloadProgress = { readonly received: number; readonly total: number | null };

export type DownloadOptions = {
  // A link of the hosted API (an export or a backup); shells may refuse any other.
  url: string;
  // The name the save dialog suggests.
  filename: string;
  onProgress?: (progress: DownloadProgress) => void;
};

// "saved": written where the person picked (`name` is the file name they gave it). "started":
// handed to the browser, whose downloads show the rest. "cancelled": they closed the dialog.
export type DownloadResult =
  | { readonly status: "saved"; readonly name: string }
  | { readonly status: "started" }
  | { readonly status: "cancelled" };

// Saves a file from a URL outside the workspace, streamed to disk rather than held in memory.
export type Downloads = {
  save(options: DownloadOptions): Promise<DownloadResult>;
};

export type TitleBar = {
  // "hidden-inset": macOS, the traffic lights over the app's top left. "overlay": Windows and
  // Linux, the system's window buttons drawn over the app's top right (Window Controls Overlay).
  readonly style: "native" | "hidden-inset" | "overlay";
  // Height the app should give its own title bar area.
  readonly height: number;
  // Space reserved for OS window buttons (macOS traffic lights on the left, the overlay's buttons
  // on the right). 0 in full screen.
  readonly insetLeft: number;
  readonly insetRight: number;
};

export type WindowState = {
  readonly focused: boolean;
  readonly maximized: boolean;
  readonly fullscreen: boolean;
  readonly titleBar: TitleBar;
  // Radius of the window's own corners, where the app draws up to them (a hidden title bar on
  // macOS), so what sits in a corner can follow its curve. 0 where the corners are square or the
  // system's frame is around the page: the browser, native frames, full screen.
  readonly cornerRadius: number;
};

export type OpenWindowOptions = {
  scope: WorkspaceScope;
  // Close the calling window once the new one is open (used to "switch" workspace).
  replace?: boolean;
  // What the new window shows first (the app's own route object, e.g. a tab route). With a
  // route a new window always opens, even when one is already bound to `scope`.
  route?: WindowRoute;
};

// A JSON object the app defines; the shell only carries it to the new window.
export type WindowRoute = { readonly [key: string]: unknown };

export type Windows = {
  readonly id: string;
  state(): WindowState;
  onStateChange(listener: (state: WindowState) => void): Unsubscribe;
  setTitle(title: string): void;
  close(): void;
  // Opens (or focuses, when one exists) a window bound to `scope`.
  open(options: OpenWindowOptions): Promise<void>;
  // The `route` this window was opened with, or null. Absent in shells without routes.
  readonly initialRoute?: WindowRoute | null;
};

export type Menus = {
  // Fires with the `id` of a menu action: an application menu item the user chose, or one the
  // shell sends (quick capture, swipes).
  onAction(listener: (id: string) => void): Unsubscribe;
};

// The system-wide shortcut that fires while the app is in the background. Accelerators use
// Electron's syntax ("CommandOrControl+Shift+Space").
export type GlobalShortcuts = {
  // The quick-capture shortcut (owned by the shell): it focuses a window, opening one if needed,
  // and sends it the menu action "quick-capture.open". null when turned off.
  quickCapture(): Promise<string | null>;
  // Resolves false, keeping the current one, when `accelerator` cannot be registered.
  setQuickCapture(accelerator: string | null): Promise<boolean>;
};

// Privacy mode: the system leaves the app's windows out of screenshots, screen recordings, screen
// sharing and window previews. `supported` is false where it cannot (Linux).
export type ScreenCaptureState = { readonly blocked: boolean; readonly supported: boolean };

export type ScreenCapture = {
  state(): Promise<ScreenCaptureState>;
  // Applies to every window of the app at once, and to new ones.
  setBlocked(blocked: boolean): Promise<void>;
};

// Windows and Linux: the app stays in the system tray when its last window closes, so quick capture
// keeps working. Off by default. `trayCertain` is false on Linux, where some desktops show no tray
// icons and an app cannot tell.
export type KeepRunningState = { readonly enabled: boolean; readonly trayCertain: boolean };

export type KeepRunning = {
  state(): Promise<KeepRunningState>;
  // Applies at once. Resolves false, staying off, when no tray icon can be made.
  setEnabled(enabled: boolean): Promise<boolean>;
};

// An https GET made by the shell itself, outside the page's cross-origin rules (desktop): feeds such
// as a Letterboxd RSS that send no CORS headers. Text bodies only, at most `NET_MAX_BYTES`; no
// cookies or credentials are sent, and addresses on this computer or the local network are refused.
export type NetResponse = {
  readonly status: number;
  readonly contentType: string | null;
  readonly text: string;
  // The address the answer came from, after redirects.
  readonly url: string;
};

export type Net = {
  getText(url: string): Promise<NetResponse>;
};

// The app lock (desktop): a PIN or password (and Touch ID where the Mac has it) before any window
// shows notes. A lock on the app, not encryption.
export type AppLockState = {
  readonly enabled: boolean;
  readonly locked: boolean;
  // Locks after this many minutes without input on the computer; null: only when the app starts,
  // the screen locks, the computer sleeps, or on "Lock now".
  readonly idleMinutes: number | null;
  readonly touchId: { readonly available: boolean; readonly enabled: boolean };
  // After too many wrong tries, when the next one is allowed (ms since the epoch).
  readonly retryAt: number | null;
  // Where the lock is kept: deleting it while the app is closed removes a forgotten lock.
  readonly file: string;
};

export type AppLock = {
  state(): Promise<AppLockState>;
  onChange(listener: (state: AppLockState) => void): Unsubscribe;
  // A secret is a PIN or a password of at least 4 characters. Rejects with a reason otherwise.
  setUp(input: { secret: string; idleMinutes: number | null; touchId: boolean }): Promise<void>;
  // While unlocked.
  update(input: { idleMinutes?: number | null; touchId?: boolean }): Promise<void>;
  // Resolve false when `current` is wrong.
  changeSecret(input: { current: string; secret: string }): Promise<boolean>;
  remove(current: string): Promise<boolean>;
  lock(): Promise<void>;
  // Resolve false when the secret is wrong, a wait applies (`retryAt`) or Touch ID was cancelled.
  unlock(secret: string): Promise<boolean>;
  unlockWithTouchId(): Promise<boolean>;
};

// Small secrets such as auth tokens. Values are encrypted with an OS-backed key on desktop.
export type SecretStorage = {
  get(key: string): Promise<string | null>;
  set(key: string, value: string): Promise<void>;
  delete(key: string): Promise<void>;
};

export type UpdateState =
  | { readonly status: "disabled"; readonly reason: string }
  | { readonly status: "idle" }
  | { readonly status: "checking" }
  | {
      readonly status: "available";
      readonly version: string;
      // The release's page, for reading its notes or downloading it by hand; null when the feed
      // has none (a generic feed).
      readonly releaseUrl: string | null;
      // Whether this build can install it in place. A macOS build without a Developer ID
      // signature cannot (Squirrel.Mac installs only an update signed like the running app): it
      // does not download, and the person installs the release by hand.
      readonly installable: boolean;
    }
  | { readonly status: "not-available" }
  | {
      readonly status: "downloading";
      readonly percent: number;
      readonly transferred: number;
      readonly total: number;
      readonly bytesPerSecond: number;
    }
  | { readonly status: "downloaded"; readonly version: string }
  | { readonly status: "error"; readonly message: string };

export type Updater = {
  state(): UpdateState;
  onStateChange(listener: (state: UpdateState) => void): Unsubscribe;
  check(): Promise<void>;
  download(): Promise<void>;
  // Quits and installs a downloaded update.
  restartToUpdate(): void;
};

// The object the React app talks to. One implementation per shell; tests use `createTestPlatform`.
export type Platform = {
  readonly capabilities: Capabilities;
  readonly app: AppInfo;
  // Fixed for the lifetime of the window.
  readonly scope: WorkspaceScope;
  readonly folders: Folders;
  readonly dialogs: Dialogs;
  readonly windows: Windows;
  readonly menus: Menus;
  readonly secrets: SecretStorage;
  readonly updater: Updater;
  // Backend services hosted outside the UI thread (desktop main process, a web worker); null when
  // the shell hosts none.
  readonly services: ServiceChannel | null;
  // Absent (or null) where the shell has none, such as the browser.
  readonly shortcuts?: GlobalShortcuts | null;
  // The app lock (desktop); absent or null elsewhere.
  readonly appLock?: AppLock | null;
  // Privacy mode (desktop); absent or null where the shell cannot keep windows out of captures.
  readonly screenCapture?: ScreenCapture | null;
  // Staying in the tray without windows (desktop on Windows and Linux); absent or null elsewhere.
  readonly keepRunning?: KeepRunning | null;
  // Trackpad gestures with their phases (`capabilities.trackpad`); absent or null elsewhere.
  readonly trackpad?: Trackpad | null;
  // Absent (or null) where the shell has none: the app then hands the link to the browser.
  readonly downloads?: Downloads | null;
  // Absent (or null) in the browser, where only the page's own fetch (and its CORS rules) exists.
  readonly net?: Net | null;
  // Present in a window that shows one overlay over other apps and has no pages of its own (the
  // desktop's quick-capture panel). `windows.close()` hides such a window.
  readonly panel?: Panel | null;
  // Absent (or null) in the browser, whose print dialog saves a PDF instead.
  readonly pdf?: Pdf | null;
  // Handing pages to shortcuts and programs on this computer (desktop); absent or null elsewhere.
  readonly sendTo?: SendTo | null;
  // Opens an http(s) or mailto URL in the system browser or mail client.
  openExternal(url: string): Promise<void>;
  // The app's colour scheme, for native UI the page cannot style (context and app menus, dialogs).
  // Absent where the shell has no native UI of its own, such as the browser.
  setColorScheme?(scheme: ColorScheme): void;
};

export type Panel = {
  // Shows a path in the workspace's app window and brings that window forward.
  openInApp(path: string): void;
  // The height the panel's content needs, in CSS pixels: the window follows it.
  setHeight(height: number): void;
  // Text copied since the panel was last shown, to offer as the capture; null when there is
  // none.
  copied(): Promise<string | null>;
};

export type ColorScheme = "light" | "dark" | "system";
