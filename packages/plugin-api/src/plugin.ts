// What a plugin is and what it can contribute. The host (`@lydie/app`) implements `PluginContext`
// and `AppApi`. Plugins run in the app's own JavaScript context and only built-in ones are loaded:
// each gets an `AppApi` of its own (`ctx.app`, and `useApp()` inside its contributions) with its
// own storage and only the capabilities it declares (`PluginDef.permissions`). That is least
// privilege among built-ins, not a security boundary; it is the seam a future loader of other
// plugins builds on (asking the person to grant the declared permissions). Untrusted code would
// need a different mechanism for UI contributions (React components, editor extensions), which
// run in the page itself.
import type { ChildEntry, OperationId, TabPath, TabState } from "@lydie/contract";
import type { AnyExtension, Editor, JSONContent, SlashCommandItem } from "@lydie/editor";
import type {
  AppLock,
  DownloadOptions,
  DownloadResult,
  FileFilter,
  KeepRunning,
  Updater,
} from "@lydie/platform";
import type { ConfirmOptions } from "@lydie/ui";
import type { ComponentType, ReactNode } from "react";

import type { Backend, BackendInfo } from "./backend.ts";
import type { HostServices, PluginsApi } from "./hosted.ts";
import type { ImporterDef } from "./import/plan.ts";

