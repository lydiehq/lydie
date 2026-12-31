import {
  atTop,
  ContributionBoundary,
  createUnsavedText,
  cutText,
  docIdOf,
  docPath,
  DOCUMENT_PINNED_X,
  DocumentScrollerProvider,
  DocumentSlots,
  linkStyleOf,
  linkTargetFor,
  markdownHref,
  PAGE_WIDTH_TRANSITION_MS,
  pageColumnClass,
  pageFullWidthOf,
  pageIconOf,
  parseDocPath,
  useApp,
  useBackend,
  useContributions,
  useIsDatabase,
  useObservable,
  useOps,
  useQuery,
  useQuerySelect,
  useTabStateSnapshot,
} from "@lydie/plugin-api";
import type {
  AppApi,
  Backend,
  DocWithBody,
  JSONContent,
  ParsedDocument,
  SlashCommandItem,
  ViewProps,
} from "@lydie/plugin-api";
import { defaultSlashItems, Extension, LydieEditor } from "@lydie/plugin-api/editor";
import type { BlockMenuProps, Editor, WikiLinkSuggestion } from "@lydie/plugin-api/editor";
import { useCollabDocument } from "@lydie/plugin-api/hosted";
import {
  AddBlockGlyph,
  BlockHandleHint,
  BlockHandleMenu,
  Button,
  CodeBlockToolbar,
  CommandList,
  DocumentThumbnailIcon,
  DragHandleGrip,
  EmptyState,
  ErrorState,
  LoadingState,
  NoAccessIllustration,
  NotFoundIllustration,
  StatusBanner,
  TableHandleMenu,
} from "@lydie/plugin-api/ui";
import { useEffect, useLayoutEffect, useRef, useState, useSyncExternalStore } from "react";
import type { KeyboardEvent, RefObject } from "react";

import { BodySaver } from "./body-save.ts";
import { Breadcrumbs } from "./Breadcrumbs.tsx";
import { BubbleMenu } from "./BubbleMenu.tsx";
import { ConflictBanner, EXTERNAL, UnsavedBanner, useFileSession } from "./file-session.tsx";
import { FindBar } from "./FindBar.tsx";
import { PageMenu, shownFullWidth } from "./PageMenu.tsx";
import { rankSlash, recordSlashUse } from "./slash-ranking.ts";
import type { SlashRecents } from "./slash-ranking.ts";
import { TabIcon } from "./TabIcon.tsx";
import { clearTitleDraft, setTitleDraft, useTitleDraft } from "./title-drafts.ts";

// A banner runs over the room that comments keep at the right.
const ACROSS = "-mr-[var(--doc-margin,0px)]";

const SAVE_DELAY = 400;
// Renames wait for a pause in typing: each one is a write, and in a folder a file rename that
// rewrites the files linking to it.
const RENAME_DELAY = 400;

export function DocTabTitle({ path }: { path: string }) {
  const id = docIdOf(path);
  const stored = useQuerySelect("doc.get", id ? { id } : null, (s) =>
    s.data[0] ? s.data[0].document.title || "Untitled" : s.isLoading ? "" : "Not found",
  );
  // While the title is being typed, before the rename is written.
  const draft = useTitleDraft(id);
  const title = draft === null ? stored : draft || "Untitled";
  const icon = useQuerySelect("doc.get", id ? { id } : null, (s) =>
    pageIconOf(s.data[0]?.document.properties),
  );
  // Undefined until the document is here: only a document that exists takes an icon.
  const parentId = useQuerySelect(
    "doc.get",
    id ? { id } : null,
    (s) => s.data[0]?.document.parentId,
  );
  // The page's own icon, else the document or database icon (as in the sidebar).
  return (
    <>
      <TabIcon
        doc={id && parentId !== undefined ? { id, title: stored, parentId } : null}
        icon={icon}
      />
      <span className="truncate">{title}</span>
    </>
  );
}

