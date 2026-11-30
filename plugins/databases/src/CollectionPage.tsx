// A collection's page keeps its own text: the page body (the body slot's `fallback`, the same
// editor any page has) shows above the views as the description when it has content. Without
// one the views follow the title; "Edit description" in the page's menu opens it.
//
// The page does not scroll: it fills the tab, the head (the doc view's title and decor, then the
// description here, at most 35vh, scrolling inside) on top and the views in the rest, scrolling
// inside. Scrolling a view down folds the head away and the views get the tab, as in a
// spreadsheet; pulling a view back past its top, or the page's name in the bar of views, unfolds
// it (`collapse-model.ts`; the doc view keeps the state per tab, `useDocumentHead`). Where the
// doc view offers no head to fold, the page scrolls past the description to the views, which keep
// at least most of the window.
//
// The editor stays mounted in the same place whether or not the page is a collection: an agent
// turning a page into a collection (or back) must not remount it, or text typed moments ago
// would be shown from a stale copy. A plain page gets wrappers without boxes (`contents`).
import {
  DOCUMENT_HEAD_TRANSITION,
  pageColumnClass,
  pageFullWidthOf,
  useDocumentHead,
  useIsDatabase,
  useQuerySelect,
  useTabState,
} from "@lydie/plugin-api";
import type { DocumentHead, DocumentSlotProps } from "@lydie/plugin-api";
import { isSheet, useDatabase } from "@lydie/plugin-api/databases";
import { Button } from "@lydie/plugin-api/ui";
import { useEffect, useLayoutEffect, useRef } from "react";
import type { RefObject } from "react";

import { changed, initialCollapse, pulled, scrolled } from "./collapse-model.ts";
import type { CollapseState } from "./collapse-model.ts";
import { DatabaseScreen } from "./lazy.tsx";
import { ScreenSkeleton } from "./skeleton.tsx";

// Where a collection's page keeps its tab state (`<key>:view` is the open view).
export const COLLECTION_STATE_KEY = "db";
export const DESCRIBING_KEY = "db:describing";
export const DESCRIPTION_COLLAPSED_KEY = "db:descriptionCollapsed";

