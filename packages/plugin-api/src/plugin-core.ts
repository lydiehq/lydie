// The part of a plugin that says what it is and does, without how it is drawn: nothing here needs React, the
// editor or a page. `plugin.ts` adds to each `…Base` what the app's own renderer draws (`icon`,
// `component`) and makes the public definitions of them. `App`: the app its callbacks are given.
import type { OperationId, TabPath, TabState } from "@lydie/contract";
import type {
  AppLock,
  DownloadOptions,
  DownloadResult,
  FileFilter,
  KeepRunning,
  PdfOptions,
  SendTo,
  Updater,
} from "@lydie/platform";

import type { Backend, BackendInfo } from "./backend.ts";
import type { HostServices, PluginsApi } from "./hosted.ts";
import type { ViewScreen } from "./screens/def.ts";

export type {
  AppLock,
  KeepRunning,
  AppLockState,
  DownloadOptions,
  DownloadProgress,
  DownloadResult,
  PdfOptions,
  SendFile,
  SendPart,
  SendResult,
  SendTarget,
  SendTargetInput,
  SendTo,
  UpdateState,
  Updater,
} from "@lydie/platform";

export type Disposable = () => void;

// Drag-and-drop data types shared by the host (tabs, panes) and plugins (tree rows, links).
export const DRAG_TYPES = {
  doc: "application/x-lydie-doc",
  tab: "application/x-lydie-tab",
} as const;

export type Side = "left" | "right" | "up" | "down";

export type OpenOptions = {
  // "replace" (default): in the active tab, unless it is pinned. "tab": a new tab after it.
  // "background": a new tab that does not take focus. "split": a new pane beside the active one.
  mode?: "replace" | "tab" | "background" | "split";
  side?: Side;
  state?: TabState;
  // A page being created: the open waits for it (then for the page's data, as always) and is
  // dropped if it fails. Meanwhile `TabInfo.opening` already names the page (`createAndOpen`).
  after?: Promise<unknown>;
  // "split" only. False: the pane the page was opened from stays the focused one (a page shown
  // beside what the person is doing, not instead of it).
  focus?: boolean;
};

// How a pointer or keyboard gesture opens a link: Cmd/Ctrl-click or middle-click → new tab.
export type OpenGesture = {
  metaKey?: boolean;
  ctrlKey?: boolean;
  shiftKey?: boolean;
  altKey?: boolean;
  button?: number;
};

export type CommandSource = "palette" | "keybinding" | "menu" | "api";

// Every callback below that takes an `app` gets the app of the plugin that contributed it, whoever
// calls it (the host scopes them at registration).
export type CommandRun<App = AppCore> = { app: App; source: CommandSource; args?: unknown };

export type CommandBase<App = AppCore> = {
  // Namespaced: "<plugin id>.<name>", e.g. "quick-switcher.open"; unique.
  id: string;
  title: string;
  // For a command that switches something on or off: the palette's title for how things are now,
  // so it says what running it will do ("Remove from favorites"). Must be quick and synchronous.
  // `title` stays its name elsewhere (Settings → Keyboard shortcuts) and still finds it.
  paletteTitle?: (app: App) => string;
  // Other words people look for it by in the palette ("database" for "New collection"). Not shown.
  keywords?: readonly string[];
  // Makes something new: listed under this name ("Collection") in the menu on the sidebar's
  // "New document" row.
  newMenu?: string;
  group?: string;
  // Default keybindings, e.g. "Mod+O", "Mod+Shift+P", "Mod+[". Users can rebind (per device).
  keybinding?: string | readonly string[];
  // Fire the keybinding while focus is in a text field or the editor. Default: true for
  // combinations with Mod/Ctrl/Alt, false for bare keys.
  inText?: boolean;
  // Hidden from the command palette (still runnable by key or API).
  hidden?: boolean;
  // false: left out of Settings → Keyboard shortcuts, for actions too rare or weighty for a key
  // (signing out, copying the workspace to the cloud). Default: true.
  bindable?: boolean;
  // The contract operation this command performs, so the palette shows it once.
  operation?: OperationId;
  // "document": acts on the open document. The palette lists it first, under the document's pill,
  // and leaves it out once the pill is removed.
  scope?: "document";
  // Disabled (not listed, keybinding ignored) when false.
  when?: (app: App) => boolean;
  run(context: CommandRun<App>): void | Promise<void>;
};