export function DocView({ tab }: ViewProps) {
  const app = useApp();
  const route = parseDocPath(tab.path);
  const ops = useOps();
  const backend = useBackend();
  const { data, isLoading, error } = useQuery(
    "doc.get",
    route ? { id: route.id, includeBody: true } : null,
  );
  const entry = data[0];
  // Hosted, before the first download: a page that is not here may still be on its way. Only
  // that: the status changes with every pending operation.
  const arriving = useSyncExternalStore(
    backend.status.subscribe,
    () => backend.status.get().awaitingFirstSync === true,
  );
  const draftTitle = useTitleDraft(entry?.document.id ?? null);
  // A collection's own page: full width unless it says no, with a smaller head, so its views
  // get the window (`--page-pad` is the full-width padding everything in the page lines up on).
  const collection = useIsDatabase(entry?.document.id);
  const fullWidth = pageFullWidthOf(entry?.document.properties, collection);
  const shownId = entry?.document.id;
  useEffect(() => {
    if (shownId) shownFullWidth.set(shownId, fullWidth);
  }, [shownId, fullWidth]);
  const root = useWidthTransition(entry?.document.id ?? null, fullWidth);
  // In a host's panel (the collections' page panel) the bar is left to the host's own controls.
  const bare = useTabStateSnapshot()("bare") === true;
  if (!route) return null;
  if (error) return <ErrorState title="Could not open this document" error={error} />;
  if (!entry) {
    return isLoading || arriving ? (
      <LoadingState />
    ) : (
      <EmptyState
        className="h-full"
        title="This document does not exist"
        illustration={<NotFoundIllustration />}
        // Hosted: pages leave this device when they are deleted or access to them is removed.
        {...(app.workspace.mode === "synced"
          ? { description: "It was deleted, or your access to it was removed." }
          : {})}
      />
    );
  }
  const ref = {
    id: entry.document.id,
    title: draftTitle ?? entry.document.title,
    parentId: entry.document.parentId,
  };
  return (
    <div
      ref={root}
      // `isolate`: the bar's z-index stays inside the view, under a host's own controls.
      className="relative isolate flex min-h-0 grow flex-col data-collection:[--page-pad:3rem]"
      data-testid="doc-view"
      data-doc-id={route.id}
      data-full-width={fullWidth || undefined}
      data-collection={collection || undefined}
    >
      {/* The breadcrumbs start at the left and take the room the actions leave; a long trail
          truncates, as the actions never shrink. */}
      <div data-testid="page-bar" className="flex h-9 shrink-0 items-center gap-2 px-2">
        {!bare && (
          <>
            <Breadcrumbs doc={ref} />
            <div className="flex shrink-0 items-center gap-1">
              <DocumentSlots slot="actions" docId={route.id} />
              <PageMenu doc={ref} fullWidth={fullWidth} />
            </div>
          </>
        )}
      </div>
      {entry.document.deletedAt && (
        <StatusBanner
          kind="warning"
          action={
            <Button
              size="xs"
              variant="secondary"
              onPress={() => void ops.doc.restore({ id: route.id })}
            >
              Restore
            </Button>
          }
        >
          This document is in the trash.
        </StatusBanner>
      )}
      <DocEditor
        entry={entry}
        tabId={tab.id}
        heading={route.heading ?? null}
        blockId={route.blockId ?? null}
        active={tab.isActive}
        fullWidth={fullWidth}
        collection={collection}
      />
    </div>
  );
}

// Marks the view with `data-width-transition` while the page glides to or from full width
// (PAGE_WIDTH_TRANSITION). Only a toggle on the same page: another page opening in the tab snaps.
function useWidthTransition(
  docId: string | null,
  fullWidth: boolean,
): RefObject<HTMLDivElement | null> {
  const root = useRef<HTMLDivElement>(null);
  const shown = useRef({ docId, fullWidth });
  // A layout effect: the attribute is in place before the browser restyles for the new width.
  useLayoutEffect(() => {
    const before = shown.current;
    shown.current = { docId, fullWidth };
    const el = root.current;
    if (!el || docId === null || before.docId !== docId || before.fullWidth === fullWidth) return;
    el.dataset.widthTransition = "";
    // A little longer than the glide, so removing the transition cannot cut its last frame.
    const timer = setTimeout(
      () => delete el.dataset.widthTransition,
      PAGE_WIDTH_TRANSITION_MS + 50,
    );
    return () => {
      clearTimeout(timer);
      delete el.dataset.widthTransition;
    };
  }, [docId, fullWidth]);
  return root;
}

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