export type {
  AppLock,
  KeepRunning,
  AppLockState,
  DownloadOptions,
  DownloadProgress,
  DownloadResult,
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
export type CommandContext = { app: AppApi; source: CommandSource; args?: unknown };

// One of the things a command with `choices` can be run with (an icon, a colour).
export type CommandChoice = {
  id: string;
  title: string;
  icon?: ReactNode;
  // Choices with the same group run together under its heading.
  group?: string;
  // What the document has now: marked with a check.
  current?: boolean;
};

export type CommandChoices = {
  // In the palette's search box while the choices show, e.g. "Search icons".
  placeholder?: string;
  // The choices for what is typed, already filtered and in order. Called again as the query
  // changes; a promise keeps the previous ones up until it resolves.
  list(query: string, app: AppApi): readonly CommandChoice[] | Promise<readonly CommandChoice[]>;
};

export type CommandDef = {
  // Namespaced: "<plugin id>.<name>", e.g. "quick-switcher.open"; unique.
  id: string;
  title: string;
  // For a command that switches something on or off: the palette's title for how things are now,
  // so it says what running it will do ("Remove from favorites"). Must be quick and synchronous.
  // `title` stays its name elsewhere (Settings → Keyboard shortcuts) and still finds it.
  paletteTitle?: (app: AppApi) => string;
  // Other words people look for it by in the palette ("database" for "New collection"). Not shown.
  keywords?: readonly string[];
  // Makes something new: listed under this name ("Collection") in the menu on the sidebar's
  // "New document" row.
  newMenu?: string;
  group?: string;
  // Shown in the command palette, e.g. `<FileNewRegular />` (sized by the palette).
  icon?: ReactNode;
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
  when?: (app: AppApi) => boolean;
  // The palette shows these as a page of their own, and `run` gets the chosen one's id as
  // `args`. Run any other way (a keybinding), `args` is undefined and the command asks its own
  // way, such as a picker on the page.
  choices?: CommandChoices;
  run(context: CommandContext): void | Promise<void>;
};

export type CommandInfo = {
  id: string;
  title: string;
  paletteTitle?: string;
  keywords?: readonly string[];
  newMenu?: string;
  group: string | null;
  icon?: ReactNode;
  keybindings: readonly string[];
  bindable: boolean;
  source: "plugin" | "operation";
  scope: "document" | null;
  enabled: boolean;
  choices?: CommandChoices;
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

export type ViewProps = { tab: TabInfo };

export type ViewDef = {
  // The paths this view shows: "/trash", "/d/:id", "/reports/*". `:name` stands for one segment,
  // a trailing `*` for whatever follows. On the web it is the page's URL below the app's base.
  path: string;
  component: ComponentType<ViewProps>;
  // Tab label: a static title, or a component (e.g. one that reads the document title).
  title?: string | ((path: TabPath) => string);
  tabTitle?: ComponentType<{ path: TabPath }>;
  // Shown before `title` in the tab (a `tabTitle` draws its own).
  icon?: ReactNode;
  // When several views show the same path, the lowest order does (default 100).
  order?: number;
  // Starts what the page at `path` reads (a route loader): nothing when it is all here already,
  // else a promise for when it is. The host calls it before showing the page and keeps the
  // previous one up meanwhile, briefly, so the new page paints whole instead of filling in.
  preload?: (path: TabPath, app: AppApi) => void | Promise<void>;
};

export type SidebarSectionAction = {
  label: string;
  icon: ReactNode;
  run(app: AppApi): void | Promise<void>;
};

export type SidebarSectionDef = {
  id: string;
  order?: number;
  title?: string;
  // Takes the remaining height and scrolls itself (e.g. a virtualised tree).
  fill?: boolean;
  // Ids of sections this one shows instead (e.g. a grouped tree in place of "documents").
  replaces?: readonly string[];
  // Buttons beside the title, shown while the section is hovered (e.g. "New document").
  actions?: readonly SidebarSectionAction[];
  component: ComponentType;
};

export type PanelDef = {
  id: string;
  title: string;
  order?: number;
  icon?: ReactNode;
  component: ComponentType<{ activeTab: TabInfo | null }>;
};

export type StatusItemDef = {
  id: string;
  // Where in the sidebar footer's row: "left" starts the row, before the sync state; the default
  // ("right") ends it.
  align?: "left" | "right";
  order?: number;
  // Shows the sync state itself: the host's own sync indicator is hidden while it is registered.
  replacesSyncIndicator?: boolean;
  component: ComponentType;
};

// A section of a settings page, for the settings' search: `title` is its `SettingsSection`'s, or
// that of another element marked `data-settings-section` (a row of a list).
export type SettingsSectionDef = {
  title: string;
  // What the section holds, e.g. its rows' labels.
  keywords?: readonly string[];
  // Left out of the search when false (the page does not show it here).
  when?: (app: AppApi) => boolean;
};

export type SettingsPageDef = {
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
  sections?: readonly SettingsSectionDef[] | ((app: AppApi) => readonly SettingsSectionDef[]);
  icon?: ReactNode;
  // Hidden from the navigation when false (deep links still open it).
  when?: (app: AppApi) => boolean;
  // `path`: what follows the page id in the URL (`/settings/<id>/<path>`), e.g. an open row.
  component: ComponentType<{ path: string | null; navigate(path: string | null): void }>;
};

// A section of the workspace switcher's menu (the sidebar's top-left button).
export type WorkspaceMenuItemDef = {
  id: string;
  order?: number;
  component: ComponentType<{ close(): void }>;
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
export type DocumentTreeProps = {
  // The tree's accessible name (default "Documents").
  label?: string;
  // Only this space's top-level pages (`doc.children` params); subpages follow their parent.
  space?: DocumentTreeSpace;
  // Narrows the top level further (e.g. pages shared from spaces the user is not in).
  filterRoot?: (doc: ChildEntry) => boolean;
  // Which tree a drag started in. A page dropped here from a tree with another key goes through
  // `onForeignDrop` (no handler: the drop is refused); same key: an ordinary `doc.move`.
  dragKey?: string;
  onForeignDrop?: (id: string, target: DocumentTreeDropTarget) => Promise<void>;
  // Extra `doc.create` input for new top-level pages (e.g. `{ teamspaceId }`).
  createInput?: Record<string, unknown>;
  // Where the expanded folders are kept: a key in the document tree plugin's own storage (default:
  // one per workspace).
  expandedKey?: string;
  // "self": fills its container and scrolls (the sidebar section). "parent": as tall as its rows,
  // virtualised against the nearest scrolling ancestor (several trees in one list).
  scroll?: "self" | "parent";
  // Shown instead of the default empty state when the tree has no pages (and accepts drops).
  emptyState?: ReactNode;
};
export type DocumentTreeDef = { id: string; component: ComponentType<DocumentTreeProps> };

// Modal UI opened by id (quick switcher, dialogs). `props` is whatever `app.overlays.open` passed.
export type OverlayDef = {
  id: string;
  // `standalone`: the overlay is the whole window (the desktop's quick-capture panel), so it
  // draws its content without a dialog around it; closing it hides the window.
  component: ComponentType<{ close(): void; props: unknown; standalone?: boolean }>;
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

export type DocumentMenuItemDef = {
  id: string;
  // A function when it follows the document ("Add to favorites" / "Remove from favorites"); read
  // when the menu opens (`documentMenuLabel`).
  label: string | ((doc: DocumentRef) => string);
  // Shown before the label in the page's ••• menu.
  icon?: ReactNode;
  order?: number;
  // Items of one group sit together in the page's ••• menu, between separators. "new": makes
  // something inside the document, so a list's menu puts it after "New document inside".
  group?: string;
  danger?: boolean;
  when?: (doc: DocumentRef) => boolean;
  run(doc: DocumentRef, app: AppApi): void | Promise<void>;
  // What the item opens beside the menu of a document in a list (the tree, Home, a collection's
  // rows) instead of running, e.g. a picker. Such an item is left out of the page's own ••• menu,
  // where the page shows the same thing; the palette still calls `run`.
  submenu?: ComponentType<{ doc: DocumentRef; close(): void }>;
  // The same for several selected documents at once ("Add 4 documents to favorites"), offered
  // when `when` holds for each of them. Without it the item is for one document only.
  many?: {
    label(docs: readonly DocumentRef[]): string;
    run(docs: readonly DocumentRef[], app: AppApi): void | Promise<void>;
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

export const documentMenuLabel = (def: Pick<DocumentMenuItemDef, "label">, doc: DocumentRef) =>
  typeof def.label === "function" ? def.label(doc) : def.label;

// Renders a wiki-link or embed target the default renderer does not handle (e.g. a URL embed).
// "preview": the hover card for a link (`HoverPreview`); targets are written as in a wiki link
// (`Note#Heading`), or `doc:<id>[#heading|#^block]` for a known document.
export type LinkRendererDef = {
  id: string;
  kind: "link" | "embed" | "preview";
  order?: number;
  match(target: string): boolean;
  // `sourceId`: the document the link is in, when there is one (relative targets).
  // `onTargetChange`: for an embed in an editor that can be edited, rewrites the text between
  // the brackets (an image's `|300`).
  component: ComponentType<{
    target: string;
    sourceId?: string | null;
    onTargetChange?: (target: string) => void;
  }>;
};

// A component mounted once per editor instance, beside it (link popovers, mention menus).
export type EditorOverlayProps = {
  editor: Editor;
  // The document the editor shows.
  docId: string;
  // The tab it is in, if any.
  tabId: string | null;
};

// Something to do with the selected text, as a button in the selection toolbar after the
// formatting buttons (Comment).
export type SelectionAction = {
  id: string;
  label: string;
  icon: ReactNode;
  // It does not change the document, so it is also offered to someone who may comment on the
  // page but not edit it (the selection toolbar then shows only these).
  readOnly?: boolean;
  run(editor: Editor, context: { docId: string; tabId: string | null }): void;
};

export type EditorContributions = {
  // TipTap extensions added to every editor (read when an editor is created).
  extensions?: () => AnyExtension[];
  // A function is re-read whenever the `/` menu opens or filters, so items can change over time.
  slashItems?: readonly SlashCommandItem[] | (() => readonly SlashCommandItem[]);
  overlay?: ComponentType<EditorOverlayProps>;
  selectionActions?: readonly SelectionAction[];
};

// Document slots (inside the `doc` route's view; render them with `<DocumentSlots>`)

export type DocumentSlotProps = {
  docId: string;
  tab: TabInfo | null;
  // Body slots: what to show when this slot does not apply to the document (the next body slot,
  // finally the editor). Header slots get null.
  fallback: ReactNode;
};

// "header": under the title (properties). "body": in place of the editor, e.g. a database's
// views; return `fallback` for documents the slot does not handle.
export type DocumentSlotDef = {
  id: string;
  // "actions": small controls at the right of the page's top bar, before its ••• menu (Share);
  // "top": above the title (cover, icon); "header": under it; "body": instead of the editor.
  slot: "actions" | "top" | "header" | "body";
  order?: number;
  component: ComponentType<DocumentSlotProps>;
};

// Editor facilities (Markdown ⇄ editor document, provided by the host)

export type ParsedDocument = {
  // Editor content (ProseMirror JSON).
  content: JSONContent;
  // Opaque parse of the source; pass back to `toMarkdown` so untouched bytes are preserved.
  source: unknown;
};

export type OutlineHeading = { level: number; text: string; block: number };
export type OutlineBlock = { index: number; type: string; id: string | null; text: string };

// Headings and top-level blocks of a body; `block`/`index` are `content.content` indexes of the
// parsed document.
export type DocumentOutline = { headings: OutlineHeading[]; blocks: OutlineBlock[] };

export type EditorFacilities = {
  fromMarkdown(markdown: string): ParsedDocument;
  // Splice-preserving save: only changed blocks are re-serialised. Given the editor's document
  // (`editor.state.doc`), a save also converts only the blocks that changed since the last one.
  toMarkdown(
    original: ParsedDocument | string,
    content: JSONContent | Editor["state"]["doc"],
  ): string;
  outline(markdown: string): DocumentOutline;
  // Gives top-level block `index` a `^id` (Obsidian style) if it has none, touching only that block.
  assignBlockId(markdown: string, index: number): { markdown: string; id: string };
  // HTML as Lydie Markdown, read with the editor's parse rules (as pasting it would). Importers
  // shape their source into the editor's HTML first: `a[data-type="wiki-link"]`,
  // `div[data-type="embed"]`, `div[data-type="callout"]`, task lists, math, columns.
  fromHtml(html: string): string;
  // A Markdown file's frontmatter properties (null without any, or when it is not a YAML mapping)
  // and its body, which is what a document stores.
  splitFrontmatter(markdown: string): { properties: Record<string, unknown> | null; body: string };
  extensions(): AnyExtension[];
  slashItems(): readonly SlashCommandItem[];
};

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

export type AppApi = {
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
  commands(): readonly CommandInfo[];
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
  editor: EditorFacilities;
  // `shortcuts`, `appLock`, `updater`, `screenCapture` and `keepRunning` need the "device"
  // permission; without it they are absent.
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

// What the home page (the new-tab page) leads with, in place of its box to find or create a
// page: the first one whose `when` allows it, by `order`. The rest of the page (where the person
// was) stays under it.
export type HomeLeadDef = {
  id: string;
  order?: number;
  // Not offered when false (a lead that needs something this window lacks).
  when?: (app: AppApi) => boolean;
  component: ComponentType<{ tab: TabInfo }>;
};

// Something over the whole window that is always there, whatever the tabs show (small chats
// docked in a corner). It places itself (`fixed`); it should take no room while it has nothing
// to show.
export type LayerDef = {
  id: string;
  component: ComponentType;
};

export type PluginContext = {
  readonly plugin: { id: string; name: string };
  // This plugin's app: its own storage and the capabilities its permissions allow.
  readonly app: AppApi;
  // For a plugin that finishes starting after `activate` returns (one whose code loads lazily):
  // it could not. Everything it registered is removed and Settings → Plugins shows the error.
  fail(error: unknown): void;
  commands: { register(def: CommandDef): Disposable };
  views: { register(def: ViewDef): Disposable };
  sidebar: { register(def: SidebarSectionDef): Disposable };
  panels: { register(def: PanelDef): Disposable };
  statusBar: { register(def: StatusItemDef): Disposable };
  settings: { register(def: SettingsPageDef): Disposable };
  overlays: { register(def: OverlayDef): Disposable };
  documentMenu: { register(def: DocumentMenuItemDef): Disposable };
  links: { register(def: LinkRendererDef): Disposable };
  editor: { register(def: EditorContributions): Disposable };
  documents: { register(def: DocumentSlotDef): Disposable };
  workspaceMenu: { register(def: WorkspaceMenuItemDef): Disposable };
  documentTree: { register(def: DocumentTreeDef): Disposable };
  // Sources Settings → Import and export can import from.
  importers: { register(def: ImporterDef): Disposable };
  home: { register(def: HomeLeadDef): Disposable };
  layers: { register(def: LayerDef): Disposable };
};

// What a plugin's app may reach beyond documents, views and its own storage. A plugin's app lacks
// what it does not declare (Settings → Plugins lists what each declares).
// "account": the hosted account (`services.account`: sign-in, workspaces, hosted operations).
// "vault": the open folder (`services.vault`: its settings, the local MCP server).
// "device": the app lock, privacy mode, staying in the tray, system-wide shortcuts and app updates
//   (`appLock`, `screenCapture`, `keepRunning`, `shortcuts`, `updater`).
// "plugins": turning plugins on and off (`plugins.setEnabled`).
// "agents": starting coding agents on this device and talking to them (`services.agents`).
export type PluginPermission = "account" | "vault" | "device" | "plugins" | "agents";

export type PluginDef = {
  // Lower-case kebab-case, unique ("core" and "shared" are taken).
  id: string;
  name: string;
  description?: string;
  // Cannot be turned off in Settings → Plugins.
  essential?: boolean;
  // Off until turned on in Settings → Plugins (Vim keys): for what changes how the app behaves
  // for everyone who did not ask for it.
  optIn?: boolean;
  permissions?: readonly PluginPermission[];
  // Registers contributions. Everything registered through `ctx` is removed on deactivation, and
  // when `activate` throws; return a function to clean up anything else.
  activate(ctx: PluginContext): void | Disposable;
};

export function definePlugin(def: PluginDef): PluginDef {
  if (!/^[a-z][a-z0-9-]*$/.test(def.id)) {
    throw new Error(`Plugin ids are lower-case kebab-case: ${def.id}`);
  }
  return def;
}

// Contribution kinds, keyed for the host's registry and `useContributions`.
export type Contributions = {
  command: CommandDef;
  view: ViewDef;
  sidebar: SidebarSectionDef;
  panel: PanelDef;
  statusBar: StatusItemDef;
  settings: SettingsPageDef;
  overlay: OverlayDef;
  documentMenu: DocumentMenuItemDef;
  link: LinkRendererDef;
  editor: EditorContributions;
  documentSlot: DocumentSlotDef;
  workspaceMenu: WorkspaceMenuItemDef;
  documentTree: DocumentTreeDef;
  importer: ImporterDef;
  home: HomeLeadDef;
  layer: LayerDef;
};

export type ContributionKind = keyof Contributions;

// A contribution with the plugin that made it (for error boundaries and attribution).
export type Contributed<K extends ContributionKind> = Contributions[K] & { pluginId: string };
