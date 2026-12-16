import {
  atTop,
  ContributionBoundary,
  DocIcon,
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
  pageCoverOf,
  pageFullWidthOf,
  pageIconOf,
  parseDocPath,
  useApp,
  useBackend,
  useContributions,
  useIsDatabase,
  useIsSheet,
  useOps,
  useQuery,
  useQuerySelect,
  useSetTabTint,
  useTabStateSnapshot,
} from "@lydie/plugin-api";
import type {
  AppApi,
  Backend,
  DocWithBody,
  JSONContent,
  ParsedDocument,
  SlashCommandItem,
  TabTint,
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
  CodeLanguagePicker,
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
import type { CSSProperties, KeyboardEvent, RefObject } from "react";

import { BodySaver } from "./body-save.ts";
import { Breadcrumbs } from "./Breadcrumbs.tsx";
import { BubbleMenu } from "./BubbleMenu.tsx";
import { ConflictBanner, EXTERNAL, useFileSession } from "./file-session.tsx";
import { FindBar } from "./FindBar.tsx";
import { PageMenu, shownFullWidth } from "./PageMenu.tsx";
import { rankSlash, recordSlashUse } from "./slash-ranking.ts";
import type { SlashRecents } from "./slash-ranking.ts";
import { clearTitleDraft, setTitleDraft, useTitleDraft } from "./title-drafts.ts";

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
  // The page's own icon, else the document or database icon (as in the sidebar).
  return (
    <>
      <DocIcon id={id} properties={icon ? { icon } : null} className="size-4" />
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
  // A sheet's page is its views and nothing else; a sheet's row has a name and values, no body.
  const sheet = useIsSheet(entry?.document.id);
  const record = useIsSheet(entry?.document.parentId);
  const fullWidth = pageFullWidthOf(entry?.document.properties, collection);
  const shownId = entry?.document.id;
  useEffect(() => {
    if (shownId) shownFullWidth.set(shownId, fullWidth);
  }, [shownId, fullWidth]);
  const root = useWidthTransition(entry?.document.id ?? null, fullWidth);
  const bar = useRef<HTMLDivElement>(null);
  // In a host's panel (the collections' page panel) the bar is left to the host's own controls.
  const bare = useTabStateSnapshot()("bare") === true;
  const surface = useRef<HTMLDivElement>(null);
  const underlay = useRef<HTMLDivElement>(null);
  const setTabTint = useSetTabTint();
  const overlay = useCoverBar(
    root,
    bar,
    surface,
    underlay,
    pageCoverOf(entry?.document.properties) !== null &&
      !entry?.document.deletedAt &&
      !sheet &&
      !record,
    bare ? NO_TINT : setTabTint,
  );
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
      style={overlay ? BAR_OVERLAY : undefined}
      data-testid="doc-view"
      data-doc-id={route.id}
      data-full-width={fullWidth || undefined}
      data-collection={collection || undefined}
    >
      {overlay && (
        // Behind the scroll container: what shows when the page is pulled past the top (see
        // useCoverBar).
        <div
          ref={underlay}
          aria-hidden
          className="pointer-events-none absolute inset-x-0 top-0 -z-10"
        />
      )}
      {/* The breadcrumbs start at the left and take the room the actions leave; a long trail
          truncates, as the actions never shrink. */}
      <div
        ref={bar}
        data-testid="page-bar"
        className={`flex h-9 shrink-0 items-center gap-2 px-2 ${
          overlay ? `absolute inset-x-0 top-0 z-10 ${INK}` : ""
        }`}
      >
        {overlay && (
          // The bar's surface, under its controls: moved down out of the bar by the cover (see
          // useCoverBar), a transform so scrolling does not lay anything out.
          <div aria-hidden className="pointer-events-none absolute inset-0 -z-10 overflow-hidden">
            <div ref={surface} className="absolute inset-0 bg-surface" />
          </div>
        )}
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
      {sheet ? (
        <div className="flex min-h-0 grow flex-col" data-sheet="">
          <DocumentSlots slot="body" docId={entry.document.id} fallback={null} />
        </div>
      ) : record ? (
        <RecordBody entry={entry} tabId={tab.id} active={tab.isActive} />
      ) : (
        <DocEditor
          entry={entry}
          tabId={tab.id}
          heading={route.heading ?? null}
          blockId={route.blockId ?? null}
          active={tab.isActive}
          fullWidth={fullWidth}
          collection={collection}
        />
      )}
    </div>
  );
}

