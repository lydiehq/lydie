import { pathOfOpenAction } from "@lydie/platform";
import { PlatformProvider } from "@lydie/platform/react";
import { BackendProvider, HostProvider, isBrowserShortcut } from "@lydie/plugin-api";
import type { TabPath } from "@lydie/plugin-api";
import { ElasticHandle, useElasticPanel } from "@lydie/ui";
import clsx from "clsx";
import { useEffect, useLayoutEffect, useRef, useSyncExternalStore } from "react";
import type { CSSProperties, ReactNode } from "react";

import type { Host } from "../host/host.ts";
import { HostInternalContext } from "./context.ts";
import { guardFileDrops } from "./file-drop-guard.ts";
import { Layers } from "./Layers.tsx";
import { WindowLayout } from "./LayoutView.tsx";
import { Confirms, Overlays } from "./Overlays.tsx";
import { PanelToggle } from "./PanelToggle.tsx";
import { RightPanel } from "./RightPanel.tsx";
import { useSidebarPeek } from "./sidebar-peek.ts";
import { Sidebar } from "./Sidebar.tsx";
import { SwipeNavigation } from "./SwipeNavigation.tsx";
import { TOP_ROW_HEIGHT, topRowPad, useTitleBarInset, windowCorner } from "./title-bar.ts";
import { Toasts } from "./Toasts.tsx";

type Props = {
  host: Host;
  // Under the content cards, for states that need the person (a session that ended, lost access).
  banner?: ReactNode;
  // The app fills a box on a page that is not its own instead of the window: what is fixed to the
  // window's edges (the sidebar's peek, toasts) is fixed to the box's. The box needs a height.
  framed?: boolean;
};

// Expanded widths; both collapse to 0.
const SIDEBAR = { min: 200, max: 420, default: 260 };
const PANEL = { min: 260, max: 560, default: 300 };
// Between the content and the window's edge (`main`'s `pr-1.5 pb-1.5`), also on the left while
// the sidebar is closed.
const EDGE_GAP = 6;

// A phone, or a window as narrow: the sidebar is a drawer over the content, not a column beside
// it, which would leave the page a few words wide.
const NARROW = "(max-width: 767px)";
// No pointer that hovers (touch): the window's edge cannot show the sidebar.
const NO_HOVER = "(hover: none)";

function useMediaQuery(query: string): boolean {
  return useSyncExternalStore(
    (onChange) => {
      if (typeof matchMedia !== "function") return () => {};
      const list = matchMedia(query);
      list.addEventListener("change", onChange);
      return () => list.removeEventListener("change", onChange);
    },
    () => typeof matchMedia === "function" && matchMedia(query).matches,
    () => false,
  );
}

