import { docIdOf, docPath, HOME_PATH, isLydieError, operations } from "@lydie/contract";
import type { AnyOperation, Layout, OperationId, TabPath, TabState } from "@lydie/contract";
import type { Platform } from "@lydie/platform";
import {
  confirmMoveToTrash,
  firesInText,
  formatKeybinding,
  isBareKey,
  isBrowserShortcut,
  keyCaps,
  keySequence,
  matchesKeybinding,
} from "@lydie/plugin-api";
import type {
  AppApi,
  Backend,
  CommandDef,
  CommandInfo,
  ContributionKind,
  Contributions,
  DocumentSelection,
  HostBridge,
  HostServices,
  OpenOptions,
  PluginContext,
  PluginDef,
  PluginPermission,
  PluginStorage,
  TabInfo,
  TabTint,
  ToastOptions,
} from "@lydie/plugin-api";
import { activeGroup, findTab, groupsOf } from "@lydie/runtime/layout";
import type { LayoutAction, LayoutController } from "@lydie/runtime/layout";
import type { ConfirmOptions } from "@lydie/ui";

import { commandIcons } from "./command-icons.tsx";
import { createContributionRegistry } from "./contributions.ts";
import type { ContributionRegistry } from "./contributions.ts";
import { download } from "./download.ts";
import { createEditorFacilities } from "./editor-facilities.ts";
import { createKeymap } from "./keymap.ts";
import type { Keymap } from "./keymap.ts";
import {
  migratePluginStorage,
  pluginStoragePrefix,
  SHARED_STORAGE_AREA,
} from "./plugin-storage.ts";
import { ALL_PERMISSIONS, scopeContribution, scopeServices } from "./scope.ts";
import { createStore, pluginEnabled, setPluginEnabled } from "./stores.ts";
import type { DeviceStorage, Store } from "./stores.ts";
import { createTabPool } from "./tab-pool.ts";
import type { TabPool } from "./tab-pool.ts";
import { findView } from "./views.ts";
import { carryOnHandoff } from "./workspace-storage.ts";

export type ShellState = {
  sidebarOpen: boolean;
  sidebarWidth: number;
  panelOpen: boolean;
  panelWidth: number;
  panelId: string | null;
};

export const DEFAULT_SHELL: ShellState = {
  sidebarOpen: true,
  sidebarWidth: 260,
  panelOpen: false,
  panelWidth: 300,
  panelId: null,
};

function sameTint(a: TabTint | null, b: TabTint | null): boolean {
  if (a === null || b === null) return a === b;
  const f = a.fill;
  const g = b.fill;
  return (
    a.color === b.color &&
    a.tone === b.tone &&
    (f === g ||
      (f !== undefined &&
        g !== undefined &&
        f.image === g.image &&
        f.x === g.x &&
        f.y === g.y &&
        f.width === g.width &&
        f.height === g.height))
  );
}

export type Toast = ToastOptions & { id: number };

// Toasts kept at once; the toaster shows the newest three.
const MAX_TOASTS = 10;

export type OverlayState = { id: string; props: unknown } | null;

// `app.confirm` requests in the order they were made; the shell shows the first.
export type ConfirmRequest = ConfirmOptions & { resolve: (confirmed: boolean) => void };

export type HostOptions = {
  backend: Backend;
  platform: Platform;
  plugins: readonly PluginDef[];
  layout: LayoutController;
  storage: DeviceStorage;
  // The layout window this renderer shows.
  windowId: string;
  // How many tab views stay mounted (hidden) besides the visible ones.
  poolSize?: number;
  // How long a page may stay up while the next one loads (`ViewDef.preload`). Default 150 ms.
  holdMs?: number;
  // Every built-in plugin, including turned-off ones (Settings → Plugins). Default: `plugins`.
  available?: readonly PluginDef[];
  services?: HostServices;
};

// What `syncUrl` tells the host about links: the URL of a page (`AppApi.href`).
export type HostLinks = { href(path: TabPath, title: string | null): string };

export type Navigation = "landed" | "dropped";

export type Host = {
  readonly app: AppApi;
  readonly bridge: HostBridge;
  readonly backend: Backend;
  readonly platform: Platform;
  readonly layout: LayoutController;
  readonly windowId: string;
  readonly contributions: ContributionRegistry;
  readonly keymap: Keymap;
  readonly pool: TabPool;
  readonly shell: Store<ShellState>;
  readonly overlay: Store<OverlayState>;
  readonly toasts: Store<readonly Toast[]>;
  readonly confirms: Store<readonly ConfirmRequest[]>;
  // What the views ask their tab to be painted with (`useSetTabTint`), by tab id.
  readonly tabTints: Store<ReadonlyMap<string, TabTint>>;
  readonly pluginErrors: Store<readonly { pluginId: string; error: Error }[]>;
  readonly mac: boolean;
  dispatch(action: LayoutAction): void;
  // `app.open`, and whether the page landed or was dropped (a held page the next action replaced,
  // a page being created that failed). `settled` runs before the action that dropped it applies.
  open(path: TabPath, options?: OpenOptions, settled?: (outcome: Navigation) => void): void;
  // Resolves once the window as it starts has what it reads (the focused page's preload, then
  // every live query the mounted app runs), or after `limitMs`. Whoever mounts the app keeps it
  // out of sight until then, so it appears whole instead of part by part.
  firstScreen(limitMs?: number): Promise<void>;
  subscribeLayout: (listener: () => void) => () => void;
  getLayout: () => Layout;
  // In a browser tab the window has a history of its own (the address bar's): Back and Forward
  // then go through it instead of the focused tab's (`syncUrl` sets it). Returns a disposer.
  attachWindowHistory(history: { go(delta: number): void }): () => void;
  // Gives links to pages their URLs and the browser their modified clicks (`syncUrl` sets it).
  // Returns a disposer.
  attachLinks(links: HostLinks): () => void;
  // Handles a keydown for the whole window: commands and global undo/redo. Returns true if used.
  handleKey(event: KeyboardEvent): boolean;
  tabInfo(tabId: string): TabInfo | null;
  dispose(): void;
};

// Paths of the operations that the palette can run with no more input than the context gives.
// The open document is passed as `id` only when the operation requires one: an optional `id` is a
// client-minted id for something new (doc.create, database.create), not the target.
function contextInput(op: AnyOperation, ctx: { workspaceId: string; docId: string | null }) {
  const candidate: Record<string, unknown> = { workspaceId: ctx.workspaceId };
  if (op.input.safeParse(candidate).success) return candidate;
  if (!ctx.docId) return null;
  candidate.id = ctx.docId;
  return op.input.safeParse(candidate).success ? candidate : null;
}

