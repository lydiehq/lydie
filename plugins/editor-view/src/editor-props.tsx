// What a page's editor and the editors drawn inside its embeds (synced blocks) share: the `/` and
// `[[` menus, following links, the selection toolbar, the block handle and its menu, and embeds.
import {
  atTop,
  ContributionBoundary,
  docPath,
  linkStyleOf,
  linkTargetFor,
  markdownHref,
  turnIntoSyncedBlock,
  useApp,
  useBackend,
  useContributions,
  useOps,
} from "@lydie/plugin-api";
import type {
  AppApi,
  Backend,
  EmbeddedBodyProps,
  EmbedHost,
  SlashCommandItem,
} from "@lydie/plugin-api";
import { defaultSlashItems } from "@lydie/plugin-api/editor";
import type {
  BlockMenuProps,
  Editor,
  EmbedRenderProps,
  LydieEditorProps,
  WikiLinkSuggestion,
} from "@lydie/plugin-api/editor";
import {
  BlockHandleMenu,
  CommandList,
  DocumentThumbnailIcon,
  DragHandleGrip,
  TableHandleMenu,
} from "@lydie/plugin-api/ui";
import { createContext, use } from "react";
import type { ComponentType, MouseEvent, RefObject } from "react";

import { BubbleMenu } from "./BubbleMenu.tsx";
import { rankSlash, recordSlashUse } from "./slash-ranking.ts";
import type { SlashRecents } from "./slash-ranking.ts";

const SLASH_RECENTS = "slash-recents";

// The `/` menu: the editor's blocks and every plugin's items, each recording its use.
function slashItems(app: AppApi): SlashCommandItem[] {
  return [...defaultSlashItems, ...app.editor.slashItems()].map((item) => ({
    ...item,
    run: (editor: Editor) => {
      const recents = app.storage.get<SlashRecents>(SLASH_RECENTS) ?? {};
      app.storage.set(SLASH_RECENTS, recordSlashUse(recents, item.id, Date.now()));
      // A plugin's item that throws would escape the editor's key handler: say so instead.
      try {
        item.run(editor);
      } catch (error) {
        app.notify({
          title: `${item.title} failed`,
          description: error instanceof Error ? error.message : String(error),
          kind: "error",
        });
      }
    },
  }));
}

// Remembers the modifier keys of the last pointer press, for links the editor opens.
let lastGesture = { metaKey: false, ctrlKey: false, shiftKey: false, altKey: false, button: 0 };

export function rememberGesture(event: MouseEvent) {
  lastGesture = {
    metaKey: event.metaKey,
    ctrlKey: event.ctrlKey,
    shiftKey: event.shiftKey,
    altKey: event.altKey,
    button: event.button,
  };
}

// The page a link's target names as a title: its last path segment, without `.md`.
function linkTitle(target: string): string {
  return target.split("/").at(-1)?.replace(/\.md$/i, "") ?? target;
}