export type CommandInfoBase = {
  id: string;
  title: string;
  paletteTitle?: string;
  keywords?: readonly string[];
  newMenu?: string;
  group: string | null;
  keybindings: readonly string[];
  bindable: boolean;
  source: "plugin" | "operation";
  scope: "document" | null;
  enabled: boolean;
};

export type TabInfo = {
  id: string;
  groupId: string;
  // What the tab shows: "/d/<docId>", "/trash" (`docIdOf(path)` reads the document's id).
  path: TabPath;
  // Whether this tab is the visible one in its group.
  isActive: boolean;
  // The active tab of the active group.
  isFocused: boolean;
  // `activeTab()` only: the page the focused tab is going to, while the page on screen stays until
  // that one has its data (`ViewDef.preload`, `OpenOptions.after`). Lists that mark the open page
  // mark this one, so a press shows at once: `docIdOf(tab.opening ?? tab.path)`.
  opening?: TabPath;
};

export type ViewBase<App = AppCore> = {
  // The paths this view shows: "/trash", "/d/:id", "/reports/*". `:name` stands for one segment,
  // a trailing `*` for whatever follows. On the web it is the page's URL below the app's base.
  path: string;
  // Tab label: a static title, or a component (e.g. one that reads the document title).
  title?: string | ((path: TabPath) => string);
  // When several views show the same path, the lowest order does (default 100).
  order?: number;
  // Starts what the page at `path` reads (a route loader): nothing when it is all here already,
  // else a promise for when it is. The host calls it before showing the page and keeps the
  // previous one up meanwhile, briefly, so the new page paints whole instead of filling in.
  preload?: (path: TabPath, app: App) => void | Promise<void>;
  // What the view shows and does, where it is one of the screens every platform shares: another renderer
  // draws it from this, without the view's own component.
  screen?: ViewScreen<App>;
};

export type SidebarSectionBase = {
  id: string;
  order?: number;
  title?: string;
  // Takes the remaining height and scrolls itself (e.g. a virtualised tree).
  fill?: boolean;
  // Ids of sections this one shows instead (e.g. a grouped tree in place of "documents").
  replaces?: readonly string[];
};

export type PanelBase = {
  id: string;
  title: string;
  order?: number;
};

export type StatusItemBase = {
  id: string;
  // Where in the sidebar footer's row: "left" starts the row, before the sync state; the default
  // ("right") ends it.
  align?: "left" | "right";
  order?: number;
  // Shows the sync state itself: the host's own sync indicator is hidden while it is registered.
  replacesSyncIndicator?: boolean;
};

export type SettingsSectionBase<App = AppCore> = {
  title: string;
  // What the section holds, e.g. its rows' labels.
  keywords?: readonly string[];
  // Left out of the search when false (the page does not show it here).
  when?: (app: App) => boolean;
};

export type SettingsPageBase<App = AppCore> = {
  id: string;
  title: string;
  order?: number;
  // Navigation group ("Workspace", "Account", "App"); pages without one go under "General".
  group?: string;
  // Under the page title, and searched with `keywords`.
  description?: string;
  keywords?: readonly string[];
  // Found by the search on their own and scrolled to. Not for a section named like its page.
  // A function for what the page lists from data (Settings → Plugins: one per plugin), asked
  // whenever the search runs.
  sections?:
    readonly SettingsSectionBase<App>[] | ((app: App) => readonly SettingsSectionBase<App>[]);
  // Hidden from the navigation when false (deep links still open it).
  when?: (app: App) => boolean;
};

export type WorkspaceMenuItemBase = {
  id: string;
  order?: number;
};

// The document tree, offered by the document-tree plugin so other plugins can show the same
// virtualised tree (drag and drop, inline rename, keyboard, icons) over part of the workspace,
// e.g. one hosted space per group. Render it with `<DocumentTreeView>`.
export type DocumentTreeSpace = { teamspaceId?: string | null; privateOwnerId?: string };

export type DocumentTreeDropTarget = {
  parentId: string | null;
  beforeId?: string;
  afterId?: string;
};