// Whether a destructive operation run from the palette may go ahead. Deleting a document asks only
// when it has content (as the sidebar does); the rest ask every time.
async function confirmOperation(
  op: AnyOperation,
  title: string,
  input: Record<string, unknown>,
  app: AppApi,
): Promise<boolean> {
  if (!op.destructive) return true;
  if (op.id === "doc.delete") return confirmMoveToTrash(app, [input.id as string]);
  return app.confirm({
    message: `${title}?`,
    ...(op.undo === "inverse" ? {} : { detail: "This cannot be undone." }),
    confirmLabel: title,
    destructive: true,
  });
}

function inTextField(target: EventTarget | null): boolean {
  const el = target as HTMLElement | null;
  if (!el || typeof el.closest !== "function") return false;
  return Boolean(
    el.closest("input, textarea, select, [contenteditable=''], [contenteditable='true']"),
  );
}

// Where a bare key ("C", "G H") belongs to what has focus: dialogs, menus and lists that type to
// select or act on letters.
function inKeyedWidget(target: EventTarget | null): boolean {
  const el = target as HTMLElement | null;
  if (!el || typeof el.closest !== "function") return false;
  return Boolean(
    el.closest(
      "[role=dialog], [role=alertdialog], [role=menu], [role=listbox], [role=grid], [role=combobox]",
    ),
  );
}

// How long the second key of a sequence ("G", then "H") may take.
const SEQUENCE_MS = 1500;

// A hidden window gets no frames, and tests may have none.
function nextFrame(): Promise<void> {
  return new Promise((resolve) => {
    const timer = setTimeout(resolve, 50);
    globalThis.requestAnimationFrame?.(() => {
      clearTimeout(timer);
      resolve();
    });
  });
}

const MODIFIER_KEYS = new Set(["Shift", "Control", "Alt", "Meta", "CapsLock", "Fn"]);

type PressedKey = Pick<
  KeyboardEvent,
  "key" | "code" | "metaKey" | "ctrlKey" | "shiftKey" | "altKey"
>;

