import { ArrowLeftRegular, ArrowRightRegular, prefersReducedMotion } from "@lydie/ui";
import clsx from "clsx";
import { useEffect, useRef } from "react";

import { useHostInternal } from "./context.ts";
import { pageKey } from "./LayoutView.tsx";
import { createSwipeCards } from "./swipe-cards.ts";
import { createSwipeRecognizer, scrollsHorizontally, SWIPE_DISTANCE } from "./swipe.ts";
import type { SwipeDirection, SwipeFrame } from "./swipe.ts";
import { createTabLabels } from "./tab-labels.ts";

// Lifting navigates once the page is this much of the card's width across, or this far.
const COMMIT_AT = 0.4;
const COMMIT_MAX = 420;

// Hidden just past the window edge; fully swiped, 16 px inside it.
const HIDDEN = -56;
const SHOWN = 16;

const ARROW =
  "pointer-events-none fixed top-[calc(50%-1.25rem)] z-50 flex size-10 items-center justify-center rounded-full bg-elevated text-lg text-gray-700 opacity-0 shadow-popover transition-colors duration-100 data-[armed]:bg-gray-800 data-[armed]:text-surface";

// Two-finger swipe navigation (swipe.ts) where the platform reports trackpad phases. The pages
// slide in the tab's card as Safari's do (swipe-cards.ts); with reduced motion, an arrow follows the fingers in from the
// window edge instead and turns solid once lifting would navigate, as in Chrome. Styles are
// written to the DOM once per frame, never through React state.
export function SwipeNavigation() {
  const host = useHostInternal();
  const trackpad = host.platform.trackpad;
  const backRef = useRef<HTMLDivElement>(null);
  const forwardRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!trackpad) return;
    const card = () =>
      document.querySelector<HTMLElement>(
        '[data-testid="tab-group"][data-focused] [data-testid="tab-group-card"]',
      );
    const swipable = () => host.overlay.get() === null && host.confirms.get().length === 0;
    const command = (direction: SwipeDirection) =>
      host.app.commands().find((c) => c.id === `core.${direction}`);
    const recognizer = createSwipeRecognizer({
      canGo: (direction) => swipable() && command(direction)?.enabled === true,
      atEnd: (direction) => swipable() && command(direction)?.enabled === false,
      // As the system's swipes: the page has to be most of the way to half across.
      distance: () => {
        const width = card()?.clientWidth ?? 0;
        return width > 0 && !prefersReducedMotion()
          ? Math.min(COMMIT_MAX, width * COMMIT_AT)
          : SWIPE_DISTANCE;
      },
      scrolls: (x, y, deltaX) => scrollsHorizontally(document.elementFromPoint(x, y), deltaX),
    });

    const page = () => {
      const tab = host.app.activeTab();
      return tab ? `${tab.id}\n${pageKey(tab.path)}` : "";
    };
    const labels = createTabLabels(host.layout, pageKey);
    const cards = createSwipeCards({
      stage(direction) {
        const group = card();
        const view = group?.querySelector<HTMLElement>(":scope > [role=tabpanel][data-active]");
        const tabId = view?.dataset.tabId;
        if (!group || !view || !tabId) return null;
        const history = host.layout.getTab(tabId);
        const entry = direction === "back" ? history?.back.at(-1) : history?.forward[0];
        const to = entry ? pageKey(entry.path) : null;
        const kept = [...group.querySelectorAll<HTMLElement>(":scope > [data-page-kept]")];
        const tab = document.querySelector<HTMLElement>(
          `[role=tab][data-tab-id="${CSS.escape(tabId)}"]`,
        );
        return {
          card: group,
          view,
          other: kept.find((el) => el.dataset.tabId === tabId && el.dataset.page === to) ?? null,
          label: tab?.querySelector<HTMLElement>("[data-tab-label]") ?? null,
          otherLabel: to ? labels.take(tabId, to) : null,
        };
      },
      navigate: (direction) => void host.app.runCommand(`core.${direction}`),
      arrived(listener) {
        const from = page();
        return host.layout.subscribe(() => {
          if (page() !== from) listener();
        });
      },
      armed: () => trackpad.tick?.(),
    });
    // How the touch under way is shown, decided by its first frame.
    let shown: "cards" | "arrow" | null = null;

    const paint = (frame: SwipeFrame) => {
      for (const [direction, ref] of [
        ["back", backRef],
        ["forward", forwardRef],
      ] as const) {
        const el = ref.current;
        if (!el) continue;
        const side = direction === "back" ? 1 : -1;
        const active =
          frame.type !== "cancel" && frame.type !== "resist" && frame.direction === direction;
        if (frame.type === "progress" && active) {
          const p = Math.min(1, frame.progress);
          const eased = 1 - (1 - p) ** 2;
          el.style.transition = "none";
          el.style.opacity = String(Math.min(1, p * 1.5));
          el.style.transform = `translateX(${side * (HIDDEN + (SHOWN - HIDDEN) * eased)}px) scale(${0.8 + 0.2 * p})`;
          el.toggleAttribute("data-armed", frame.progress >= 1);
        } else if (frame.type === "commit" && active) {
          el.style.transition = "opacity 180ms ease-out, transform 180ms ease-out";
          el.style.opacity = "0";
          el.style.transform = `translateX(${side * SHOWN}px) scale(1.15)`;
        } else if (el.style.opacity !== "" && el.style.opacity !== "0") {
          el.style.transition = "opacity 200ms ease-out, transform 200ms ease-out";
          el.style.opacity = "0";
          el.style.transform = `translateX(${side * HIDDEN}px) scale(0.8)`;
          el.removeAttribute("data-armed");
        }
      }
    };

    // Trackpads report up to 120 events a second: paint the latest once per frame.
    let pending: SwipeFrame | null = null;
    let raf = 0;
    const off = trackpad.onScroll((event) => {
      const frame = recognizer.scroll(event);
      if (!frame) return;
      if (frame.type === "progress" || frame.type === "resist") {
        const end = frame.type === "resist";
        shown ??= !prefersReducedMotion() && cards.begin(frame.direction, end) ? "cards" : "arrow";
      }
      const as = shown;
      if (frame.type === "commit" || frame.type === "cancel") shown = null;
      if (as === "cards") {
        if (frame.type === "commit") cards.commit();
        else if (frame.type === "cancel") cards.cancel();
        else cards.drag(frame.travel, frame.progress >= 1);
        return;
      }
      // With reduced motion the end of the history shows nothing, as before.
      if (frame.type === "resist") return;
      if (frame.type === "commit") void host.app.runCommand(`core.${frame.direction}`);
      pending = frame;
      if (raf) return;
      raf = requestAnimationFrame(() => {
        raf = 0;
        if (pending) paint(pending);
        pending = null;
      });
    });
    return () => {
      off();
      cancelAnimationFrame(raf);
      cards.dispose();
      labels.dispose();
    };
  }, [host, trackpad]);

  if (!trackpad) return null;
  return (
    <>
      <div ref={backRef} aria-hidden data-testid="swipe-back" className={clsx(ARROW, "left-0")}>
        <ArrowLeftRegular />
      </div>
      <div
        ref={forwardRef}
        aria-hidden
        data-testid="swipe-forward"
        className={clsx(ARROW, "right-0")}
      >
        <ArrowRightRegular />
      </div>
    </>
  );
}