export type OverlayBase = {
  id: string;
  // The overlay's place in the address bar, where the window has one (the web app). Opening it
  // adds a history entry, so Back closes it; a change of props replaces that entry.
  url?: {
    // The path for these props, no leading slash ("settings/general"). The host puts it below the
    // app's base, and below a hosted workspace's prefix.
    path(props: unknown): string;
    // The props a path opens the overlay with; null when the path is not this overlay's.
    parse(path: string): unknown;
  };
};

export type DocumentRef = { id: string; title: string; parentId: string | null };

export type DocumentMenuItemBase<App = AppCore> = {
  id: string;
  // A function when it follows the document ("Add to favorites" / "Remove from favorites"); read
  // when the menu opens (`documentMenuLabel`).
  label: string | ((doc: DocumentRef) => string);
  order?: number;
  // Items of one group sit together in the page's ••• menu, between separators. "new": makes
  // something inside the document, so a list's menu puts it after "New document inside".
  group?: string;
  danger?: boolean;
  when?: (doc: DocumentRef) => boolean;
  run(doc: DocumentRef, app: App): void | Promise<void>;
  // The same for several selected documents at once ("Add 4 documents to favorites"), offered
  // when `when` holds for each of them. Without it the item is for one document only.
  many?: {
    label(docs: readonly DocumentRef[]): string;
    run(docs: readonly DocumentRef[], app: App): void | Promise<void>;
  };
};

// Two or more documents selected in a list (the sidebar's tree). Actions go to them before the
// open document: the command palette's, and the list's own menu (`selectionActions`).
export type DocumentSelection = {
  // Every selected document, in the list's order.
  docs: readonly DocumentRef[];
  // Those not inside another selected one: trashing or moving them takes the rest along.
  top: readonly DocumentRef[];
  // The undo scope of the list's tab; without one, the active tab's when the action runs.
  scope?: string;
  clear(): void;
};

export type LinkRendererBase = {
  id: string;
  kind: "link" | "embed" | "preview";
  order?: number;
  match(target: string): boolean;
};

export type DocumentSlotBase = {
  id: string;
  // "actions": small controls at the right of the page's top bar, before its ••• menu (Share);
  // "top": above the title (cover, icon); "header": under it; "body": instead of the editor.
  slot: "actions" | "top" | "header" | "body";
  order?: number;
};

export type OutlineHeading = { level: number; text: string; block: number };

export type OutlineBlock = { index: number; type: string; id: string | null; text: string };

// Headings and top-level blocks of a body; `block`/`index` are `content.content` indexes of the
// parsed document.
export type DocumentOutline = { headings: OutlineHeading[]; blocks: OutlineBlock[] };

export type ToastOptions = {
  title: string;
  description?: string;
  // Without a kind the toast has no icon; each kind shows one in its colour.
  kind?: "info" | "success" | "warning" | "error";
  // A button on the toast: pressing it runs `onPress` and dismisses the toast.
  action?: { label: string; onPress: () => void };
  // Milliseconds on screen (4 s, errors 6 s); Infinity keeps it until dismissed. Paused on hover.
  duration?: number;
};

// What a dialog asks (`AppApi.confirm`).
export type ConfirmOptions = {
  message: string;
  detail?: string;
  confirmLabel?: string;
  cancelLabel?: string;
  // A red confirm button and a warning mark, for actions that delete or take something away.
  destructive?: boolean;
};