export function createHost(options: HostOptions): Host {
  const { backend, platform, layout, storage, windowId } = options;
  migratePluginStorage(storage);
  const mac = platform.capabilities.os === "macos";
  const contributions = createContributionRegistry();
  const keymap = createKeymap(storage);
  const pool = createTabPool(options.poolSize ?? 8);
  const shell = createStore<ShellState>({ ...DEFAULT_SHELL, ...storage.get<ShellState>("shell") });
  shell.subscribe(() => storage.set("shell", shell.get()));
  const overlay = createStore<OverlayState>(null);
  // A hand-off takes this workspace's device settings along.
  const services = carryOnHandoff(options.services, storage, backend.info.workspaceId);
  const toasts = createStore<readonly Toast[]>([]);
  const confirms = createStore<readonly ConfirmRequest[]>([]);
  const selections = createStore<readonly DocumentSelection[]>([]);
  const tabTints = createStore<ReadonlyMap<string, TabTint>>(new Map());
  const pluginErrors = createStore<readonly { pluginId: string; error: Error }[]>([]);
  const closed: { path: TabPath; state: TabState; groupId: string }[] = [];
  let toastId = 0;

  const windowOf = () => {
    const state = layout.getState();
    return state.windows.find((w) => w.id === windowId) ?? state.windows[0]!;
  };
  const activeGroupOfWindow = () => {
    const w = windowOf();
    for (const group of groupsOf(w.root)) if (group.id === w.activeGroupId) return group;
    return activeGroup(layout.getState());
  };

  const tabInfo = (tabId: string): TabInfo | null => {
    const found = findTab(layout.getState(), tabId);
    if (!found) return null;
    const isActive = found.group.activeTabId === tabId;
    return {
      id: tabId,
      groupId: found.group.id,
      path: found.tab.path,
      isActive,
      isFocused: isActive && found.window.activeGroupId === found.group.id,
    };
  };

  // The navigation waiting for its page (null: none). Whatever the user does next drops it.
  // `opening`: what the focused tab will show, reported as `TabInfo.opening`.
  let held: { opening: TabPath | null; drop(): void } | null = null;
  const heldListeners = new Set<() => void>();
  const setHeld = (next: typeof held) => {
    held = next;
    for (const listener of [...heldListeners]) listener();
  };
  const holdMs = options.holdMs ?? 150;

  const preloadOf = (path: TabPath): void | Promise<void> => {
    try {
      return findView(contributions.list("view"), path)?.preload?.(path, app);
    } catch {
      return undefined;
    }
  };

  // Runs `go` once the page at `path` has what it reads, or after `holdMs`: until then the page
  // on screen stays, so a page that loads in a few ms never shows empty or half filled. `after`
  // (a page being created) comes first, without a limit: there is nothing to show before it.
  // `settled` hears whether it landed or was dropped, before the layout action that dropped it.
  const whenReady = (
    path: TabPath,
    opening: TabPath | null,
    go: () => void,
    hold: { after?: Promise<unknown>; preload: boolean; settled?: (outcome: Navigation) => void },
  ) => {
    held?.drop();
    let done = false;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const finish = (outcome: Navigation) => {
      if (done) return;
      done = true;
      clearTimeout(timer);
      // Quietly first: the layout change says it, in one notification with the new path.
      const wasHeld = held === mine;
      if (wasHeld) held = null;
      if (outcome === "landed") go();
      if (wasHeld) setHeld(null);
      hold.settled?.(outcome);
    };
    const mine = { opening, drop: () => finish("dropped") };
    const load = () => {
      if (done) return;
      const waiting = hold.preload ? preloadOf(path) : undefined;
      if (!waiting || holdMs <= 0) return finish("landed");
      if (held !== mine) setHeld(mine);
      timer = setTimeout(() => finish("landed"), holdMs);
      void waiting.then(
        () => finish("landed"),
        () => finish("landed"),
      );
    };
    if (!hold.after) return load();
    setHeld(mine);
    hold.after.then(load, mine.drop);
  };

  // What mounted components still load besides live queries (`AppApi.loading`).
  const loads = new Set<Promise<unknown>>();
  const loading = (pending: Promise<unknown>) => {
    loads.add(pending);
    const done = () => loads.delete(pending);
    pending.then(done, done);
  };

  const firstScreen = (limitMs = 600): Promise<void> => {
    const read = async () => {
      if (held) {
        await new Promise<void>((resolve) => {
          const check = () => {
            if (held) return;
            heldListeners.delete(check);
            resolve();
          };
          heldListeners.add(check);
        });
      }
      const path = activeTab()?.path;
      if (path) await Promise.resolve(preloadOf(path)).catch(() => {});
      // A result is painted a frame after it arrives, and what it paints reads more.
      for (let quiet = 0; quiet < 2;) {
        await nextFrame();
        quiet = (backend.pendingReads?.() ?? 0) + loads.size === 0 ? quiet + 1 : 0;
      }
    };
    return Promise.race([read(), new Promise<void>((resolve) => setTimeout(resolve, limitMs))]);
  };

  const dispatch = (action: LayoutAction) => {
    held?.drop();
    if (action.type === "close") {
      const found = findTab(layout.getState(), action.tabId);
      if (found) {
        closed.push({ path: found.tab.path, state: found.tab.state, groupId: found.group.id });
      }
    } else if (action.type === "closeAll") {
      // Reopened one at a time, the last tab first.
      const state = layout.getState();
      const w = state.windows.find((x) => x.id === (action.windowId ?? state.activeWindowId));
      for (const group of w ? groupsOf(w.root) : []) {
        for (const tab of group.tabs) {
          if (!tab.pinned) closed.push({ path: tab.path, state: tab.state, groupId: group.id });
        }
      }
    }
    if (closed.length > 50) closed.splice(0, closed.length - 50);
    layout.dispatch(action);
  };

  // Keep the view pool in step with the layout, whoever changed it.
  let lastRoot: unknown = null;
  const syncPool = () => {
    const w = windowOf();
    const group = activeGroupOfWindow();
    if (group.activeTabId) pool.touch(group.activeTabId);
    if (w.root === lastRoot) return;
    lastRoot = w.root;
    pool.retain(new Set([...groupsOf(w.root)].flatMap((g) => g.tabs.map((t) => t.id))));
  };

  // The group after (else before) `groupId` in the window's pane order, if the window is split.
  const adjacentGroup = (groupId: string): string | null => {
    const ids = [...groupsOf(windowOf().root)].map((g) => g.id);
    const index = ids.indexOf(groupId);
    if (index === -1 || ids.length < 2) return null;
    return ids[index + 1] ?? ids[index - 1] ?? null;
  };

  const open = (
    path: TabPath,
    openOptions: OpenOptions = {},
    settled?: (outcome: Navigation) => void,
  ) => {
    // A panel has no pages of its own: the workspace's app window shows them.
    if (platform.panel) {
      platform.panel.openInApp(path);
      return;
    }
    const mode = openOptions.mode ?? "replace";
    const group = activeGroupOfWindow();
    const state = openOptions.state;
    if (mode === "background") {
      // Not shown, so nothing waits for its data and a held page in front stays held.
      const warming = preloadOf(path);
      if (warming) warming.catch(() => {});
      const go = () => {
        layout.dispatch({
          type: "open",
          path,
          groupId: group.id,
          mode,
          ...(state ? { state } : {}),
        });
        settled?.("landed");
      };
      if (openOptions.after) openOptions.after.then(go, () => settled?.("dropped"));
      else go();
      return;
    }
    if (mode === "split") {
      // "Open to the side" reuses the pane beside the active one (as a new tab) when there is one.
      const beside = openOptions.side ? null : adjacentGroup(group.id);
      const go = () =>
        beside
          ? dispatch({
              type: "open",
              path,
              groupId: beside,
              mode: "tab",
              ...(state ? { state } : {}),
            })
          : dispatch({
              type: "split",
              groupId: group.id,
              side: openOptions.side ?? "right",
              path,
              ...(state ? { state } : {}),
            });
      // Shown beside, not instead: the pane it was opened from is the focused one again.
      const show =
        openOptions.focus === false
          ? () => {
              go();
              dispatch({ type: "focusGroup", groupId: group.id });
            }
          : go;
      whenReady(path, null, show, {
        ...(openOptions.after ? { after: openOptions.after } : {}),
        preload: false,
        ...(settled ? { settled } : {}),
      });
      return;
    }
    // Opening what the active tab already shows just focuses it.
    const active = group.tabs.find((t) => t.id === group.activeTabId);
    if (mode === "replace" && active?.path === path) {
      settled?.("landed");
      return;
    }
    whenReady(
      path,
      path,
      () =>
        dispatch({
          type: "open",
          path,
          groupId: group.id,
          mode,
          ...(state ? { state } : {}),
        }),
      {
        ...(openOptions.after ? { after: openOptions.after } : {}),
        preload: true,
        ...(settled ? { settled } : {}),
      },
    );
  };

  const activeTab = (): TabInfo | null => {
    const group = activeGroupOfWindow();
    return group.activeTabId ? tabInfo(group.activeTabId) : null;
  };
  const activeDocId = () => docIdOf(activeTab()?.path);
  const historyScope = () => activeTab()?.id ?? `window:${windowId}`;

  // A stable TabInfo for the focused tab, with where it is going; recomputed when the layout or a
  // held navigation changes it.
  let activeCache: { key: string; info: TabInfo | null } = { key: "", info: null };
  const activeTabStable = (): TabInfo | null => {
    const base = activeTab();
    const opening = held?.opening;
    const info = base && opening ? { ...base, opening } : base;
    const key = info ? `${info.id}|${info.groupId}|${info.path}|${opening ?? ""}` : "";
    if (key !== activeCache.key) activeCache = { key, info };
    return activeCache.info;
  };
  const subscribeActiveTab = (listener: () => void) => {
    let last = activeTabStable();
    const check = () => {
      const next = activeTabStable();
      if (next !== last) {
        last = next;
        listener();
      }
    };
    const off = layout.subscribe(check);
    heldListeners.add(check);
    return () => {
      off();
      heldListeners.delete(check);
    };
  };

  // The toaster (`shell/Toasts.tsx`) times toasts out and removes them, since hovering pauses them.
  const notify = (toast: ToastOptions) => {
    const id = ++toastId;
    toasts.set((list) => [...list.slice(-(MAX_TOASTS - 1)), { ...toast, id }]);
  };

  // The shell's ConfirmDialog shows the first request and removes it when answered.
  const confirm = (confirmOptions: ConfirmOptions) =>
    new Promise<boolean>((resolve) => {
      const request: ConfirmRequest = {
        ...confirmOptions,
        resolve: (confirmed) => {
          confirms.set((list) => list.filter((r) => r !== request));
          resolve(confirmed);
        },
      };
      confirms.set((list) => [...list, request]);
    });

  const pluginCommands = () => contributions.list("command");

  const operationCommands = (): (CommandDef & { pluginId: string })[] => {
    const bound = new Set(pluginCommands().flatMap((c) => (c.operation ? [c.operation] : [])));
    const out: (CommandDef & { pluginId: string })[] = [];
    for (const op of Object.values(operations) as AnyOperation[]) {
      const meta = op.ui?.commandPalette;
      // Every one has a runtime handler (`palette-operations.test.ts`): asking the runtime here
      // would put all its handlers in a window's startup code, and a window may not run them.
      if (!meta || bound.has(op.id as OperationId) || op.kind !== "mutation") continue;
      const needsDoc = !op.input.safeParse({ workspaceId: backend.info.workspaceId }).success;
      out.push({
        pluginId: "core",
        id: `op.${op.id}`,
        title: meta.title,
        ...(meta.group ? { group: meta.group } : {}),
        ...(meta.bindable === false ? { bindable: false } : {}),
        ...(needsDoc ? { scope: "document" as const } : {}),
        operation: op.id as OperationId,
        when: () =>
          contextInput(op, { workspaceId: backend.info.workspaceId, docId: activeDocId() }) !==
          null,
        async run({ app: api }) {
          const input = contextInput(op, {
            workspaceId: backend.info.workspaceId,
            docId: activeDocId(),
          });
          if (!input) return;
          if (!(await confirmOperation(op, meta.title, input, api))) return;
          const result = (await backend.execute(op.id as OperationId, input as never, {
            scope: historyScope(),
          })) as { id?: string } | undefined;
          if (op.id === "doc.create" && result?.id) api.openDoc(result.id);
        },
      });
    }
    return out;
  };

  // Every keydown reads the commands, and building the operations' parses inputs: built again only
  // when the plugins' commands change (the registry's list is a new array then).
  let commandCache: {
    plugins: readonly (CommandDef & { pluginId: string })[];
    workspaceId: string;
    all: readonly (CommandDef & { pluginId: string })[];
  } | null = null;
  const allCommands = () => {
    const plugins = pluginCommands();
    const workspaceId = backend.info.workspaceId;
    if (commandCache?.plugins !== plugins || commandCache.workspaceId !== workspaceId) {
      commandCache = { plugins, workspaceId, all: [...plugins, ...operationCommands()] };
    }
    return commandCache.all;
  };

  // In a browser tab the browser's own shortcuts (new tab, reload, developer tools…) stay the
  // browser's: such a binding never fires there, so it is not shown either.
  const browserTab = Boolean(platform.capabilities.browserTab);
  const activeBindings = (bindings: readonly string[]): string[] =>
    browserTab ? bindings.filter((b) => !isBrowserShortcut(b, mac)) : [...bindings];

  const commandInfo = (command: CommandDef & { pluginId: string }): CommandInfo => {
    const enabled = command.when ? command.when(app) : true;
    return {
      id: command.id,
      title: command.title,
      group: command.group ?? null,
      icon: command.icon ?? commandIcons[command.id],
      keybindings: activeBindings(keymap.bindings(command.id, command.keybinding)),
      bindable: command.bindable ?? true,
      source: command.pluginId === "core" && command.id.startsWith("op.") ? "operation" : "plugin",
      scope: command.scope ?? null,
      enabled,
      ...(enabled && command.paletteTitle ? { paletteTitle: command.paletteTitle(app) } : {}),
      ...(command.choices ? { choices: command.choices } : {}),
      ...(command.keywords ? { keywords: command.keywords } : {}),
      ...(command.newMenu ? { newMenu: command.newMenu } : {}),
    };
  };

  const runCommand = async (
    id: string,
    args?: unknown,
    source: "palette" | "keybinding" | "menu" | "api" = "api",
  ) => {
    const command = allCommands().find((c) => c.id === id);
    if (!command) throw new Error(`Unknown command: ${id}`);
    if (command.when && !command.when(app)) return;
    try {
      await command.run({ app, source, args });
    } catch (error) {
      notify({
        title: `${command.title} failed`,
        description: error instanceof Error ? error.message : String(error),
        kind: "error",
      });
    }
  };

  // Links to pages are the browser's once `syncUrl` gives them URLs (a browser tab); until then
  // (the desktop app, the try-out, an embed) their href is the path and every click is the app's.
  let links: HostLinks | null = null;

  // The app, one per plugin
  // Each plugin's app shares these members; storage, services and the permission-bound members
  // are its own (`appFor`).

  const storageListeners = new Map<string, Set<() => void>>();
  const storageChanged = (key: string) => {
    for (const listener of [...(storageListeners.get(key) ?? [])]) listener();
  };
  // Another window's change reaches this one's listeners as its own would.
  const offStorage = storage.subscribe?.(storageChanged);
  // One area of device storage, by key prefix; listeners are keyed by the stored (full) key.
  const storageArea = (prefix: string): PluginStorage => ({
    get: <T>(key: string) => storage.get<T>(prefix + key),
    set: (key, value) => {
      storage.set(prefix + key, value);
      storageChanged(prefix + key);
    },
    subscribe: (key, listener) => {
      let set = storageListeners.get(prefix + key);
      if (!set) storageListeners.set(prefix + key, (set = new Set()));
      set.add(listener);
      return () => set.delete(listener);
    },
  });
  const sharedStorage = storageArea(pluginStoragePrefix(SHARED_STORAGE_AREA));

  const device: Pick<
    AppApi,
    "shortcuts" | "appLock" | "updater" | "screenCapture" | "keepRunning" | "sendTo"
  > = {
    ...(platform.sendTo ? { sendTo: platform.sendTo } : {}),
    // A shell without one (the browser, a development build) says so in `capabilities`.
    ...(platform.capabilities.updater ? { updater: platform.updater } : {}),
    ...(platform.shortcuts
      ? {
          shortcuts: {
            quickCapture: () => platform.shortcuts!.quickCapture(),
            setQuickCapture: (accelerator: string | null) =>
              platform.shortcuts!.setQuickCapture(accelerator),
          },
        }
      : {}),
    ...(platform.appLock ? { appLock: platform.appLock } : {}),
    ...(platform.screenCapture
      ? {
          screenCapture: {
            state: () => platform.screenCapture!.state(),
            setBlocked: (blocked: boolean) => platform.screenCapture!.setBlocked(blocked),
          },
        }
      : {}),
    ...(platform.keepRunning ? { keepRunning: platform.keepRunning } : {}),
  };

  const available = options.available ?? options.plugins;
  const declared = new Map<string, readonly PluginPermission[]>();
  for (const plugin of [...available, ...options.plugins]) {
    if (!declared.has(plugin.id)) declared.set(plugin.id, plugin.permissions ?? []);
  }
  const errorOf = (pluginId: string) => {
    const messages = pluginErrors
      .get()
      .filter((e) => e.pluginId === pluginId)
      .map((e) => e.error.message);
    return messages.length ? messages.join(" ") : null;
  };
  const pluginsApi = {
    list: () => {
      return available
        .filter((p) => p.id !== "core")
        .map((p) => {
          const error = errorOf(p.id);
          return {
            id: p.id,
            name: p.name,
            description: p.description ?? null,
            enabled: pluginEnabled(storage, p),
            essential: Boolean(p.essential),
            adminOnly: Boolean(p.adminOnly),
            permissions: p.permissions ?? [],
            ...(error ? { error } : {}),
          };
        });
    },
    subscribe: (listener: () => void) => pluginErrors.subscribe(listener),
    setEnabled: (id: string, enabled: boolean) => {
      const plugin = available.find((p) => p.id === id);
      setPluginEnabled(storage, plugin ?? { id }, enabled);
    },
  };

  const shared: Omit<
    AppApi,
    | "linkClicks"
    | "storage"
    | "services"
    | "plugins"
    | "shortcuts"
    | "appLock"
    | "updater"
    | "screenCapture"
    | "keepRunning"
  > = {
    backend,
    workspace: backend.info,
    open,
    openDoc: (id, openOptions) => open(docPath(id), openOptions),
    modeFor: (gesture) => {
      const mod = Boolean(mac ? gesture.metaKey : gesture.ctrlKey);
      if (gesture.button === 1) return "tab";
      if (mod && gesture.altKey) return "split";
      if (mod) return "tab";
      return "replace";
    },
    href: (path, title = null) => (links ? links.href(path, title) : path),
    ...(platform.net ? { net: { getText: (url: string) => platform.net!.getText(url) } } : {}),
    ...(platform.panel ? { copied: () => platform.panel!.copied() } : {}),
    activeTab: activeTabStable,
    subscribeActiveTab,
    setTabState: (tabId, state) => layout.dispatch({ type: "setTabState", tabId, state }),
    tabs: () =>
      [...groupsOf(windowOf().root)].flatMap((group) =>
        group.tabs.flatMap((tab) => tabInfo(tab.id) ?? []),
      ),
    navigateTab: (tabId, path) => dispatch({ type: "navigate", tabId, path }),
    historyScope,
    runCommand: (id, args) => runCommand(id, args, "api"),
    formatKeybinding: (binding) => formatKeybinding(binding, mac),
    keyCaps: (binding) => keyCaps(binding, mac),
    bindingWorks: (binding) => !browserTab || !isBrowserShortcut(binding, mac),
    keybindings: (id) => {
      const command = allCommands().find((c) => c.id === id);
      return command ? activeBindings(keymap.bindings(command.id, command.keybinding)) : [];
    },
    keymap: {
      set: (id, bindings) => keymap.set(id, bindings),
      subscribe: (l) => keymap.subscribe(l),
    },
    commands: () =>
      allCommands()
        .filter((c) => !c.hidden)
        .map(commandInfo),
    overlays: {
      open: (id, props) => overlay.set({ id, props }),
      close: (id) => overlay.set((current) => (current?.id === id ? null : current)),
    },
    documentSelection: {
      get: () => selections.get().at(-1) ?? null,
      subscribe: selections.subscribe,
      publish(selection) {
        selections.set((list) => [...list, selection]);
        return () => selections.set((list) => list.filter((s) => s !== selection));
      },
    },
    panels: {
      toggle(side) {
        shell.set((s) =>
          side === "left"
            ? { ...s, sidebarOpen: !s.sidebarOpen }
            : { ...s, panelOpen: !s.panelOpen },
        );
      },
      show(panelId) {
        shell.set((s) => ({ ...s, panelOpen: true, panelId }));
      },
    },
    notify,
    loading,
    setColorScheme: (scheme) => platform.setColorScheme?.(scheme),
    confirm,
    download: (options) => download(platform, options),
    saveFile: (options) => platform.dialogs.saveFile(options),
    ...(platform.pdf ? { pdf: platform.pdf } : {}),
    editor: createEditorFacilities(contributions),
  };

  const apps = new Map<string, AppApi>();
  const scopedApp = (pluginId: string): AppApi => {
    const granted = new Set<PluginPermission>(
      pluginId === "core" ? ALL_PERMISSIONS : (declared.get(pluginId) ?? []),
    );
    const scopedServices = scopeServices(services, granted);
    return {
      ...shared,
      get linkClicks() {
        return links ? "browser" : "app";
      },
      ...(granted.has("device") ? device : {}),
      storage: { ...storageArea(pluginStoragePrefix(pluginId)), shared: sharedStorage },
      ...(scopedServices ? { services: scopedServices } : {}),
      plugins: granted.has("plugins")
        ? pluginsApi
        : {
            ...pluginsApi,
            // Its own switch is its own to flip.
            setEnabled: (id: string, enabled: boolean) => {
              if (id !== pluginId) {
                throw new Error(`Plugin ${pluginId} has not declared the "plugins" permission`);
              }
              pluginsApi.setEnabled(id, enabled);
            },
          },
    };
  };
  // One app per plugin, made when first asked for and the same object from then on.
  const appFor = (pluginId: string): AppApi => {
    let scoped = apps.get(pluginId);
    if (!scoped) apps.set(pluginId, (scoped = scopedApp(pluginId)));
    return scoped;
  };
  // The shell's own: every permission, storage under "core".
  const app = appFor("core");

  const bridge: HostBridge = {
    app,
    appFor,
    contributions: {
      list: (kind) => contributions.list(kind),
      subscribe: (kind, listener) => contributions.subscribe(kind, listener),
    },
    tabs: {
      get: (tabId) => layout.getTab(tabId),
      subscribe: (tabId, listener) => layout.subscribeTab(tabId, listener),
      setState: (tabId, state) => layout.dispatch({ type: "setTabState", tabId, state }),
      setTint: (tabId, tint) =>
        tabTints.set((previous) => {
          if (sameTint(previous.get(tabId) ?? null, tint)) return previous;
          const next = new Map(previous);
          if (tint) next.set(tabId, tint);
          else next.delete(tabId);
          return next;
        }),
    },
  };

  // Core commands (layout and history; they are the shell, not features)

  // The app lock's state, for "Lock Lydie" (shown only while a lock is set up).
  // Null until known; a change heard first wins over the first read's answer.
  let appLockEnabled: boolean | null = null;
  if (platform.appLock) {
    void platform.appLock.state().then(
      (s) => (appLockEnabled ??= s.enabled),
      () => {},
    );
  }

  const coreCommands: CommandDef[] = [
    {
      id: "core.palette",
      title: "Command palette",
      group: "General",
      keybinding: ["Mod+K", "Mod+Shift+P"],
      hidden: true,
      run: () =>
        overlay.set((o) => (o?.id === "core.palette" ? null : { id: "core.palette", props: null })),
    },
    {
      id: "core.undo",
      title: "Undo",
      group: "Edit",
      keybinding: "Mod+Z",
      inText: false,
      run: () => runHistory("undo"),
    },
    {
      id: "core.redo",
      title: "Redo",
      group: "Edit",
      keybinding: ["Mod+Shift+Z", "Mod+Y"],
      inText: false,
      run: () => runHistory("redo"),
    },
    {
      id: "core.toggleSidebar",
      title: "Toggle sidebar",
      group: "View",
      keybinding: "Mod+Alt+[",
      run: () => app.panels.toggle("left"),
    },
    {
      id: "core.togglePanel",
      title: "Toggle right panel",
      group: "View",
      keybinding: "Mod+Alt+]",
      run: () => app.panels.toggle("right"),
    },
    {
      id: "core.newTab",
      title: "New tab",
      group: "Tabs",
      keybinding: "Mod+T",
      run: () => open(HOME_PATH, { mode: "tab" }),
    },
    {
      id: "core.closeTab",
      title: "Close tab",
      group: "Tabs",
      keybinding: "Mod+W",
      when: () => activeTab() !== null,
      run: () => {
        const tab = activeTab();
        if (tab) dispatch({ type: "close", tabId: tab.id });
      },
    },
    {
      id: "core.closeOtherTabs",
      title: "Close other tabs",
      group: "Tabs",
      when: () => activeTab() !== null,
      run: () => {
        const tab = activeTab();
        if (tab) dispatch({ type: "closeOthers", tabId: tab.id });
      },
    },
    {
      id: "core.closeAllTabs",
      title: "Close all tabs",
      group: "Tabs",
      // Something to close: an unpinned tab other than a lone Home.
      when: () => {
        const tabs = [...groupsOf(windowOf().root)].flatMap((g) => g.tabs);
        return tabs.some((t) => !t.pinned) && !(tabs.length === 1 && tabs[0]!.path === HOME_PATH);
      },
      run: () => dispatch({ type: "closeAll", windowId: windowOf().id }),
    },
    {
      id: "core.reopenTab",
      title: "Reopen closed tab",
      group: "Tabs",
      keybinding: "Mod+Shift+T",
      when: () => closed.length > 0,
      run: () => {
        const last = closed.pop();
        if (last) open(last.path, { mode: "tab", state: last.state });
      },
    },
    {
      id: "core.pinTab",
      title: "Pin or unpin tab",
      group: "Tabs",
      when: () => activeTab() !== null,
      run: () => {
        const tab = activeTab();
        if (!tab) return;
        const pinned = layout.getTab(tab.id)?.pinned ?? false;
        dispatch({ type: "pin", tabId: tab.id, pinned: !pinned });
      },
    },
    {
      id: "core.nextTab",
      title: "Next tab",
      group: "Tabs",
      keybinding: ["Ctrl+Tab", "Mod+Shift+]"],
      run: () => cycle(1),
    },
    {
      id: "core.previousTab",
      title: "Previous tab",
      group: "Tabs",
      keybinding: ["Ctrl+Shift+Tab", "Mod+Shift+["],
      run: () => cycle(-1),
    },
    ...Array.from({ length: 9 }, (_, i) => ({
      id: `core.tab${i + 1}`,
      title: i === 8 ? "Go to last tab" : `Go to tab ${i + 1}`,
      group: "Tabs",
      keybinding: `Mod+${i + 1}`,
      hidden: true,
      run: () => {
        const group = activeGroupOfWindow();
        const tab = i === 8 ? group.tabs.at(-1) : group.tabs[i];
        if (tab) dispatch({ type: "activate", tabId: tab.id });
      },
    })),
    {
      id: "core.splitRight",
      title: "Split right",
      group: "Tabs",
      keybinding: "Mod+\\",
      run: () => split("right"),
    },
    {
      id: "core.splitDown",
      title: "Split down",
      group: "Tabs",
      keybinding: "Mod+Shift+\\",
      run: () => split("down"),
    },
    {
      id: "core.back",
      title: "Go back",
      group: "Navigation",
      keybinding: "Mod+[",
      when: () => windowHistory !== null || (activeTabState()?.back.length ?? 0) > 0,
      run: () => travel(-1),
    },
    {
      id: "core.forward",
      title: "Go forward",
      group: "Navigation",
      keybinding: "Mod+]",
      when: () => windowHistory !== null || (activeTabState()?.forward.length ?? 0) > 0,
      run: () => travel(1),
    },
    {
      id: "core.lockApp",
      title: "Lock Lydie",
      group: "General",
      when: () => appLockEnabled === true,
      run: () => void platform.appLock?.lock(),
    },
    {
      id: "core.openSettings",
      title: "Open settings",
      group: "General",
      // Linear's G then S as well: a browser tab on macOS leaves Mod+, to the browser.
      keybinding: ["Mod+,", "G S"],
      // The settings plugin's overlay. Its code may still be loading: the overlay shows once it is in.
      when: () =>
        contributions.list("overlay").some((o) => o.id === "settings") ||
        (options.plugins.some((p) => p.id === "settings") &&
          !pluginErrors.get().some((e) => e.pluginId === "settings")),
      run: () => overlay.set({ id: "settings", props: null }),
    },
  ];

  let windowHistory: { go(delta: number): void } | null = null;

  function travel(delta: -1 | 1) {
    if (windowHistory) return windowHistory.go(delta);
    const tab = activeTab();
    if (tab) dispatch({ type: delta < 0 ? "back" : "forward", tabId: tab.id });
  }

  function activeTabState() {
    const tab = activeTab();
    return tab ? layout.getTab(tab.id) : null;
  }

  function cycle(step: number) {
    const group = activeGroupOfWindow();
    if (group.tabs.length < 2) return;
    const index = group.tabs.findIndex((t) => t.id === group.activeTabId);
    const next = group.tabs[(index + step + group.tabs.length) % group.tabs.length]!;
    dispatch({ type: "activate", tabId: next.id });
  }

  function split(side: "right" | "down") {
    const group = activeGroupOfWindow();
    const tab = group.tabs.find((t) => t.id === group.activeTabId);
    dispatch({
      type: "split",
      groupId: group.id,
      side,
      path: tab?.path ?? HOME_PATH,
    });
  }

  async function runHistory(direction: "undo" | "redo") {
    const scope = historyScope();
    try {
      const done = await backend.history[direction](scope);
      if (!done) notify({ title: direction === "undo" ? "Nothing to undo" : "Nothing to redo" });
    } catch (error) {
      // The runtime's message only says the step no longer applies; the cause says why.
      const cause = isLydieError(error)
        ? (error.details as { cause?: unknown } | undefined)?.cause
        : undefined;
      const message = error instanceof Error ? error.message : String(error);
      notify({
        title: direction === "undo" ? "Could not undo" : "Could not redo",
        description: typeof cause === "string" && cause ? `${message}. ${cause}` : message,
        kind: "error",
      });
    }
  }

  const disposers: (() => void)[] = [];
  if (platform.appLock) {
    disposers.push(platform.appLock.onChange((state) => (appLockEnabled = state.enabled)));
  }
  for (const command of coreCommands) disposers.push(contributions.add("command", "core", command));

  // Plugins
  // Each plugin's registrations are its own list: removed together when the window closes, when
  // `activate` throws and when a plugin that loads later reports that it could not (`ctx.fail`).

  const recordError = (plugin: PluginDef, error: unknown, what: string) => {
    const err = error instanceof Error ? error : new Error(String(error));
    console.error(`Plugin ${plugin.id} ${what}`, err);
    pluginErrors.set((list) => [...list, { pluginId: plugin.id, error: err }]);
  };

  // Why a contribution cannot be registered, or null: ids are unique per kind (the first one
  // stays), and commands are named after their plugin.
  const refusal = (kind: ContributionKind, def: { id?: unknown }, pluginId: string) => {
    const id = typeof def.id === "string" ? def.id : null;
    if (id === null) return null;
    if (kind === "command" && !id.startsWith(`${pluginId}.`)) {
      return `Command ${id} is not named after its plugin (${pluginId}.…)`;
    }
    const taken = contributions.list(kind).find((c) => (c as { id?: unknown }).id === id);
    return taken ? `Its ${kind} ${id} is already registered by ${taken.pluginId}` : null;
  };

  const activated = new Set<string>();
  // The plugins that run, then what the ones that are off show of themselves (`whenOff`).
  const off = available.filter((p) => p.whenOff && !options.plugins.some((on) => on.id === p.id));
  for (const plugin of [...options.plugins, ...off]) {
    const run = off.includes(plugin) ? plugin.whenOff! : plugin.activate;
    if (activated.has(plugin.id) || plugin.id === SHARED_STORAGE_AREA) {
      recordError(
        plugin,
        new Error(`Another plugin already has the id ${plugin.id}`),
        "was not started",
      );
      continue;
    }
    activated.add(plugin.id);
    const scoped = appFor(plugin.id);
    const own: (() => void)[] = [];
    let failed = false;
    const rollback = () => {
      for (const off of own.splice(0).reverse()) {
        try {
          off();
        } catch (error) {
          console.error(`Plugin ${plugin.id} failed to clean up`, error);
        }
      }
    };
    const fail = (error: unknown) => {
      if (failed) return;
      failed = true;
      rollback();
      recordError(plugin, error, "failed to start");
      // Settings asked for while their code was loading: an overlay that never shows blocks bare keys.
      if (plugin.id === "settings") shared.overlays.close("settings");
      // An essential plugin is part of the app the person relies on: say so. Others are quiet
      // (Settings → Plugins shows it).
      if (plugin.essential) {
        notify({
          title: `${plugin.name} could not start`,
          description: error instanceof Error ? error.message : String(error),
          kind: "error",
        });
      }
    };
    const register =
      <K extends ContributionKind>(kind: K) =>
      (def: Contributions[K]) => {
        if (failed) return () => {};
        const problem = refusal(kind, def as { id?: unknown }, plugin.id);
        if (problem) {
          recordError(plugin, new Error(problem), "registered a contribution it may not");
          return () => {};
        }
        const off = contributions.add(kind, plugin.id, scopeContribution(kind, def, scoped));
        own.push(off);
        return off;
      };
    const ctx: PluginContext = {
      plugin: { id: plugin.id, name: plugin.name },
      app: scoped,
      fail,
      commands: { register: register("command") },
      views: { register: register("view") },
      sidebar: { register: register("sidebar") },
      navigation: { register: register("navigation") },
      panels: { register: register("panel") },
      statusBar: { register: register("statusBar") },
      settings: { register: register("settings") },
      overlays: { register: register("overlay") },
      documentMenu: { register: register("documentMenu") },
      links: { register: register("link") },
      editor: { register: register("editor") },
      workspaceMenu: { register: register("workspaceMenu") },
      documents: { register: register("documentSlot") },
      documentTree: { register: register("documentTree") },
      importers: { register: register("importer") },
      home: { register: register("home") },
      layers: { register: register("layer") },
      notices: { register: register("notice") },
    };
    try {
      const cleanup = run(ctx);
      if (typeof cleanup === "function") {
        if (failed) cleanup();
        else own.push(cleanup);
      }
    } catch (error) {
      fail(error);
    }
    disposers.push(rollback);
  }

  // Seed the pool with what is visible.
  for (const group of groupsOf(windowOf().root))
    if (group.activeTabId) pool.touch(group.activeTabId);
  syncPool();
  disposers.push(layout.subscribe(syncPool));

  // Documents that go to the trash
  // Every document a tab of this window shows is watched (one row, no body). When one that was live
  // goes to the trash, from here or elsewhere, its tabs go back, else to its parent, else to a new
  // tab page. A document opened from the trash was never live here, so it stays, with its banner.
  // A page reached that way may have been trashed with it (deleting a folder): it is left too.
  // unseen: not loaded yet, or in the trash since it was opened. leaving: trashed while live here
  // (or landed on), its tabs on their way out. left: they went.
  type Watched = {
    off: () => void;
    check: () => void;
    status: "unseen" | "live" | "leaving" | "left";
  };
  const watched = new Map<string, Watched>();
  const landed = new Set<string>();
  let watchedRoot: unknown = null;

  const leave = async (id: string, entry: Watched, parentId: string | null) => {
    const parent = parentId
      ? (await backend.query("doc.get", { id: parentId }).catch(() => []))[0]
      : undefined;
    // Restored meanwhile (undo), or no tab shows it any more.
    if (watched.get(id) !== entry || entry.status !== "leaving") return;
    entry.status = "left";
    const fallback = parent && !parent.document.deletedAt ? docPath(parent.document.id) : HOME_PATH;
    const showing = () =>
      [...groupsOf(windowOf().root)].flatMap((g) =>
        g.tabs.filter((t) => docIdOf(t.path) === id).map((t) => t.id),
      );
    const tabIds = showing();
    layout.dispatch({ type: "leaveDocs", ids: [id], fallback: { [id]: fallback }, windowId });
    syncWatched();
    for (const tabId of tabIds) {
      const landedOn = docIdOf(layout.getTab(tabId)?.path);
      if (!landedOn) continue;
      landed.add(landedOn);
      watched.get(landedOn)?.check();
    }
  };

  const watch = (id: string) => {
    const handle = backend.live("doc.get", { id });
    const entry: Watched = { off: () => {}, check: () => {}, status: "unseen" };
    const check = () => {
      const row = handle.getSnapshot().data[0];
      if (!row) return;
      if (!row.document.deletedAt) {
        entry.status = "live";
        landed.delete(id);
      } else if (entry.status === "live" || (landed.has(id) && entry.status !== "leaving")) {
        entry.status = "leaving";
        landed.delete(id);
        void leave(id, entry, row.document.parentId);
      }
    };
    watched.set(id, entry);
    entry.check = check;
    entry.off = handle.subscribe(check);
    check();
  };

  function syncWatched() {
    const root = windowOf().root;
    if (root === watchedRoot) return;
    watchedRoot = root;
    const ids = new Set<string>();
    for (const group of groupsOf(root))
      for (const tab of group.tabs) {
        const id = docIdOf(tab.path);
        if (id) ids.add(id);
      }
    for (const [id, entry] of watched) {
      if (ids.has(id)) continue;
      entry.off();
      watched.delete(id);
      landed.delete(id);
    }
    for (const id of ids) if (!watched.has(id)) watch(id);
  }
  syncWatched();
  disposers.push(layout.subscribe(syncWatched), () => {
    for (const entry of watched.values()) entry.off();
    watched.clear();
  });

  // The first keys of a sequence pressed so far ("G" of "G H"), and when the last one was.
  let pending: { keys: PressedKey[]; at: number } | null = null;

  const handleKey = (event: KeyboardEvent): boolean => {
    if (event.isComposing || MODIFIER_KEYS.has(event.key)) return false;
    const prefix = pending && Date.now() - pending.at < SEQUENCE_MS ? pending.keys : [];
    pending = null;
    // A confirm is modal, as window.confirm was: no commands until it is answered.
    if (confirms.get().length > 0) return false;
    if (browserTab && isBrowserShortcut(event, mac)) return false;
    const inText = inTextField(event.target);
    // Bare keys type, select in lists or act in dialogs; held down they would repeat.
    const bareBlocked =
      inText || event.repeat || overlay.get() !== null || inKeyedWidget(event.target);
    const pressed: PressedKey = {
      key: event.key,
      code: event.code,
      metaKey: event.metaKey,
      ctrlKey: event.ctrlKey,
      shiftKey: event.shiftKey,
      altKey: event.altKey,
    };
    // A key that continues a sequence wins; otherwise it is read on its own.
    for (const keys of prefix.length ? [[...prefix, pressed], [pressed]] : [[pressed]]) {
      let started = false;
      for (const command of allCommands()) {
        for (const binding of keymap.bindings(command.id, command.keybinding)) {
          const steps = keySequence(binding);
          if (steps.length < keys.length) continue;
          if (!keys.every((key, i) => matchesKeybinding(key, steps[i]!, mac))) continue;
          if (isBareKey(binding) && bareBlocked) continue;
          const allowed = command.inText ?? firesInText(binding);
          // Undo/redo inside a text field belong to the field (ProseMirror history, native undo).
          if (inText && !allowed) return false;
          if (event.defaultPrevented) return false;
          if (command.when && !command.when(app)) continue;
          if (steps.length > keys.length) {
            started = true;
            continue;
          }
          event.preventDefault();
          void runCommand(command.id, undefined, "keybinding");
          return true;
        }
      }
      if (started) {
        pending = { keys, at: Date.now() };
        event.preventDefault();
        return true;
      }
    }
    return false;
  };

  return {
    app,
    bridge,
    backend,
    platform,
    layout,
    windowId,
    contributions,
    keymap,
    pool,
    shell,
    overlay,
    toasts,
    confirms,
    tabTints,
    pluginErrors,
    mac,
    dispatch,
    open,
    firstScreen,
    subscribeLayout: (listener) => layout.subscribe(listener),
    getLayout: () => layout.getState(),
    attachWindowHistory(history) {
      windowHistory = history;
      return () => {
        if (windowHistory === history) windowHistory = null;
      };
    },
    attachLinks(next) {
      links = next;
      return () => {
        if (links === next) links = null;
      };
    },
    handleKey,
    tabInfo,
    dispose() {
      held?.drop();
      offStorage?.();
      keymap.close();
      for (const off of disposers.splice(0).reverse()) off();
      for (const request of confirms.get()) request.resolve(false);
    },
  };
}
