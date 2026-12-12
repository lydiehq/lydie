// On a collection's own page the views scroll with the page (`useDocumentScroller`): the title and
// description leave as any page's do and the bar of views stays, pinned (`position: sticky`). The
// browser does the moving; nothing is resized or animated with it. Read here: whether the bar is
// pinned (the collection's name then shows in it) and what a virtualised view has on screen.
import { createContext, use, useLayoutEffect, useRef, useState } from "react";
import type { RefObject } from "react";

export type PageScroll = {
  // What scrolls: the doc view's scroll container.
  scroller: RefObject<HTMLElement | null>;
  // The bar of views (tabs, toolbar, chips). The view starts under it and goes behind it.
  bar: RefObject<HTMLDivElement | null>;
};

// Null where a view scrolls inside itself: embedded, or on a sheet's page.
const PageScrollContext = createContext<PageScroll | null>(null);
export const PageScrollProvider = PageScrollContext.Provider;
export const usePageScroll = (): PageScroll | null => use(PageScrollContext);

// The scroll container. An ancestor's ref is not set yet when the effects of a first mount run, so
// it is also found by the mark the doc view puts on it.
export function scrollerOf(page: PageScroll): HTMLElement | null {
  return (
    page.scroller.current ?? page.bar.current?.closest<HTMLElement>("[data-scroll-root]") ?? null
  );
}

// How far `content` has gone behind the bar, and the room under the pinned bar. Also while the
// title still takes some of that room: the rows there are drawn already when it leaves.
export function scrolledBehind(page: PageScroll, content: HTMLElement | null) {
  const el = scrollerOf(page);
  const bar = page.bar.current;
  if (!el || !bar || !content) return { top: 0, height: el?.clientHeight ?? 600 };
  const edge = bar.getBoundingClientRect();
  return {
    top: Math.max(0, edge.bottom - content.getBoundingClientRect().top),
    height: Math.max(0, el.clientHeight - edge.height),
  };
}

const reducedMotion = () =>
  typeof window.matchMedia === "function" &&
  window.matchMedia("(prefers-reduced-motion: reduce)").matches;

// Follows the page's scrolling for the bar of views. On `root` (the collection's screen) it keeps:
// - `--view-top`: where what is pinned under the bar (a table's header) sticks.
// - `data-held`: the bar has been pinned since the page was last at its top. The view is then kept
//   at least as tall as the room under the bar, so a shorter view (another tab, a search) does not
//   pull the title back in under the pointer.
// - `data-page-moves`: the page still has the title to scroll away. What scrolls inside a view (a
//   board's columns) leaves the wheel to the page until then.
export function usePageBar(scroller: RefObject<HTMLElement | null> | null, viewId: string) {
  const root = useRef<HTMLDivElement>(null);
  // Just before the bar, where it lies when it is not pinned.
  const start = useRef<HTMLDivElement>(null);
  const bar = useRef<HTMLDivElement>(null);
  const [pinned, setPinned] = useState(false);

  // How far the page has to scroll before the bar is pinned (negative: past that).
  const find = () => (scroller ? scrollerOf({ scroller, bar }) : null);
  const untilPinned = () => {
    const el = find();
    if (!el || !start.current || !bar.current) return 0;
    const inset = Number.parseFloat(getComputedStyle(bar.current).top) || 0;
    return start.current.getBoundingClientRect().top - el.getBoundingClientRect().top - inset;
  };
  const latest = useRef({ find, untilPinned });
  useLayoutEffect(() => {
    latest.current = { find, untilPinned };
  });

  useLayoutEffect(() => {
    const el = latest.current.find();
    const screen = root.current;
    const barEl = bar.current;
    if (!el || !screen || !barEl) return;
    const update = () => {
      const isPinned = el.scrollTop > 0 && latest.current.untilPinned() < 0.5;
      const atEnd = el.scrollTop + el.clientHeight >= el.scrollHeight - 1;
      if (isPinned) screen.toggleAttribute("data-held", true);
      else if (el.scrollTop <= 0) screen.toggleAttribute("data-held", false);
      screen.toggleAttribute("data-page-moves", !isPinned && !atEnd);
      setPinned(isPinned);
    };
    const measure = () => {
      const height = barEl.getBoundingClientRect().height;
      screen.style.setProperty("--view-top", `calc(var(--page-bar-overlay, 0px) + ${height}px)`);
      update();
    };
    measure();
    const observer = new ResizeObserver(measure);
    for (const target of [el, screen, barEl]) observer.observe(target);
    el.addEventListener("scroll", update, { passive: true });
    return () => {
      observer.disconnect();
      el.removeEventListener("scroll", update);
    };
  }, [scroller]);

  // Another view starts at its own top, under the bar where it is.
  const shown = useRef(viewId);
  useLayoutEffect(() => {
    const el = latest.current.find();
    if (shown.current === viewId) return;
    shown.current = viewId;
    if (!el) return;
    el.scrollTop += Math.min(0, latest.current.untilPinned());
    el.scrollLeft = 0;
  }, [viewId]);

  // Back to the title: from far down, only the last stretch is seen.
  const toTop = () => {
    const el = find();
    if (!el) return;
    el.scrollTop = Math.min(el.scrollTop, el.scrollTop + untilPinned() + el.clientHeight / 2);
    el.scrollTo({ top: 0, behavior: reducedMotion() ? "auto" : "smooth" });
  };

  return { root, start, bar, pinned, toTop };
}