// `![[target]]`: the first plugin embed renderer that takes the target.
function EmbedSlot({
  target,
  sourceId,
  onTargetChange,
}: {
  target: string;
  sourceId: string;
  onTargetChange?: (target: string) => void;
}) {
  const renderers = useContributions("link");
  const renderer = renderers.find((r) => r.kind === "embed" && r.match(target));
  if (!renderer) return <span className="text-gray-500">{`![[${target}]]`}</span>;
  return (
    <ContributionBoundary pluginId={renderer.pluginId} label="Embed" compact>
      <renderer.component target={target} sourceId={sourceId} onTargetChange={onTargetChange} />
    </ContributionBoundary>
  );
}

// Mounted once per editor: what plugins draw beside it (link popovers, mention menus). They float,
// so one that crashes leaves nothing in the page (the console has the error) rather than an error
// box wherever the overlay happens to sit.
function EditorOverlays({
  editor,
  docId,
  tabId,
}: {
  editor: Editor;
  docId: string;
  tabId: string;
}) {
  const contributions = useContributions("editor");
  return (
    <>
      {contributions.map((c, i) =>
        c.overlay ? (
          <ContributionBoundary key={`${c.pluginId}:${i}`} pluginId={c.pluginId} fallback={null}>
            <c.overlay editor={editor} docId={docId} tabId={tabId} />
          </ContributionBoundary>
        ) : null,
      )}
    </>
  );
}