// A row of a sheet: its name and its values (the "header" slot, where a page's properties are).
// No editor is made for it, so nothing can be written into a body it does not have.
function RecordBody({
  entry,
  tabId,
  active,
}: {
  entry: DocWithBody;
  tabId: string;
  active: boolean;
}) {
  const app = useApp();
  const readTabState = useTabStateSnapshot();
  const titleRef = useRef<HTMLTextAreaElement>(null);
  const id = entry.document.id;
  return (
    <div data-scroll-root="" className="flex min-h-0 grow flex-col overflow-y-auto" data-record="">
      <div className={`${pageColumnClass(false)} pt-12 pb-16`}>
        <TitleField
          id={id}
          inputRef={titleRef}
          title={entry.document.title}
          autoFocus={active && readTabState("focusTitle") === true}
          onDone={() => app.setTabState(tabId, { focusTitle: null })}
        />
        <DocumentSlots slot="header" docId={id} />
      </div>
    </div>
  );
}

// The bar's ink over a cover, by how light the cover is there (`data-over-cover`, set while the
// cover reaches past the bar's middle). On the bar rather than on each control, so the controls
// plugins put in it (Share, comments) follow. Literal white and black: the cover keeps its
// colours in both themes.
const INK =
  "data-[over-cover=dark]:[&_*]:text-white/85! data-[over-cover=dark]:[&_button:hover]:bg-white/15! data-[over-cover=dark]:[&_button:hover]:text-white! data-[over-cover=dark]:[&_button:hover_*]:text-white! " +
  "data-[over-cover=light]:[&_*]:text-black/60! data-[over-cover=light]:[&_button:hover]:bg-black/8! data-[over-cover=light]:[&_button:hover]:text-black/90! data-[over-cover=light]:[&_button:hover_*]:text-black/90!";

// The bar's height while it lies over the cover, which the find bar keeps clear of.
const BAR_OVERLAY = { "--page-bar-overlay": "2.25rem" } as CSSProperties;

// How far short of the cover's bottom edge the underlay stops: more than a frame of fast scrolling.
const UNDERLAY_SLACK = 60;

// Over how many px of the cover left at the card's top the tab fades back to the card's colour.
const TINT_FADE = 12;

// A host's panel has no tab of its own to tint.
const NO_TINT = () => {};

// Where the cover is, read when the view's DOM changes (not per scroll): its bottom in the scroll
// container's content, and the bar's top and height in the container's viewport.
type CoverGeometry = {
  bottom: number;
  barTop: number;
  barHeight: number;
  tone: "light" | "dark";
  // The cover's computed background when it is a colour (`data-cover-color`), else null.
  color: string | null;
  // A gradient cover's computed background image, and the cover's left and width in the view.
  gradient: { image: string; left: number; width: number; height: number } | null;
  // The scroll container's top in the view.
  scrollerTop: number;
};