export function CollectionBody({ docId, fallback }: DocumentSlotProps) {
  const { definition, isLoading } = useDatabase(docId);
  const hasText = useQuerySelect("doc.get", { id: docId, includeBody: true }, (s) =>
    Boolean(s.data[0]?.body?.markdown.trim()),
  );
  const fullWidth = useQuerySelect("doc.get", { id: docId, includeBody: true }, (s) =>
    pageFullWidthOf(s.data[0]?.document.properties, true),
  );
  // "Edit description" in the page's menu sets it (`DESCRIBING_KEY`).
  const [adding, setAdding] = useTabState<boolean>(DESCRIBING_KEY, false);
  const [collapsed, setCollapsed] = useTabState<boolean>(DESCRIPTION_COLLAPSED_KEY, false);
  const region = useRef<HTMLElement>(null);
  const shown = hasText || adding;
  const open = shown && !collapsed;
  // The workspace's list of collections (the sidebar's icons use it) usually knows before the
  // collection itself has loaded: its outline shows meanwhile.
  const listed = useIsDatabase(docId);
  const pending = !definition && isLoading && listed;
  // The doc view's head, where it folds (this collection's own page; not a sheet, not a page in
  // a host's panel that lays it out otherwise).
  const head = useDocumentHead();
  const fill = head !== null && Boolean(definition);
  const folded = fill && head.collapsed;
  const views = useRef<HTMLDivElement>(null);
  useFoldOnScroll(views, fill ? head : null);

  // "Edit description" unfolds the head and puts the cursor in the editor.
  useEffect(() => {
    if (!adding) return;
    head?.setCollapsed(false);
    region.current?.querySelector<HTMLElement>("[data-doc-content]")?.focus();
    // Only when asked: `head` is a new object on every render of the doc view.
    // oxlint-disable-next-line react-hooks/exhaustive-deps
  }, [adding]);

  // A sheet has no text of its own: its views are the page.
  if (definition && isSheet(definition.database.config)) {
    return (
      <div className="flex min-h-0 grow flex-col">
        <DatabaseScreen definition={definition} stateKey={COLLECTION_STATE_KEY} fullWidth />
      </div>
    );
  }

  return (
    <div className={definition || pending ? "group/page flex min-h-0 grow flex-col" : "contents"}>
      {/* The description is the head's last part: it folds with the doc view's (same timing).
          Always rendered, with no box on a plain page, so the editor inside keeps its place. */}
      <div
        inert={folded || undefined}
        className={
          fill
            ? `grid shrink-0 transition-[grid-template-rows,opacity] ${DOCUMENT_HEAD_TRANSITION} ${folded ? "grid-rows-[0fr] opacity-0" : "grid-rows-[1fr]"}`
            : "contents"
        }
      >
        <div
          className={
            fill
              ? `flex min-h-0 flex-col overflow-hidden transition-transform ${DOCUMENT_HEAD_TRANSITION} ${folded ? "-translate-y-4" : ""}`
              : "contents"
          }
        >
          {/* oxlint-disable-next-line jsx-a11y/no-noninteractive-element-interactions -- blur bubbling up from the editor closes an empty description */}
          <section
            ref={region}
            id={`description-${docId}`}
            aria-label={definition ? "Description" : undefined}
            // Not known yet whether this is a collection: laid out as a page, shown once known.
            className={
              definition
                ? open
                  ? `shrink-0 [&_[data-doc-content]]:pb-2 ${fill ? "max-h-[35vh] overflow-y-auto" : ""}`
                  : "hidden"
                : pending
                  ? "hidden"
                  : isLoading
                    ? "flex grow flex-col opacity-0"
                    : "contents"
            }
            data-testid={definition ? "collection-description" : undefined}
            onBlur={(event) => {
              if (!adding || event.currentTarget.contains(event.relatedTarget)) return;
              const text = event.currentTarget.querySelector("[data-doc-content]")?.textContent;
              if (!text?.trim()) setAdding(false);
            }}
          >
            {fallback}
          </section>
          {/* Without a description the views follow the title: one is added from the page's menu. */}
          {definition && (
            <div
              className={`${pageColumnClass(fullWidth)} flex shrink-0 items-center ${shown ? "h-6" : "h-1"}`}
            >
              {shown && (
                <Button
                  variant="ghost"
                  size="xs"
                  aria-expanded={open}
                  aria-controls={`description-${docId}`}
                  onPress={() => setCollapsed(!collapsed)}
                  className={`-ml-1 px-1 font-normal text-gray-400 hover:text-gray-700 ${open ? "opacity-0 group-hover/page:opacity-100 focus-visible:opacity-100" : ""}`}
                >
                  {collapsed ? "Show description" : "Hide description"}
                </Button>
              )}
            </div>
          )}
        </div>
      </div>
      {pending && (
        <>
          <div className="h-1 shrink-0" />
          <ScreenSkeleton fullWidth={fullWidth} />
        </>
      )}
      {definition && (
        <div
          ref={views}
          data-testid="collection-views"
          className={`flex flex-col ${open && !fill ? "min-h-[70vh] shrink-0 grow" : "min-h-0 grow"}`}
        >
          <DatabaseScreen
            definition={definition}
            stateKey={COLLECTION_STATE_KEY}
            fullWidth={fullWidth}
            {...(fill && head
              ? { pageHead: { folded, unfold: () => head.setCollapsed(false) } }
              : {})}
          />
        </div>
      )}
    </div>
  );
}

// How long after a wheel down a scroller's first scroll is taken as the wheel's.
const WHEEL_INTENT_MS = 500;
const SCROLL_KEYS = new Set(["ArrowDown", "ArrowUp", "PageDown", "PageUp", "Home", "End", " "]);