// The document a wiki link in `fromId` opens, null when there is none. The saved link carries the
// runtime's resolution; a link typed since the last save falls back to a title search.
async function wikiLinkTarget(
  backend: Backend,
  fromId: string,
  target: string,
): Promise<string | null> {
  const key = (ref: string) =>
    ref
      .replace(/#.*$/, "")
      .replace(/\.(md|base)$/i, "")
      .trim()
      .toLowerCase();
  try {
    const saved = (await backend.query("doc.links", { id: fromId })).find(
      (l) => key(l.targetRef) === key(target),
    );
    if (saved) return saved.target?.id ?? null;
    const title = linkTitle(target).toLowerCase();
    const hits = await backend.query("doc.search", {
      workspaceId: backend.info.workspaceId,
      text: linkTitle(target),
      limit: 20,
    });
    return hits.find((h) => h.title.toLowerCase() === title)?.id ?? null;
  } catch {
    return null;
  }
}

// The pages whose editors an embed is drawn inside (EmbedHost.within).
const Within = createContext<readonly string[]>([]);

// `![[target]]`: the first plugin embed renderer that takes the target.
function EmbedSlot({
  embed,
  sourceId,
  Body,
}: {
  embed: EmbedRenderProps;
  sourceId: string;
  Body: ComponentType<EmbeddedBodyProps>;
}) {
  const renderers = useContributions("link");
  const outer = use(Within);
  const within = [...outer, sourceId];
  const renderer = renderers.find((r) => r.kind === "embed" && r.match(embed.target));
  if (!renderer) return <span className="text-gray-500">{`![[${embed.target}]]`}</span>;
  const host: EmbedHost = {
    within,
    Body,
    selected: embed.selected,
    editable: embed.editable,
    replaceWith: embed.replaceWith,
  };
  return (
    <Within value={within}>
      <ContributionBoundary pluginId={renderer.pluginId} label="Embed" compact>
        <renderer.component target={embed.target} sourceId={sourceId} host={host} />
      </ContributionBoundary>
    </Within>
  );
}

// The block handle's menu, with the editor's shortcuts ("Mod-Shift-ArrowUp") as this platform
// writes them, and "Synced block" among what a block can be turned into.
function BlockMenu({
  app,
  menu,
  editorRef,
  docId,
}: {
  app: AppApi;
  menu: BlockMenuProps;
  editorRef: RefObject<Editor | null>;
  docId: string;
}) {
  const syncable = menu.embed === null;
  return (
    <BlockHandleMenu
      {...menu}
      label={menu.embed && /\.base(#|$)/i.test(menu.embed) ? "Collection" : menu.label}
      turnInto={
        syncable
          ? [
              ...menu.turnInto,
              {
                id: "syncedBlock",
                label: "Synced block",
                onAction: () => {
                  const editor = editorRef.current;
                  if (!editor || editor.isDestroyed) return;
                  void turnIntoSyncedBlock(app, editor, docId).catch((error: unknown) =>
                    app.notify({
                      title: "Could not make a synced block",
                      description: error instanceof Error ? error.message : String(error),
                      kind: "error",
                    }),
                  );
                },
              },
            ]
          : menu.turnInto
      }
      actions={menu.actions.map(({ shortcut, ...action }) => ({
        ...action,
        ...(shortcut ? { shortcut: app.formatKeybinding(shortcut.replaceAll("-", "+")) } : {}),
      }))}
    />
  );
}

// The editor props for page `id` that do not depend on how its body is kept.
export function useSharedEditorProps({
  id,
  tabId,
  editorRef,
  Body,
}: {
  id: string;
  tabId: string | null;
  editorRef: RefObject<Editor | null>;
  // The editor drawn inside a whole-page embed.
  Body: ComponentType<EmbeddedBodyProps>;
}): Partial<LydieEditorProps> {
  const app = useApp();
  const ops = useOps();
  const backend = useBackend();

  const searchDocuments = async (query: string): Promise<WikiLinkSuggestion[]> => {
    const q = query.trim();
    if (!q) return [];
    const hits = await backend.query("doc.search", {
      workspaceId: backend.info.workspaceId,
      text: q,
      limit: 8,
    });
    const lower = q.toLowerCase();
    const sorted = hits
      .filter((h) => h.id !== id)
      .sort(
        (a, b) =>
          Number(b.title.toLowerCase().startsWith(lower)) -
          Number(a.title.toLowerCase().startsWith(lower)),
      );
    // In a folder window, links follow its settings (format and path), read now so a change in
    // Settings applies to the next link.
    const style = linkStyleOf(app);
    if (!style) return sorted.map((h) => ({ target: h.title, title: h.title }));
    return Promise.all(
      sorted.map(async (h) => {
        const target = await linkTargetFor(backend, id, h.id, style.path);
        return {
          target,
          title: h.title,
          ...(target !== h.title ? { description: target } : {}),
          ...(style.format === "markdown" ? { href: markdownHref(target) } : {}),
        };
      }),
    );
  };

  // Mod-Alt-9 and the `+` menu: a child of this page, first among its children, linked as the
  // folder's settings say.
  const createSubPage = async (title: string): Promise<WikiLinkSuggestion> => {
    const workspaceId = backend.info.workspaceId;
    const name = title.trim().slice(0, 255) || "Untitled";
    const created = await ops.doc.create({
      workspaceId,
      parentId: id,
      title: name,
      ...(await atTop(backend, workspaceId, id)),
    });
    const style = linkStyleOf(app);
    if (!style) return { target: name, title: name };
    const target = await linkTargetFor(backend, id, created.id, style.path);
    return {
      target,
      title: name,
      ...(style.format === "markdown" ? { href: markdownHref(target) } : {}),
    };
  };

  const openWikiLink = async (attrs: { target: string; heading?: string | null }) => {
    // Without the links plugin: Mod-click follows (as Obsidian does while editing).
    const mode = app.modeFor(lastGesture, "edit");
    let docId = await wikiLinkTarget(backend, id, attrs.target);
    if (!docId) {
      const created = await ops.doc.create({
        workspaceId: backend.info.workspaceId,
        title: linkTitle(attrs.target),
      });
      docId = created.id;
    }
    app.open(docPath(docId, { heading: attrs.heading ?? undefined }), { mode });
  };

  return {
    slashItems: slashItems(app),
    filterSlashItems: (items, query) =>
      rankSlash(items, query, app.storage.get<SlashRecents>(SLASH_RECENTS) ?? {}),
    renderSlashMenu: (menu) => <CommandList aria-label="Insert block" {...menu} />,
    searchDocuments,
    createSubPage,
    renderWikiLinkMenu: (menu) => (
      <CommandList
        aria-label="Link to document"
        emptyLabel="No matching documents"
        {...menu}
        items={menu.items.map((item) => ({
          // The `+` menu's "new page" entry can share its title with a hit.
          id: item.create ? `new:${item.target}` : item.target,
          title: item.title ?? item.target,
          ...(item.description ? { description: item.description } : {}),
          icon: <DocumentThumbnailIcon size="sm" />,
        }))}
      />
    ),
    onOpenWikiLink: (attrs) => void openWikiLink(attrs),
    bubbleMenu: (editor) => <BubbleMenu editor={editor} docId={id} tabId={tabId} />,
    dragHandle: (block) => <DragHandleGrip label={block?.label} />,
    renderTableHandle: (handle) => <TableHandleMenu {...handle} />,
    renderBlockMenu: (menu) => <BlockMenu app={app} menu={menu} editorRef={editorRef} docId={id} />,
    renderEmbed: (embed) => <EmbedSlot embed={embed} sourceId={id} Body={Body} />,
  };
}

// For the read-only copy a page shows while its collaborative body loads.
export function useReadOnlyEmbeds(
  id: string,
  Body: ComponentType<EmbeddedBodyProps>,
): LydieEditorProps["renderEmbed"] {
  return (embed) => <EmbedSlot embed={{ ...embed, editable: false }} sourceId={id} Body={Body} />;
}