// When the page opens on a cover (page-decor's `data-page-cover` at the very top of the scroll
// container), the bar lies over it instead of taking a row of its own: true then; false
// otherwise, also when a banner sits above the cover.
//
// Scrolling is followed without a render, from `scrollTop` alone: the bar's surface (`surface`, a
// layer under its controls) moves with the cover's bottom edge as it passes through the bar, so
// the bar is the page's colour exactly where the cover has gone; the ink turns once the edge
// passes the bar's middle; and a colour cover's tab takes the cover's colour while the cover still
// reaches the top, fading to the card's over its last few px (`setTint`); a gradient's tab shows the
// gradient (`fill`), and over an image it stops at the card's edge. The editor's own changes
// are skipped: they never move the cover.
//
// Pulled past the top (macOS rubber-banding), the scroll container's content moves down and what is
// behind the container shows above the cover; content above the top is not drawn, so the cover
// cannot run on upward itself. `underlay`, behind the container, is a colour cover's colour down to
// UNDERLAY_SLACK px short of the cover's bottom edge: always behind the cover, also when this
// follows scrolling a frame late.
function useCoverBar(
  root: RefObject<HTMLElement | null>,
  bar: RefObject<HTMLElement | null>,
  surface: RefObject<HTMLElement | null>,
  underlay: RefObject<HTMLElement | null>,
  enabled: boolean,
  setTint: (tint: TabTint | null) => void,
): boolean {
  const [onCover, setOnCover] = useState(false);
  useLayoutEffect(() => {
    const el = root.current;
    // Rendered with the view, so the same element until the effect runs again.
    const barEl = bar.current;
    if (!enabled || !el) return;
    let scroller: HTMLElement | null = null;
    let geometry: CoverGeometry | null = null;
    let painted = "";
    const tint = (next: TabTint | null) => {
      const fill = next?.fill;
      const key = next
        ? `${next.color} ${next.tone ?? ""} ${fill ? `${fill.image} ${fill.x} ${fill.y} ${fill.width} ${fill.height}` : ""}`
        : "";
      if (key === painted) return;
      painted = key;
      setTint(next);
    };
    const paint = () => {
      paintFrame = 0;
      const b = bar.current;
      const under = underlay.current;
      if (under) {
        const height =
          geometry?.color && scroller
            ? Math.max(0, geometry.bottom - scroller.scrollTop - UNDERLAY_SLACK)
            : 0;
        under.style.height = `${height}px`;
        under.style.backgroundColor = geometry?.color ?? "";
      }
      if (!geometry || !scroller || !b) return tint(null);
      const { bottom, barTop, barHeight, tone, color, gradient, scrollerTop } = geometry;
      // How far down the bar the cover still reaches.
      const edge = Math.min(barHeight, Math.max(0, bottom - scroller.scrollTop - barTop));
      if (surface.current) surface.current.style.transform = `translateY(${edge}px)`;
      const over = edge > barHeight / 2;
      if (over) b.dataset.overCover = tone;
      else delete b.dataset.overCover;
      // The tab is what touches it at the card's top: the cover's colour while any of the cover
      // is there, fading only over its last TINT_FADE px. Faded by the edge's way through the bar,
      // it stood dimmed over a strip of the full colour.
      const reach = bottom - scroller.scrollTop;
      if (reach <= 0) return tint(null);
      // The shell fades the gradient over the same last TINT_FADE px.
      if (gradient) {
        return tint({
          color: null,
          ...(reach > TINT_FADE / 2 ? { tone } : {}),
          fill: {
            image: gradient.image,
            x: gradient.left,
            y: scrollerTop + reach - gradient.height,
            width: gradient.width,
            height: gradient.height,
          },
        });
      }
      if (!color) return tint({ color: null });
      const share = Math.round(Math.min(1, reach / TINT_FADE) * 100);
      tint({
        color:
          share === 100 ? color : `color-mix(in srgb, ${color} ${share}%, var(--color-surface))`,
        ...(share > 50 ? { tone } : {}),
      });
    };
    const measure = () => {
      measureFrame = 0;
      scroller = el.querySelector<HTMLElement>("[data-scroll-root]");
      const cover = scroller?.querySelector<HTMLElement>("[data-page-cover]");
      geometry = null;
      if (scroller && cover && bar.current) {
        const view = scroller.getBoundingClientRect();
        const box = cover.getBoundingClientRect();
        if (box.top - view.top + scroller.scrollTop < 1) {
          const barBox = bar.current.getBoundingClientRect();
          const own = el.getBoundingClientRect();
          const style = getComputedStyle(cover);
          geometry = {
            bottom: box.bottom - view.top + scroller.scrollTop,
            barTop: barBox.top - view.top,
            barHeight: barBox.height,
            tone: cover.dataset.coverTone === "light" ? "light" : "dark",
            color: cover.dataset.coverColor ? style.backgroundColor : null,
            gradient:
              style.backgroundImage === "none"
                ? null
                : {
                    image: style.backgroundImage,
                    left: box.left - own.left,
                    width: box.width,
                    height: box.height,
                  },
            scrollerTop: view.top - own.top,
          };
        }
      }
      setOnCover(geometry !== null);
      paint();
    };
    let measureFrame = 0;
    let paintFrame = 0;
    const inEditor = (node: Node) =>
      (node instanceof Element ? node : node.parentElement)?.closest("[data-doc-content]") != null;
    const observer = new MutationObserver((records) => {
      if (!measureFrame && records.some((r) => !inEditor(r.target))) {
        measureFrame = requestAnimationFrame(measure);
      }
    });
    observer.observe(el, {
      subtree: true,
      childList: true,
      attributes: true,
      // data-cover: one gradient for another, which can leave the tone as it was.
      attributeFilter: ["data-cover", "data-cover-tone", "data-cover-color"],
    });
    // A gradient's tab is laid out to the cover's width.
    const resize = new ResizeObserver(() => {
      if (!measureFrame) measureFrame = requestAnimationFrame(measure);
    });
    resize.observe(el);
    // Scroll does not bubble: caught on the way down, and only the page's own.
    const onScroll = (event: Event) => {
      if (event.target === scroller && !paintFrame) paintFrame = requestAnimationFrame(paint);
    };
    el.addEventListener("scroll", onScroll, { capture: true, passive: true });
    // Also when the bar has just taken its place over the cover (`onCover`): measured again.
    measure();
    return () => {
      observer.disconnect();
      resize.disconnect();
      el.removeEventListener("scroll", onScroll, { capture: true });
      if (measureFrame) cancelAnimationFrame(measureFrame);
      if (paintFrame) cancelAnimationFrame(paintFrame);
      if (barEl) delete barEl.dataset.overCover;
      setTint(null);
    };
  }, [root, bar, surface, underlay, enabled, setTint, onCover]);
  return enabled && onCover;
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
  const name = title.trim().slice(0, 255) || "Untitled";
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
  // Restore the scroll position (from the tab state bag) or jump to a heading from the route.
  useLayoutEffect(() => {
    const el = scroller.current;
    if (!el) return;
    // A collection's views are not there yet: it would stop partway down the head.
    if (opensAsCollection.current) return;
    const scroll = readTabState("scroll");
    if (typeof scroll === "number") el.scrollTop = scroll;
  }, [readTabState]);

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
    return (
      <EmptyState
        className="h-full"
        title="You no longer have access to this page"
        illustration={<NoAccessIllustration />}
        description="Someone removed your access, or the page was deleted."
      />
    );
  }

  return (
    <div
      ref={scroller}
      // Overlays find the scroll container by this (no computed-style walk). One that puts
      // something beside the text (comments) sets `--doc-margin` for room on the right.
      // A collection's page: `isolate` keeps its table's layers under the bar over a cover.
      data-scroll-root=""
      className={`flex min-h-0 grow flex-col ${collection ? "isolate [container-type:size] overflow-auto" : "overflow-y-auto"} pr-[var(--doc-margin,0px)] motion-safe:transition-[padding] motion-safe:duration-200`}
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
            <StatusBanner kind="info">You can view this page but not edit it.</StatusBanner>
          )}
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
              collab === "loading" ? (
                // As in v1: the body this device has, read-only, until the collaborative document is
                // loaded and takes its place (a few ms; a spinner there made every page jump).
                <LydieEditor
                  key="local"
                  aria-label="Document content"
                  content={content}
                  editable={false}
                  extensions={app.editor.extensions()}
                  renderCodeLanguagePicker={(picker) => <CodeLanguagePicker {...picker} />}
                  renderEmbed={({ target, onTargetChange }) => (
                    <EmbedSlot target={target} sourceId={id} onTargetChange={onTargetChange} />
                  )}
                  fullWidth={fullWidth}
                  className="grow"
                />
              ) : (
                <LydieEditor
                  key="live"
                  aria-label="Document content"
                  content={content}
                  collab={
                    binding
                      ? {
                          ydoc: binding.session.ydoc as never,
                          awareness: binding.session.awareness,
                          readOnly: binding.readOnly,
                          user: binding.session.user,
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
                  renderCodeLanguagePicker={(picker) => <CodeLanguagePicker {...picker} />}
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
  // What was typed since the last rename; null when it is written.
  const pending = useRef<string | null>(null);
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const latest = useRef({ title, value, mounted: true });
  useLayoutEffect(() => {
    latest.current = { title, value, mounted: true };
  });
  useEffect(
    () => () => {
      latest.current.mounted = false;
    },
    [],
  );

  useEffect(() => {
    if (!focused.current) setValue(shown(title));
  }, [title]);

  useEffect(() => {
    if (autoFocus) ref.current?.focus();
  }, [autoFocus, ref]);

  // Writes the rename typing is waiting on, if any.
  const flush = () => {
    if (timer.current) clearTimeout(timer.current);
    timer.current = null;
    const next = pending.current;
    pending.current = null;
    if (next === null) return;
    const trimmed = cleanTitle(next);
    if (!trimmed || trimmed === title) {
      clearTitleDraft(id, trimmed);
      return;
    }
    void ops.doc
      .rename({ id, title: trimmed }, { coalesce: `title:${id}`, label: "Rename document" })
      .catch((error: unknown) => {
        app.notify({
          title: "Could not rename",
          description: error instanceof Error ? error.message : String(error),
          kind: "error",
        });
        // Back to the stored title, unless typing has moved on since.
        const now = latest.current;
        if (now.mounted && pending.current === null && cleanTitle(now.value) === trimmed) {
          setValue(shown(now.title));
        }
      })
      .finally(() => clearTitleDraft(id, trimmed));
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
        pending.current = next;
        setTitleDraft(id, cleanTitle(next) || null);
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