// All of the app but its editor and its list of commands, which have parts to draw (`AppApi`).
export type AppCore = {
  readonly backend: Backend;
  readonly workspace: BackendInfo;
  // Shows a page by its path (`docPath(id)`, "/trash", `HOME_PATH`).
  open(path: TabPath, options?: OpenOptions): void;
  openDoc(id: string, options?: OpenOptions): void;
  // Plain click "replace", Mod-click, Mod+Shift-click and middle-click "tab", Mod+Alt-click "split".
  modeFor(gesture: OpenGesture): OpenOptions["mode"];
  // The URL of a page, for a link's href: on the web what the address bar shows for it (the
  // workspace, and a document's title when given); elsewhere the path itself. Links to pages are
  // built with `pageLinkProps` / `PageLink`, which read `linkClicks`.
  href(path: TabPath, title?: string | null): string;
  // Who handles modified clicks on links to pages. "browser" (the web app in a browser tab):
  // Cmd/Ctrl-, Shift-, Alt- and middle-clicks do what they do on any page (a browser tab or
  // window); only a plain click opens the page in the app. "app" (the desktop app, the try-out,
  // an embed): every click opens it in the app, modified ones in a tab or split (`modeFor`).
  readonly linkClicks: "browser" | "app";
  activeTab: () => TabInfo | null;
  // Called when the focused tab or its path changes.
  subscribeActiveTab: (listener: () => void) => () => void;
  // Merges into a tab's state bag (`null` deletes a key); no-op for a closed tab. Views usually
  // use `useTabState` instead.
  setTabState(tabId: string, state: Record<string, unknown>): void;
  // Every tab of this window, pane by pane (`isActive`: the one its pane shows).
  tabs(): TabInfo[];
  // Shows another page in that tab, wherever the tab is (the page it showed goes to its history).
  navigateTab(tabId: string, path: TabPath): void;
  // The undo scope for operations taken now (the active tab's).
  historyScope(): string;
  runCommand(id: string, args?: unknown): Promise<void>;
  // "⌘O" on macOS, "Ctrl+O" elsewhere; "G then H" for a sequence.
  formatKeybinding(binding: string): string;
  // The same as key caps per step, for tooltips (`hotkeys`): [["⌘", "O"]], [["G"], ["H"]].
  keyCaps(binding: string): string[][];
  // False for a binding that is the browser's own in a browser tab: the page never gets it, so
  // a key handled outside commands is not offered there.
  bindingWorks(binding: string): boolean;
  // The bindings of a command that work here (rebinding applied, a browser's own left out); []
  // for none or an unknown command. Cheaper than `commands()`.
  keybindings(commandId: string): readonly string[];
  // Per-device keybinding overrides ([] unbinds, null restores the defaults).
  keymap: {
    set: (commandId: string, bindings: readonly string[] | null) => void;
    subscribe: (listener: () => void) => () => void;
  };
  overlays: { open(id: string, props?: unknown): void; close(id: string): void };
  // One for the window, shared by every plugin. A list publishes its selection while it has two or
  // more documents and withdraws it with the returned disposer; when several lists have one, the
  // latest published is current.
  documentSelection: {
    get: () => DocumentSelection | null;
    subscribe: (listener: () => void) => () => void;
    publish: (selection: DocumentSelection) => () => void;
  };
  panels: {
    toggle(side: "left" | "right"): void;
    show(panelId: string): void;
  };
  notify(options: ToastOptions): void;
  // Something a mounted component still loads that is not a live query (a chunk of its code,
  // `lazyComponent`): a window that is starting is shown once it has settled, within the first
  // screen's limit. Later it does nothing.
  loading(pending: Promise<unknown>): void;
  // Tells the shell which colour scheme the window uses, so native menus and dialogs match it
  // (desktop). The page itself follows the `.dark` class on <html>.
  setColorScheme(scheme: "light" | "dark" | "system"): void;
  // An in-app dialog (not the browser's or the OS's). Resolves false on Cancel or Escape; requests
  // made while one is open wait their turn.
  confirm(options: ConfirmOptions): Promise<boolean>;
  // Saves the file behind a hosted export or backup link where the person picks, streamed to
  // disk: a save dialog on the desktop; in a browser its own download (LYD-380).
  download(options: DownloadOptions): Promise<DownloadResult>;
  // Saves a file the window made itself (an export as CSV) where the person picks: a save dialog
  // on the desktop, the browser's download elsewhere. Resolves false when they cancelled.
  saveFile(options: {
    defaultName: string;
    content: string | Uint8Array;
    filters?: FileFilter[];
  }): Promise<boolean>;
  // A PDF of an HTML document the window made (a page's export), without a print dialog (desktop
  // only; absent in the browser, where printing saves one). Scripts in the document do not run.
  pdf?: { fromHtml(html: string, options: PdfOptions): Promise<Uint8Array> };
  // `shortcuts`, `appLock`, `updater`, `screenCapture`, `keepRunning` and `sendTo` need the
  // "device" permission; without it they are absent.
  // Handing pages to shortcuts and programs on this computer (desktop only; absent elsewhere).
  // The targets are kept by the shell for this device, and it asks the person before adding one.
  sendTo?: SendTo;
  // System-wide shortcuts the shell owns (desktop only; absent elsewhere). The quick-capture
  // accelerator uses Electron's syntax ("CommandOrControl+Shift+Space"), null when off.
  shortcuts?: {
    quickCapture(): Promise<string | null>;
    // Resolves false (keeping the current one) when the system or another app holds it.
    setQuickCapture(accelerator: string | null): Promise<boolean>;
  };
  // The app lock (desktop only; absent elsewhere): a PIN or password, and Touch ID, before the app
  // shows anything. The lock screen itself is the shell's.
  appLock?: AppLock;
  // An https GET made by the shell, outside the page's cross-origin rules (desktop only; absent
  // in the browser, where `fetch` and its CORS rules are all there is). For feeds that send no
  // CORS headers. Public https addresses only, text up to 5 MB, no cookies (@lydie/platform `Net`).
  // Text copied in another app since the window was last brought up, to offer as a capture (the
  // desktop's quick-capture panel; absent elsewhere). Resolves null when there is none.
  copied?: () => Promise<string | null>;
  net?: {
    getText(
      url: string,
    ): Promise<{ status: number; contentType: string | null; text: string; url: string }>;
  };
  // The app's updater ("device"; absent where the shell has none: the browser, development
  // builds). @lydie/platform's: a state with `onStateChange`, `check`, `download` and
  // `restartToUpdate`.
  updater?: Updater;
  // Privacy mode (desktop only; absent elsewhere): keeps the app's windows out of screenshots,
  // screen recordings, screen sharing and window previews. `supported` is false on Linux.
  screenCapture?: {
    state(): Promise<{ blocked: boolean; supported: boolean }>;
    setBlocked(blocked: boolean): Promise<void>;
  };
  // Staying in the system tray when the last window closes (the desktop app on Windows and Linux;
  // absent elsewhere). `trayCertain` is false on Linux, where some desktops show no tray icons.
  keepRunning?: KeepRunning;
  // Per-device key/value storage for plugin preferences and usage stats (JSON values), the
  // plugin's own: its keys cannot meet another plugin's (stored as `plugin:<plugin id>:<key>`).
  storage: PluginStorage & {
    // One area every plugin reads and writes (`plugin:shared:<key>`), for a setting one plugin
    // writes and another reads. Prefer a plugin's own storage.
    shared?: PluginStorage;
  };
  // What the composition root offers besides the backend (account, collab, folder settings, …),
  // as far as the plugin's permissions reach (see `HostServices`).
  readonly services?: HostServices;
  // The built-in plugins and whether each is on (per device; changes apply on reopen).
  // `setEnabled` needs the "plugins" permission and throws without it.
  readonly plugins?: PluginsApi;
};

export type PluginStorage = {
  get<T>(key: string): T | null;
  // null removes the key.
  set(key: string, value: unknown): void;
  // Called after `set` changes `key` in this window.
  subscribe?: (key: string, listener: () => void) => () => void;
};

export type HomeLeadBase<App = AppCore> = {
  id: string;
  order?: number;
  // Not offered when false (a lead that needs something this window lacks).
  when?: (app: App) => boolean;
};

export type LayerBase = {
  id: string;
};

// What a plugin's app may reach beyond documents, views and its own storage. A plugin's app lacks
// what it does not declare (Settings → Plugins lists what each declares).
// "account": the hosted account (`services.account`: sign-in, workspaces, hosted operations).
// "vault": the open folder (`services.vault`: its settings, the local MCP server).
// "device": the app lock, privacy mode, staying in the tray, system-wide shortcuts, app updates
//   and sending pages to programs (`appLock`, `screenCapture`, `keepRunning`, `shortcuts`,
//   `updater`, `sendTo`).
// "plugins": turning plugins on and off (`plugins.setEnabled`).
// "agents": starting coding agents on this device and talking to them (`services.agents`).
export type PluginPermission = "account" | "vault" | "device" | "plugins" | "agents";