// Scrolls to a heading (by text) or a `^block` of the editor's document.
function scrollToTarget(editor: Editor, heading: string | null, blockId: string | null) {
  const children = [...editor.view.dom.children] as HTMLElement[];
  let el: HTMLElement | undefined;
  if (blockId) {
    const suffix = `^${blockId}`;
    const index = children.findIndex((c) => c.textContent?.trim().endsWith(suffix));
    el = children[index];
    if (el && el.textContent?.trim() === suffix && index > 0) el = children[index - 1];
  } else if (heading) {
    const wanted = heading.trim().toLowerCase();
    el = children.find(
      (c) =>
        /^H[1-6]$/.test(c.tagName) &&
        c.textContent
          ?.replace(/\s\^[A-Za-z0-9-]+$/, "")
          .trim()
          .toLowerCase() === wanted,
    );
  }
  if (!el) return;
  el.scrollIntoView({ block: "start" });
  el.setAttribute("data-flash", "true");
  setTimeout(() => el?.removeAttribute("data-flash"), 1200);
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

// Mod-Alt-9 and the `+` menu: a child of `parentId`, first among its children, linked as the
// folder's settings say. Outside the component: the React Compiler cannot compile conditionals
// inside a try/catch.
async function createChildPage(
  app: AppApi,
  ops: ReturnType<typeof useOps>,
  backend: Backend,
  parentId: string,
  title: string,
): Promise<WikiLinkSuggestion | null> {
  const workspaceId = backend.info.workspaceId;
  const name = cutText(title.trim(), 255) || "Untitled";
  try {
    const created = await ops.doc.create({
      workspaceId,
      parentId,
      title: name,
      ...(await atTop(backend, workspaceId, parentId)),
    });
    const style = linkStyleOf(app);
    if (!style) return { target: name, title: name };
    const target = await linkTargetFor(backend, parentId, created.id, style.path);
    return {
      target,
      title: name,
      ...(style.format === "markdown" ? { href: markdownHref(target) } : {}),
    };
  } catch (error) {
    app.notify({
      title: "Could not create the page",
      description: error instanceof Error ? error.message : String(error),
      kind: "error",
    });
    return null;
  }
}

function DocEditor({
  entry,
  tabId,
  heading,
  blockId,
  active,
  fullWidth,
  collection,
}: {
  entry: DocWithBody;
  tabId: string;
  heading: string | null;
  blockId: string | null;
  active: boolean;
  fullWidth: boolean;
  // A collection's own page: its views scroll with the page, in both directions
  // (`useDocumentScroller`).
  collection: boolean;
}) {
  const app = useApp();
  const ops = useOps();
  const backend = useBackend();
  const readTabState = useTabStateSnapshot();
  const id = entry.document.id;
  const markdown = entry.body?.markdown ?? "";
  // Hosted windows: the body is a collaborative document, saved by collab rather than here.
  const collab = useCollabDocument(id);
  const binding = collab === "loading" ? null : collab;
  // Made here with text, which the server has not given back as a shared page yet. What is typed in the empty
  // one meanwhile would end up beside it.
  const isUnsent = binding !== null && !binding.hasBody && markdown.trim() !== "";
  // Shared by the server, and its body never reached this device: empty is not what it says. A page
  // that opened to be written in stays so, also when the server gets it meanwhile.
  const access = useQuery("doc.access", binding && !binding.hasBody ? { id } : null);
  const isKnown = binding !== null && (binding.hasBody || !access.isLoading);
  const [writtenIn, setWrittenIn] = useState<string | null>(null);
  if (isKnown && writtenIn !== id && (binding.hasBody || !access.data[0]?.level)) setWrittenIn(id);
  const isComing = binding !== null && !binding.hasBody && !isUnsent && writtenIn !== id;
  // Someone who may comment but not edit still gets the selection toolbar's reading actions.
  const mayComment = useQuerySelect(
    "doc.access",
    binding?.readOnly ? { id } : null,
    (s) => s.data[0]?.level === "comment",
  );

  const [initial] = useState(() => app.editor.fromMarkdown(markdown));
  const parsed = useRef<ParsedDocument | null>(initial);
  const [content, setContent] = useState<JSONContent>(initial.content);
  const lastSaved = useRef(markdown);
  // Bodies this editor saved recently: the live query echoes each one, possibly after a newer save
  // went out; an echo is not someone else's change (taking it would reset the content and the
  // selection under the user's hands).
  const ours = useRef<string[]>([markdown]);
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const editorRef = useRef<Editor | null>(null);
  const [editor, setEditor] = useState<Editor | null>(null);
  const focusOnCreate = useRef(false);
  const titleRef = useRef<HTMLTextAreaElement>(null);
  // Shift-Tab with nothing to outdent goes back to the title (Enter and ArrowDown come from it).
  // Below the indent handler's priority, so lists and tab characters keep it.
  const [titleShortcut] = useState(() =>
    Extension.create({
      name: "focusTitle",
      priority: 50,
      addKeyboardShortcuts: () => ({
        "Shift-Tab": () => {
          const el = titleRef.current;
          if (!el) return false;
          el.focus();
          el.setSelectionRange(el.value.length, el.value.length);
          return true;
        },
      }),
    }),
  );
  const scroller = useRef<HTMLDivElement>(null);
  const scrollTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  // Folder vaults in Electron: edits go through the file bridge's session (LYD-196).
  const [saver] = useState(() => new BodySaver());
  const file = useFileSession(id, editorRef, () => saver.unsaved, !binding);
  const [dismissedConflict, setDismissedConflict] = useState<string | null>(null);
  // Why this shared page can only be read here, by the document it was said of.
  const [unfit, setUnfit] = useState<{ ydoc: unknown; reason: string } | null>(null);

  const write = (): Promise<void> | null => {
    if (binding) return null;
    const editor = editorRef.current;
    if (!editor || editor.isDestroyed || !parsed.current) return null;
    // Main has the document through the session's block patches: nothing to serialise here.
    if (file.active) return file.save();
    const next = app.editor.toMarkdown(parsed.current, editor.state.doc);
    if (next === lastSaved.current) return null;
    // The next save splices into this text, so it re-serialises only what changes from here on.
    // The save parsed it to verify it: this finds that parse (its content is never read).
    parsed.current = app.editor.fromMarkdown(next);
    ours.current = [...ours.current.slice(-9), next];
    return ops.doc.updateBody({ id, markdown: next }, { history: false }).then(() => {
      lastSaved.current = next;
    });
  };
  const save = () => {
    if (timer.current) clearTimeout(timer.current);
    timer.current = null;
    void saver.flush();
  };
  const saveRef = useRef(save);
  const fileRef = useRef(file);
  useLayoutEffect(() => {
    saver.connect(write, (error) =>
      app.notify({
        title: "Could not save",
        description: error instanceof Error ? error.message : String(error),
        kind: "error",
      }),
    );
    saveRef.current = save;
    fileRef.current = file;
  });

  // Someone else changed the body (another tab, an agent, the file bridge): take it if we have
  // no unsaved edits. A hidden tab (kept by the pool) takes it when it shows again: with the
  // same page open beside it, every save would otherwise reload the whole document there.
  const live = binding !== null;
  useEffect(() => {
    // With a file session, changes on disk arrive as steps instead; a collaborative editor has
    // the Yjs document as its content.
    if (live || file.active || !active) return;
    if (markdown === lastSaved.current || saver.unsaved) return;
    if (ours.current.includes(markdown)) return;
    saver.reset();
    lastSaved.current = markdown;
    ours.current = [markdown];
    parsed.current = app.editor.fromMarkdown(markdown);
    setContent(parsed.current.content);
  }, [markdown, app, file.active, live, active, saver]);

  useEffect(() => {
    const flush = () => saveRef.current();
    window.addEventListener("pagehide", flush);
    return () => {
      window.removeEventListener("pagehide", flush);
      flush();
      const editor = editorRef.current;
      if (editor && !editor.isDestroyed) {
        const { anchor, head } = editor.state.selection;
        app.setTabState(tabId, { selection: { anchor, head } });
      }
    };
  }, [app, tabId]);

  const opensAsCollection = useRef(collection);
  // Restore the scroll position (from the tab state bag), once there is a body to scroll.
  const bodyLoading = collab === "loading";
  useLayoutEffect(() => {
    const el = scroller.current;
    if (!el || bodyLoading) return;
    // A collection's views are not there yet: it would stop partway down the head.
    if (opensAsCollection.current) return;
    const scroll = readTabState("scroll");
    if (typeof scroll === "number") el.scrollTop = scroll;
  }, [readTabState, bodyLoading]);

  const onCreate = (editor: Editor) => {
    editorRef.current = editor;
    setEditor(editor);
    editor.on("update", ({ transaction }) => {
      if (!transaction.docChanged) return;
      fileRef.current.track(transaction);
      if (transaction.getMeta(EXTERNAL)) return;
      saver.edit();
      if (timer.current) clearTimeout(timer.current);
      timer.current = setTimeout(() => saveRef.current(), SAVE_DELAY);
    });
    editor.on("blur", () => saveRef.current());
    const selection = readTabState("selection") as { anchor?: number; head?: number } | undefined;
    if (selection && typeof selection.anchor === "number") {
      const size = editor.state.doc.content.size;
      const anchor = Math.min(selection.anchor, size);
      const head = Math.min(selection.head ?? anchor, size);
      editor.commands.setTextSelection({ from: anchor, to: head });
    }
    if (heading || blockId) scrollToTarget(editor, heading, blockId);
    if (focusOnCreate.current) {
      focusOnCreate.current = false;
      editor.commands.setTextSelection(1);
      editor.view.focus();
    }
    // Opened to write at once (a daily note).
    if (readTabState("focusEditor") === true) {
      app.setTabState(tabId, { focusEditor: null });
      if (!selection) editor.commands.setTextSelection(editor.state.doc.content.size);
      editor.view.focus();
      // A closing dialog hands focus back to its trigger a moment later: take it again unless the
      // user has moved on.
      for (const delay of [50, 250]) {
        setTimeout(() => {
          const lost = !document.activeElement || document.activeElement === document.body;
          if (lost && !editor.isDestroyed) editor.view.focus();
        }, delay);
      }
    }
  };

  // A new heading or block in the route (a link followed within this tab).
  const lastPart = useRef(`${heading}|${blockId}`);
  useEffect(() => {
    const key = `${heading}|${blockId}`;
    if (key === lastPart.current) return;
    lastPart.current = key;
    const editor = editorRef.current;
    if (editor && !editor.isDestroyed && (heading || blockId))
      scrollToTarget(editor, heading, blockId);
  }, [heading, blockId]);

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

  const createSubPage = (title: string) => createChildPage(app, ops, backend, id, title);

  const openWikiLink = async (attrs: { target: string; heading?: string | null }) => {
    // Without the links plugin: Mod-click follows.
    const mode = app.modeFor(lastGesture);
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

  if (binding?.unavailable) {
    const { session, isCutOff } = binding;
    return (
      <EmptyState
        className="h-full"
        title="You no longer have access to this page"
        illustration={<NoAccessIllustration />}
        description={
          isCutOff
            ? "Someone removed your access, or the page was deleted. What you wrote last was not sent: it is only on this device."
            : "Someone removed your access, or the page was deleted."
        }
        action={
          isCutOff ? (
            <Button onPress={() => void navigator.clipboard.writeText(session.text())}>
              Copy the text
            </Button>
          ) : undefined
        }
      />
    );
  }

  return (
    <div
      ref={scroller}
      // Overlays find the scroll container by this (no computed-style walk). One that puts
      // something beside the text (comments) sets `--doc-margin` for room on the right, and
      // `data-margin-moves` once the page is open: a page that opens with it is not to glide there.
      // A collection's page: `isolate` keeps its table's layers inside it.
      data-scroll-root=""
      className={`flex min-h-0 grow flex-col ${collection ? "isolate [container-type:size] overflow-auto" : "overflow-y-auto"} pr-[var(--doc-margin,0px)] motion-safe:data-margin-moves:transition-[padding] motion-safe:data-margin-moves:duration-200`}
      onScroll={(event) => {
        const top = event.currentTarget.scrollTop;
        if (scrollTimer.current) clearTimeout(scrollTimer.current);
        scrollTimer.current = setTimeout(() => app.setTabState(tabId, { scroll: top }), 250);
      }}
      onMouseDownCapture={(event) => {
        lastGesture = {
          metaKey: event.metaKey,
          ctrlKey: event.ctrlKey,
          shiftKey: event.shiftKey,
          altKey: event.altKey,
          button: event.button,
        };
      }}
    >
      {editor && !editor.isDestroyed && <FindBar editor={editor} tabId={tabId} />}
      {/* What scrolls. On a collection's page as wide as its widest part (a table), so that what is
          pinned to the left (the head here, the bar of views) stays there however far the table is
          scrolled sideways. Elsewhere these wrappers have no box. They are always there, so a page
          that becomes a collection (or stops being one) keeps the same tree and its editor is not
          remounted. */}
      <div className={collection ? "flex w-max min-w-full shrink-0 grow flex-col" : "contents"}>
        <div className={collection ? `${DOCUMENT_PINNED_X} shrink-0` : "contents"}>
          {binding?.readOnly && (
            <StatusBanner kind="info" className={ACROSS}>
              You can view this page but not edit it.
              {binding.isCutOff &&
                " What you wrote last was not sent: only you see it, on this device."}
            </StatusBanner>
          )}
          {/* Stays in view: whoever writes further down is the one it is for. */}
          {binding?.isUnsafe && (
            <StatusBanner kind="error" className={`sticky top-0 z-20 shrink-0 ${ACROSS}`}>
              What you write here cannot be saved on this device, which may be out of storage space.
              Keep this page open until you are online.
            </StatusBanner>
          )}
          {isUnsent && (
            <StatusBanner kind="info" className={ACROSS}>
              This page is still on its way to Lydie Cloud. You can edit it once it is there.
            </StatusBanner>
          )}
          {binding && !binding.readOnly && unfit && unfit.ydoc === binding.session.ydoc && (
            <StatusBanner kind="info" className={ACROSS}>
              This page has something this version of Lydie cannot show, so it cannot be edited
              here: {unfit.reason}.
            </StatusBanner>
          )}
          <UnsavedBanner id={id} className={`sticky top-0 z-20 shrink-0 ${ACROSS}`} />
          {file.conflict && file.conflict.at !== dismissedConflict && (
            <ConflictBanner
              docId={id}
              conflict={file.conflict}
              editorRef={editorRef}
              onDone={() => setDismissedConflict(file.conflict?.at ?? null)}
            />
          )}
          <div data-doc-head="" className={collection ? "" : "contents"}>
            <DocumentSlots slot="top" docId={id} />
            {/* The body's column (editor-content.css: `--page-text-width`, 1rem padding; full
                width: 5rem padding), so the text lines up. The title follows the text size, as
                the body. */}
            <div
              className={`${pageColumnClass(fullWidth)} pt-[calc(var(--doc-rem)*3)] in-data-collection:pt-3`}
            >
              <TitleField
                key={id}
                id={id}
                inputRef={titleRef}
                title={entry.document.title}
                autoFocus={active && readTabState("focusTitle") === true}
                onDone={() => {
                  app.setTabState(tabId, { focusTitle: null });
                  const editor = editorRef.current;
                  // Synchronously, so keys typed right after Enter land in the body (TipTap's focus
                  // command waits a frame).
                  if (editor && !editor.isDestroyed) {
                    editor.commands.setTextSelection(1);
                    editor.view.focus();
                  } else {
                    // The editor is not there yet: focus it as soon as it is.
                    focusOnCreate.current = true;
                    scroller.current?.querySelector<HTMLElement>("[data-doc-content]")?.focus();
                  }
                }}
              />
              <DocumentSlots slot="header" docId={id} />
            </div>
          </div>
        </div>
        <DocumentScrollerProvider value={collection ? scroller : null}>
          <DocumentSlots
            slot="body"
            docId={id}
            fallback={
              // Nothing meanwhile, not `markdown`: collaborative edits do not update a hosted page's
              // body row, so it can be out of date.
              collab === "loading" ? null : isComing ? (
                <LoadingState label="The text of this page has not reached this device yet" />
              ) : (
                <LydieEditor
                  key={isUnsent ? "unsent" : "body"}
                  aria-label="Document content"
                  content={content}
                  undoName={`${tabId}:${id}`}
                  editable={!isUnsent}
                  collab={
                    binding && !isUnsent
                      ? {
                          ydoc: binding.session.ydoc as never,
                          awareness: binding.session.awareness,
                          readOnly: binding.readOnly,
                          user: binding.session.user,
                          onFit: (fit) =>
                            setUnfit(
                              fit.fits || fit.reason === null
                                ? null
                                : { ydoc: binding.session.ydoc, reason: fit.reason },
                            ),
                        }
                      : undefined
                  }
                  onCreate={onCreate}
                  placeholder="Write something, or press / for commands"
                  slashItems={slashItems(app)}
                  filterSlashItems={(items, query) =>
                    rankSlash(items, query, app.storage.get<SlashRecents>(SLASH_RECENTS) ?? {})
                  }
                  renderSlashMenu={(menu) => <CommandList aria-label="Insert block" {...menu} />}
                  searchDocuments={searchDocuments}
                  createSubPage={createSubPage}
                  renderWikiLinkMenu={(menu) => (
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
                  )}
                  onOpenWikiLink={(attrs) => void openWikiLink(attrs)}
                  bubbleMenu={(editor) => <BubbleMenu editor={editor} docId={id} tabId={tabId} />}
                  bubbleMenuWhenReadOnly={mayComment}
                  dragHandle={(block) => <DragHandleGrip label={block?.label} />}
                  addBlockButton={<AddBlockGlyph />}
                  renderHandleHint={(hint) => <BlockHandleHint {...hint} />}
                  renderTableHandle={(handle) => <TableHandleMenu {...handle} />}
                  renderCodeBlockToolbar={(toolbar) => <CodeBlockToolbar {...toolbar} />}
                  renderBlockMenu={(menu) => <BlockMenu app={app} menu={menu} />}
                  extensions={[...app.editor.extensions(), titleShortcut]}
                  renderEmbed={({ target, onTargetChange }) => (
                    <EmbedSlot target={target} sourceId={id} onTargetChange={onTargetChange} />
                  )}
                  fullWidth={fullWidth}
                  className="grow"
                />
              )
            }
          />
        </DocumentScrollerProvider>
      </div>
      {editor && !editor.isDestroyed && <EditorOverlays editor={editor} docId={id} tabId={tabId} />}
    </div>
  );
}

// The block handle's menu, with the editor's shortcuts ("Mod-Shift-ArrowUp") as this platform
// writes them.
function BlockMenu({ app, menu }: { app: AppApi; menu: BlockMenuProps }) {
  return (
    <BlockHandleMenu
      {...menu}
      label={menu.embed && /\.base(#|$)/i.test(menu.embed) ? "Collection" : menu.label}
      actions={menu.actions.map(({ shortcut, ...action }) => ({
        ...action,
        ...(shortcut ? { shortcut: app.formatKeybinding(shortcut.replaceAll("-", "+")) } : {}),
      }))}
    />
  );
}

function TitleField({
  id,
  inputRef: ref,
  title,
  autoFocus,
  onDone,
}: {
  id: string;
  inputRef: RefObject<HTMLTextAreaElement | null>;
  title: string;
  autoFocus: boolean;
  onDone: () => void;
}) {
  const ops = useOps();
  const app = useApp();
  // A new document's "Untitled" shows as the placeholder, so typing replaces it.
  const shown = (t: string) => (t === "Untitled" ? "" : t);
  const [value, setValue] = useState(shown(title));
  const focused = useRef(false);
  const [unsaved] = useState(() =>
    createUnsavedText({
      write: (next) =>
        ops.doc.rename({ id, title: next }, { coalesce: `title:${id}`, label: "Rename document" }),
      onFailed({ text, error, retry }) {
        app.notify({
          title: `The title “${cutText(text, 60)}” is not saved`,
          description: error instanceof Error ? error.message : String(error),
          kind: "error",
          action: { label: "Try again", onPress: retry },
        });
      },
    }),
  );
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);

  useEffect(() => {
    if (!focused.current && unsaved.get() === null) setValue(shown(title));
  }, [title, unsaved]);

  useEffect(() => {
    if (autoFocus) ref.current?.focus();
  }, [autoFocus, ref]);

  // Writes the rename typing is waiting on, if any.
  const flush = () => {
    if (timer.current) clearTimeout(timer.current);
    timer.current = null;
    const next = unsaved.get();
    if (next === null) return;
    if (!next || next === title) {
      unsaved.drop();
      clearTitleDraft(id, next);
      return;
    }
    // The tab shows the stored title again also when this fails; the field keeps what was typed.
    void unsaved.save().finally(() => clearTitleDraft(id, next));
  };
  const flushRef = useRef(flush);
  useLayoutEffect(() => {
    flushRef.current = flush;
  });
  // Also when the view goes (another page in the tab, the tab closed) or the window does.
  useEffect(() => {
    const onHide = () => flushRef.current();
    window.addEventListener("pagehide", onHide);
    return () => {
      window.removeEventListener("pagehide", onHide);
      flushRef.current();
    };
  }, []);

  const onKeyDown = (event: KeyboardEvent<HTMLTextAreaElement>) => {
    if (event.key === "Enter" || (event.key === "ArrowDown" && !value.includes("\n"))) {
      event.preventDefault();
      flush();
      onDone();
    }
  };

  // A bare textarea, not the shared TextArea: it reads as the page's heading above the editor,
  // not as a form field, and grows with the title.
  return (
    <textarea
      ref={ref}
      aria-label="Title"
      // Hovering the title shows what a "top" slot keeps hidden above it (page-decor's buttons).
      data-page-title=""
      rows={1}
      maxLength={255}
      value={value}
      placeholder="Untitled"
      onFocus={() => (focused.current = true)}
      onBlur={() => {
        focused.current = false;
        flush();
      }}
      onChange={(event) => {
        const next = event.target.value.replace(/\n/g, " ");
        setValue(next);
        const typed = cleanTitle(next);
        unsaved.edit(typed);
        setTitleDraft(id, typed || null);
        if (timer.current) clearTimeout(timer.current);
        timer.current = setTimeout(() => flushRef.current(), RENAME_DELAY);
      }}
      onKeyDown={onKeyDown}
      className="my-[calc(var(--doc-rem)*0.5)] w-full resize-none overflow-hidden [field-sizing:content] bg-transparent py-[calc(var(--doc-rem)*0.5)] text-[length:calc(var(--doc-rem)*1.75)] leading-tight font-medium tracking-[calc(var(--doc-rem)*-0.05)] [font-family:var(--editor-font,inherit)] in-data-[editor-font=mono]:tracking-normal text-gray-950 outline-none placeholder:text-gray-300 in-data-collection:my-0 in-data-collection:text-[1.375rem] in-data-collection:tracking-[-0.03rem]"
    />
  );
}

function cleanTitle(text: string): string {
  return text.trim().replace(/\s+/g, " ");
}
