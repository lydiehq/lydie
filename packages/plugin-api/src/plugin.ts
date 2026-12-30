// What a plugin is and what it can contribute. The host (`@lydie/app`) implements `PluginContext`
// and `AppApi`. Plugins run in the app's own JavaScript context and only built-in ones are loaded:
// each gets an `AppApi` of its own (`ctx.app`, and `useApp()` inside its contributions) with its
// own storage and only the capabilities it declares (`PluginDef.permissions`). That is least
// privilege among built-ins, not a security boundary; it is the seam a future loader of other
// plugins builds on (asking the person to grant the declared permissions). Untrusted code would
// need a different mechanism for UI contributions (React components, editor extensions), which
// run in the page itself.
import type { ChildEntry, TabPath } from "@lydie/contract";
import type { AnyExtension, Editor, JSONContent, SlashCommandItem } from "@lydie/editor";
import type { ComponentType, ReactNode } from "react";

import type { ImporterDef } from "./import/plan.ts";
import type {
  AppCore,
  CommandBase,
  CommandInfoBase,
  CommandRun,
  Disposable,
  DocumentMenuItemBase,
  DocumentOutline,
  DocumentRef,
  DocumentSlotBase,
  DocumentTreeDropTarget,
  DocumentTreeSpace,
  HomeLeadBase,
  LayerBase,
  LinkRendererBase,
  OverlayBase,
  PanelBase,
  PluginPermission,
  SettingsPageBase,
  SettingsSectionBase,
  SidebarSectionBase,
  StatusItemBase,
  TabInfo,
  ViewBase,
  WorkspaceMenuItemBase,
} from "./plugin-core.ts";

export { DRAG_TYPES } from "./plugin-core.ts";
export type * from "./plugin-core.ts";

export type CommandContext = CommandRun<AppApi>;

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

export type CommandDef = CommandBase<AppApi> & {
  // Shown in the command palette, e.g. `<FileNewRegular />` (sized by the palette).
  icon?: ReactNode;
  // The palette shows these as a page of their own, and `run` gets the chosen one's id as
  // `args`. Run any other way (a keybinding), `args` is undefined and the command asks its own
  // way, such as a picker on the page.
  choices?: CommandChoices;
};

export type CommandInfo = CommandInfoBase & {
  icon?: ReactNode;
  choices?: CommandChoices;
};

export type ViewProps = { tab: TabInfo };

export type ViewDef = ViewBase<AppApi> & {
  component: ComponentType<ViewProps>;
  tabTitle?: ComponentType<{ path: TabPath }>;
  // Shown before `title` in the tab (a `tabTitle` draws its own).
  icon?: ReactNode;
};

export type SidebarSectionAction = {
  label: string;
  icon: ReactNode;
  run(app: AppApi): void | Promise<void>;
};

export type SidebarSectionDef = SidebarSectionBase & {
  // Buttons beside the title, shown while the section is hovered (e.g. "New document").
  actions?: readonly SidebarSectionAction[];
  component: ComponentType;
};

// A row under Home in the sidebar, for a plugin with a page of its own.
export type NavigationEntryDef = {
  id: string;
  title: string;
  icon: ReactNode;
  // The page it opens, one the plugin also registers with `ctx.views` ("/tasks").
  path: TabPath;
  // Among the navigation entries (default 100); ties in registration order.
  order?: number;
  // A small count at the right of the row; renders nothing for none.
  badge?: ComponentType;
};

export type PanelDef = PanelBase & {
  icon?: ReactNode;
  component: ComponentType<{ activeTab: TabInfo | null }>;
};

export type StatusItemDef = StatusItemBase & {
  component: ComponentType;
};

// A section of a settings page, for the settings' search: `title` is its `SettingsSection`'s, or
// that of another element marked `data-settings-section` (a row of a list).
export type SettingsSectionDef = SettingsSectionBase<AppApi>;

export type SettingsPageDef = SettingsPageBase<AppApi> & {
  icon?: ReactNode;
  // `path`: what follows the page id in the URL (`/settings/<id>/<path>`), e.g. an open row.
  component: ComponentType<{ path: string | null; navigate(path: string | null): void }>;
};