// Feeds the views' scrolling to the fold model and folds or unfolds `head` when it says so.
// Scroll events do not bubble: one listener in the capture phase hears every scroller inside
// the views (the table, a board's columns, the list, the calendar), whichever view is shown.
function useFoldOnScroll(views: RefObject<HTMLElement | null>, head: DocumentHead | null) {
  const collapsed = head?.collapsed ?? false;
  const state = useRef<CollapseState>(initialCollapse(collapsed));
  const headRef = useRef(head);
  useLayoutEffect(() => {
    headRef.current = head;
    // A change from outside (the name in the bar, "Edit description", another tab's state).
    state.current = changed(state.current, collapsed, performance.now());
  });
  const enabled = head !== null;
  useEffect(() => {
    const root = views.current;
    if (!enabled || !root) return;
    // Where each scroller was. Known from the person's input on it (a key, a press, a touch),
    // so a scroll nobody asked for (a view restoring its place as it mounts) is not taken for
    // theirs; after that, from its own scroll events. A wheel is too late for that (the browser
    // scrolls before a passive listener hears it), so a scroller's first scroll right after a
    // wheel down counts as a move down.
    const tops = new WeakMap<Element, number>();
    // When each scroller came to its top (scrolled back up to it).
    const reachedTop = new WeakMap<Element, number>();
    let wheelDownAt = -Infinity;
    // Since when the scroller under `target` has been at its top (see `pulled`).
    const topSince = (target: EventTarget | null, now: number): number | null => {
      const el = scrollerAt(target, root);
      if (!el) return -Infinity;
      if (el.scrollTop > 0) return null;
      // At the top before its scroll event says so (the browser scrolled first): just now.
      if ((tops.get(el) ?? 0) > 0) return now;
      return reachedTop.get(el) ?? -Infinity;
    };
    const prime = (event: Event) => {
      for (
        let el = event.target instanceof Element ? event.target : null;
        el;
        el = el.parentElement
      ) {
        if (!tops.has(el) && el.scrollHeight > el.clientHeight + 1) tops.set(el, el.scrollTop);
        if (el === root) break;
      }
    };
    const apply = (next: CollapseState) => {
      const was = state.current.collapsed;
      state.current = next;
      if (next.collapsed !== was) headRef.current?.setCollapsed(next.collapsed);
    };
    const onScroll = (event: Event) => {
      const target = event.target;
      if (!(target instanceof Element)) return;
      const top = target.scrollTop;
      const now = performance.now();
      const known = tops.get(target);
      const previous = known ?? (now - wheelDownAt < WHEEL_INTENT_MS ? top - 1 : undefined);
      tops.set(target, top);
      if (top > 0) reachedTop.delete(target);
      else if (known !== undefined && known > 0) reachedTop.set(target, now);
      apply(scrolled(state.current, previous, top, now));
    };
    const onWheel = (event: WheelEvent) => {
      if (Math.abs(event.deltaY) <= Math.abs(event.deltaX)) return;
      if (event.deltaY > 0) wheelDownAt = performance.now();
      // Lines and pages (Firefox) as pixels, roughly.
      const unit = event.deltaMode === 1 ? 16 : event.deltaMode === 2 ? 400 : 1;
      const now = performance.now();
      apply(pulled(state.current, -event.deltaY * unit, topSince(event.target, now), now));
    };
    let touchY: number | null = null;
    const onTouchStart = (event: TouchEvent) => {
      prime(event);
      touchY = event.touches.length === 1 ? (event.touches[0]?.clientY ?? null) : null;
    };
    const onTouchMove = (event: TouchEvent) => {
      const y = event.touches[0]?.clientY;
      if (touchY === null || y === undefined || event.touches.length !== 1) return;
      const up = y - touchY;
      touchY = y;
      const now = performance.now();
      apply(pulled(state.current, up, topSince(event.target, now), now));
    };
    const capture = { capture: true, passive: true } as const;
    root.addEventListener("scroll", onScroll, capture);
    root.addEventListener("wheel", onWheel, { passive: true });
    root.addEventListener("touchstart", onTouchStart, { passive: true });
    root.addEventListener("touchmove", onTouchMove, { passive: true });
    // Keys (arrows, Page Down in a view) and presses (a scrollbar dragged) scroll too.
    // Only keys that scroll: the others (typing in a cell) should not read any layout.
    const onKeyDown = (event: KeyboardEvent) => {
      if (SCROLL_KEYS.has(event.key)) prime(event);
    };
    root.addEventListener("keydown", onKeyDown, capture);
    root.addEventListener("pointerdown", prime, capture);
    return () => {
      root.removeEventListener("keydown", onKeyDown, capture);
      root.removeEventListener("pointerdown", prime, capture);
      root.removeEventListener("scroll", onScroll, capture);
      root.removeEventListener("wheel", onWheel);
      root.removeEventListener("touchstart", onTouchStart);
      root.removeEventListener("touchmove", onTouchMove);
    };
  }, [views, enabled]);
}

// What scrolls vertically under the pointer: the nearest such element between `target` and
// `root`, null when none does (nothing to scroll back first).
function scrollerAt(target: EventTarget | null, root: HTMLElement): Element | null {
  for (let el = target instanceof Element ? target : null; el; el = el.parentElement) {
    if (el.scrollHeight > el.clientHeight + 1) {
      const overflow = getComputedStyle(el).overflowY;
      if (overflow === "auto" || overflow === "scroll") return el;
    }
    if (el === root) break;
  }
  return null;
}