// The whole window: sidebar flush on the window background, then per tab group a tab bar on the
// background over a content card, and the right panel flush on the background. Sidebar and right
// panel resize and collapse elastically (use-elastic-panel.ts). Owns window-wide keyboard handling
// (commands, global undo).
export function LydieApp({ host, banner, framed = false }: Props) {
  const shell = useSyncExternalStore(host.shell.subscribe, host.shell.get);
  const narrow = useMediaQuery(NARROW);
  const noHover = useMediaQuery(NO_HOVER);
  // Open on a narrow screen: over the content until a page opens.
  const drawer = narrow && shell.sidebarOpen;
  const sidebarRef = useRef<HTMLDivElement>(null);
  const mainRef = useRef<HTMLDivElement>(null);
  const panelRef = useRef<HTMLDivElement>(null);
  const inset = useTitleBarInset(host.platform);
  const topRow = TOP_ROW_HEIGHT + topRowPad(inset);
  // Concentric with the window's corner across the gap; never tighter than a card's own 8 px.
  const corner = inset.corner - EDGE_GAP > 8 ? `${inset.corner - EDGE_GAP}px` : undefined;

  // Dialogs render outside the shell; the ones that reach the window's top (`Modal`'s "screen")
  // stay below the window buttons with this.
  const buttonsHeight = inset.left || inset.right ? inset.height : 0;
  useLayoutEffect(() => {
    if (!buttonsHeight) return;
    const { style } = document.documentElement;
    style.setProperty("--window-buttons-height", `${buttonsHeight}px`);
    return () => {
      style.removeProperty("--window-buttons-height");
    };
  }, [buttonsHeight]);

  // What stands in for the sidebar while it is narrower than that follows its width as drawn,
  // frame by frame, so nothing jumps when it opens or closes: the content's gap to the window's
  // edge, and the room for the window buttons in the top-left tab row (`TabBar`). On the row
  // itself, not as an inherited property of `main`, which would restyle every page each frame.
  const sidebarWidth = useRef(shell.sidebarOpen && !narrow ? shell.sidebarWidth : 0);
  const followSidebar = (width: number) => {
    sidebarWidth.current = width;
    const main = mainRef.current;
    if (!main) return;
    main.style.paddingLeft = `${Math.max(0, EDGE_GAP - width)}px`;
    main
      .querySelector<HTMLElement>("[data-window-inset]")
      ?.style.setProperty("--sidebar-width", `${width}px`);
  };
  // Also after each render: the first one, and a row React has since replaced.
  useLayoutEffect(() => followSidebar(sidebarWidth.current));

  const {
    attachPanel: attachSidebar,
    attachContent: attachSidebarContent,
    ...sidebar
  } = useElasticPanel({
    side: "left",
    collapsed: !shell.sidebarOpen || narrow,
    width: shell.sidebarWidth,
    collapsedWidth: 0,
    minWidth: SIDEBAR.min,
    maxWidth: SIDEBAR.max,
    defaultWidth: SIDEBAR.default,
    // Closed, its edge is the window's: the toggle in the tab row opens it.
    resizableWhenCollapsed: false,
    onCommit: (next) =>
      host.shell.set((s) => ({ ...s, sidebarOpen: !next.collapsed, sidebarWidth: next.width })),
    onWidth: followSidebar,
  });
  const {
    attachPanel: attachRightPanel,
    attachContent: attachRightPanelContent,
    ...panel
  } = useElasticPanel({
    side: "right",
    collapsed: !shell.panelOpen,
    width: shell.panelWidth,
    collapsedWidth: 0,
    minWidth: PANEL.min,
    maxWidth: PANEL.max,
    defaultWidth: PANEL.default,
    // Closed, its edge is the editor's scrollbar: the toggle opens it.
    resizableWhenCollapsed: false,
    onCommit: (next) =>
      host.shell.set((s) => ({ ...s, panelOpen: !next.collapsed, panelWidth: next.width })),
  });
  const sidebarHidden = sidebar.collapsed && !sidebar.switching;
  const panelHidden = panel.collapsed && !panel.switching;
  const shellRef = useRef<HTMLDivElement>(null);
  const peek = useSidebarPeek({
    enabled: sidebarHidden && !narrow && !noHover,
    shell: shellRef,
    card: sidebarRef,
  });
  const peeking = peek !== "closed";
  // Drawn over the content: peeking, or the drawer.
  const floating = peeking || drawer;

  // A window that is or becomes narrow shows its page, not the drawer over it, and has its sidebar
  // back once it is wide. Before the paint, so the drawer does not flash open.
  const reopens = useRef(false);
  useLayoutEffect(() => {
    if (narrow) {
      if (!reopens.current) reopens.current = host.shell.get().sidebarOpen;
      host.shell.set((s) => (s.sidebarOpen ? { ...s, sidebarOpen: false } : s));
    } else if (reopens.current) {
      reopens.current = false;
      host.shell.set((s) => ({ ...s, sidebarOpen: true }));
    }
  }, [host, narrow]);

  useEffect(() => guardFileDrops(window), []);

  // The drawer closes once a page or an overlay (settings, the palette) opens from it, on Escape,
  // or on a tap beside it.
  useEffect(() => {
    if (!drawer) return;
    const where = () => {
      const tab = host.app.activeTab();
      return tab ? (tab.opening ?? tab.path) : null;
    };
    const from = where();
    const close = () => host.shell.set((s) => ({ ...s, sidebarOpen: false }));
    const off = host.app.subscribeActiveTab(() => {
      if (where() !== from) close();
    });
    const offOverlay = host.overlay.subscribe(() => {
      if (host.overlay.get()) close();
    });
    const onKey = (event: KeyboardEvent) => {
      if (event.key === "Escape" && !event.defaultPrevented) close();
    };
    window.addEventListener("keydown", onKey);
    return () => {
      off();
      offOverlay();
      window.removeEventListener("keydown", onKey);
    };
  }, [drawer, host]);

  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      host.handleKey(event);
    };
    // In a browser tab the browser's own shortcuts reach nothing in the page (editor, tables,
    // plugins), so none of them can take one over.
    const leaveToBrowser = (event: KeyboardEvent) => {
      if (isBrowserShortcut(event, host.mac)) event.stopImmediatePropagation();
    };
    const browserTab = Boolean(host.platform.capabilities.browserTab);
    if (browserTab) window.addEventListener("keydown", leaveToBrowser, true);
    const onMouseUp = (event: MouseEvent) => {
      // Mouse back/forward buttons navigate tabs, never the page.
      if (event.button === 3 || event.button === 4) event.preventDefault();
    };
    window.addEventListener("keydown", onKey);
    window.addEventListener("mouseup", onMouseUp);
    const offMenu = host.platform.menus.onAction((id) => {
      const path = pathOfOpenAction(id);
      if (path !== null) host.app.open(path as TabPath);
      else if (host.app.commands().some((c) => c.id === id)) void host.app.runCommand(id);
    });
    const flush = () => void host.layout.flush();
    window.addEventListener("pagehide", flush);
    return () => {
      if (browserTab) window.removeEventListener("keydown", leaveToBrowser, true);
      window.removeEventListener("keydown", onKey);
      window.removeEventListener("mouseup", onMouseUp);
      window.removeEventListener("pagehide", flush);
      offMenu();
    };
  }, [host]);

  // Focus follows a toggled sidebar: into it when it opens, out of it when it closes.
  const previousOpen = useRef(shell.sidebarOpen);
  useEffect(() => {
    if (previousOpen.current === shell.sidebarOpen) return;
    previousOpen.current = shell.sidebarOpen;
    const active = document.activeElement;
    if (shell.sidebarOpen) {
      if (active === document.body || !active) {
        sidebarRef.current?.querySelector<HTMLElement>("button, [tabindex='0']")?.focus();
      }
    } else if (!active || active === document.body || sidebarRef.current?.contains(active)) {
      mainRef.current?.querySelector<HTMLElement>("[role=tab][aria-selected=true]")?.focus();
    }
  }, [shell.sidebarOpen]);

  // And out of the peek as it goes, before it turns inert.
  useEffect(() => {
    if (peek !== "leaving" || !sidebarRef.current?.contains(document.activeElement)) return;
    mainRef.current?.querySelector<HTMLElement>("[role=tab][aria-selected=true]")?.focus();
  }, [peek]);

  useEffect(() => {
    if (!shell.panelOpen) return;
    const active = document.activeElement;
    if (!active || active === document.body)
      panelRef.current?.querySelector<HTMLElement>("[role=tab]")?.focus();
  }, [shell.panelOpen]);

  return (
    <PlatformProvider platform={host.platform}>
      <BackendProvider backend={host.backend}>
        <HostProvider host={host.bridge}>
          <HostInternalContext value={host}>
            <div
              ref={shellRef}
              className={clsx(
                "flex w-full overflow-hidden bg-canvas text-gray-900",
                // Layout containment makes the box what fixed elements inside it are placed in.
                framed ? "h-full contain-layout" : "h-dvh",
              )}
              data-framed={framed || undefined}
              style={{ "--window-corner": corner } as CSSProperties}
              data-testid="app-shell"
            >
              <div
                ref={attachSidebar}
                id="app-sidebar"
                className="relative h-full shrink-0 overflow-clip"
                data-collapsed={sidebar.collapsed || undefined}
              >
                {/* The full sidebar stays mounted while collapsed (hidden and inert), so it comes
                    back instantly with its tree state. It fades while the width animates. */}
                <div
                  ref={attachSidebarContent}
                  inert={sidebar.collapsed && !floating}
                  className={clsx(
                    "h-full transition-opacity duration-150 motion-reduce:transition-none",
                    floating && "transition-none",
                    sidebar.collapsed && !floating ? "opacity-0" : "opacity-100 delay-75",
                  )}
                  style={
                    sidebarHidden && !floating
                      ? { visibility: "hidden", contentVisibility: "hidden" }
                      : undefined
                  }
                >
                  {/* Peeking, the same sidebar floats over the content (fixed, so the collapsed
                      panel does not clip it), 4 px inside the content card as the collections'
                      page sheet does: the card's top and left hairlines, then the gap. Its corners
                      by the card's follow them (8 px less the hairline and the gap). */}
                  <div
                    ref={sidebarRef}
                    data-peek={peeking ? peek : undefined}
                    data-testid={peeking ? "sidebar-peek" : drawer ? "sidebar-drawer" : undefined}
                    className={clsx(
                      drawer
                        ? "fixed inset-y-0 left-0 z-40 w-[min(300px,85vw)] animate-in overflow-hidden bg-canvas shadow-popover duration-200 slide-in-from-left motion-reduce:animate-none"
                        : peeking
                          ? "fixed bottom-[11px] left-[11px] z-40 overflow-hidden rounded-lg rounded-l-[3px] bg-elevated shadow-popover"
                          : "h-full",
                      peek === "leaving" && "pointer-events-none",
                    )}
                    style={peeking ? { top: topRow + 5, width: shell.sidebarWidth } : undefined}
                  >
                    <Sidebar />
                  </div>
                </div>
              </div>
              {drawer && (
                <div
                  aria-hidden
                  data-testid="sidebar-drawer-backdrop"
                  className="fixed inset-0 z-30 bg-gray-950/25"
                  onPointerDown={() => host.shell.set((s) => ({ ...s, sidebarOpen: false }))}
                />
              )}
              {/* Collapsed, the window's left edge opens the peek (`useSidebarPeek`). */}
              {sidebarHidden && !narrow && !noHover && (
                <div
                  aria-hidden
                  data-sidebar-peek-trigger=""
                  className="fixed bottom-0 left-0 z-40 w-2"
                  style={{ top: topRow }}
                />
              )}
              <ElasticHandle panel={sidebar} controls="app-sidebar" label="Resize sidebar" />
              <main
                ref={mainRef}
                // Open, the card meets the sidebar's edge, so its items' 8 px padding is the gap on
                // both sides (window edge on the left, card on the right); closed, the left gap
                // is `followSidebar`'s.
                className="relative flex min-w-0 grow flex-col pr-1.5 pb-1.5"
              >
                {/* With a banner under them, the banner is what sits in the window's corners. */}
                <div className="flex min-h-0 grow has-[~[data-shell-banner]:not(:empty)]:[--window-corner:initial]">
                  {/* The cards at the bottom corners of the layout are in the window's corners
                      unless the sidebar or the right panel is beside them. */}
                  <div
                    className="flex min-w-0 grow"
                    style={
                      {
                        "--corner-bl": sidebar.collapsed ? "var(--window-corner)" : undefined,
                        "--corner-br": panel.collapsed ? "var(--window-corner)" : undefined,
                      } as CSSProperties
                    }
                  >
                    <WindowLayout />
                  </div>
                  <ElasticHandle
                    panel={panel}
                    controls="app-right-panel"
                    label="Resize right panel"
                  />
                  <div
                    ref={attachRightPanel}
                    id="app-right-panel"
                    className="h-full shrink-0 overflow-clip"
                  >
                    {/* Keeps its own width while the panel slides, so it moves out of view
                        instead of reflowing; skipped entirely while closed. */}
                    <div
                      ref={attachRightPanelContent}
                      inert={panel.collapsed}
                      className={clsx(
                        "h-full pl-1.5 transition-opacity duration-150 motion-reduce:transition-none",
                        panel.collapsed && "opacity-0",
                      )}
                      style={{
                        minWidth: PANEL.min,
                        ...(panelHidden ? { contentVisibility: "hidden" as const } : {}),
                      }}
                    >
                      <div ref={panelRef} className="h-full">
                        {(!panelHidden || shell.panelOpen) && <RightPanel />}
                      </div>
                    </div>
                  </div>
                </div>
                <PanelToggle />
                {/* Persistent status that needs action sits under the cards, away from the
                    title-bar row. */}
                {banner && (
                  <div
                    data-shell-banner=""
                    className="surface-depth mt-1.5 shrink-0 overflow-hidden rounded-lg empty:hidden"
                    style={{
                      borderBottomLeftRadius: sidebar.collapsed ? windowCorner : undefined,
                      borderBottomRightRadius: windowCorner,
                    }}
                  >
                    {banner}
                  </div>
                )}
              </main>
              <Layers />
              <Overlays />
              <Confirms />
              <Toasts />
              <SwipeNavigation />
            </div>
          </HostInternalContext>
        </HostProvider>
      </BackendProvider>
    </PlatformProvider>
  );
}