// A section of the workspace switcher's menu (the sidebar's top-left button).
export type WorkspaceMenuItemDef = WorkspaceMenuItemBase & {
  component: ComponentType<{ close(): void }>;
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
export type OverlayDef = OverlayBase & {
  // `standalone`: the overlay is the whole window (the desktop's quick-capture panel), so it
  // draws its content without a dialog around it; closing it hides the window.
  component: ComponentType<{ close(): void; props: unknown; standalone?: boolean }>;
};

export type DocumentMenuItemDef = DocumentMenuItemBase<AppApi> & {
  // Shown before the label in the page's ••• menu.
  icon?: ReactNode;
  // What the item opens beside the menu of a document in a list (the tree, Home, a collection's
  // rows) instead of running, e.g. a picker. Such an item is left out of the page's own ••• menu,
  // where the page shows the same thing; the palette still calls `run`.
  submenu?: ComponentType<{ doc: DocumentRef; close(): void }>;
};

export const documentMenuLabel = (def: Pick<DocumentMenuItemDef, "label">, doc: DocumentRef) =>
  typeof def.label === "function" ? def.label(doc) : def.label;

// Renders a wiki-link or embed target the default renderer does not handle (e.g. a URL embed).
// "preview": the hover card for a link (`HoverPreview`); targets are written as in a wiki link
// (`Note#Heading`), or `doc:<id>[#heading|#^block]` for a known document.
export type LinkRendererDef = LinkRendererBase & {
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
  // The extensions and the overlay also go into an editor that is not a page's (quick capture's
  // box), where `docId` is "" and there is no tab. Leave it out for what needs a page.
  anywhere?: boolean;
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
export type DocumentSlotDef = DocumentSlotBase & {
  component: ComponentType<DocumentSlotProps>;
};

// Editor facilities (Markdown ⇄ editor document, provided by the host)

export type ParsedDocument = {
  // Editor content (ProseMirror JSON).
  content: JSONContent;
  // Opaque parse of the source; pass back to `toMarkdown` so untouched bytes are preserved.
  source: unknown;
};

// A node of a document as `toHtml` shows it to `override`: its type's name in the editor's schema
// ("embed", "mathBlock"), its attributes and its text.
export type HtmlNode = { type: string; attrs: Record<string, unknown>; text: string };

export type HtmlOptions = {
  // URL for a wiki link's target (title or path as written), or null for plain text.
  resolveLink?: (target: string) => string | null;
  // Where an image or file reference points: undefined leaves it as written, null drops it.
  resolveAsset?: (src: string) => string | null | undefined;
  // What a span of inline code shows instead of itself, as plain text (undefined keeps the code).
  inlineCode?: (text: string) => string | undefined;
  // What a node becomes instead of the usual HTML (undefined keeps that). Inserted as is: escape
  // whatever comes from content with `escapeHtml`.
  override?: (node: HtmlNode) => string | undefined;
};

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
  // A body as HTML that is safe to insert: built from the parsed document, every text and
  // attribute escaped, raw HTML shown as text. The classes are the editor's.
  toHtml(markdown: string, options?: HtmlOptions): string;
  escapeHtml(text: string): string;
  // LaTeX typeset as MathML, which needs no stylesheet or fonts; the source when it cannot be.
  mathHtml(latex: string, display: boolean): Promise<string>;
  // A Markdown file's frontmatter properties (null without any, or when it is not a YAML mapping)
  // and its body, which is what a document stores.
  splitFrontmatter(markdown: string): { properties: Record<string, unknown> | null; body: string };
  extensions(): AnyExtension[];
  slashItems(): readonly SlashCommandItem[];
};

export type AppApi = AppCore & {
  commands(): readonly CommandInfo[];
  editor: EditorFacilities;
};

// What the home page (the new-tab page) leads with, in place of its box to find or create a
// page: the first one whose `when` allows it, by `order`. The rest of the page (where the person
// was) stays under it.
export type HomeLeadDef = HomeLeadBase<AppApi> & {
  component: ComponentType<{ tab: TabInfo }>;
};

// Something over the whole window that is always there, whatever the tabs show (small chats
// docked in a corner). It places itself (`fixed`); it should take no room while it has nothing
// to show.
export type LayerDef = LayerBase & {
  component: ComponentType;
};

// A small card at the bottom of the sidebar (`SidebarNotice` from the UI kit) for something worth
// knowing that needs no room in the content. The sidebar shows one at a time: the lowest `order`
// in front, the rest tucked behind it. The component renders nothing while it has nothing to say.
export type NoticeDef = {
  id: string;
  order?: number;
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
  navigation: { register(def: NavigationEntryDef): Disposable };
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
  notices: { register(def: NoticeDef): Disposable };
};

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
  // Not out yet: the apps load it for a Lydie admin only (`AccountUser.admin`), and the host
  // marks what it adds to the sidebar and the settings with an "Admin" badge.
  adminOnly?: boolean;
  // Runs in place of `activate` while an `optIn` plugin is off, for the way in only: a settings
  // page with its switch, a notice that offers it. `app.plugins.setEnabled` takes the plugin's
  // own id without the "plugins" permission.
  whenOff?(ctx: PluginContext): void | Disposable;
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
  navigation: NavigationEntryDef;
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
  notice: NoticeDef;
};

export type ContributionKind = keyof Contributions;

// A contribution with the plugin that made it (for error boundaries and attribution).
export type Contributed<K extends ContributionKind> = Contributions[K] & { pluginId: string };
