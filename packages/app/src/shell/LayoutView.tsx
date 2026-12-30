import { docIdOf, docPath, HOME_PATH } from "@lydie/contract";
import type { Layout, LayoutNode, Tab, TabGroup, TabHistoryEntry, TabPath } from "@lydie/contract";
import {
  ContributionBoundary,
  DRAG_TYPES,
  TabProvider,
  useContributions,
  useShortcut,
  useStatus,
} from "@lydie/plugin-api";
import type { TabFill, TabInfo, TabTint } from "@lydie/plugin-api";
import type { Side } from "@lydie/runtime/layout";
import {
  AddRegular,
  Button,
  buttonStyles,
  CloseRegular,
  ContextMenu,
  EmptyState,
  focusRingClass,
  prefersReducedMotion,
  SyncIndicator,
  WithTooltip,
} from "@lydie/ui";
import type { ContextMenuItem } from "@lydie/ui";
import clsx from "clsx";
import {
  memo,
  useEffect,
  useEffectEvent,
  useId,
  useLayoutEffect,
  useRef,
  useState,
  useSyncExternalStore,
} from "react";
import type { CSSProperties, DragEvent, KeyboardEvent, MouseEvent, ReactNode } from "react";
import { flushSync } from "react-dom";

import { findView } from "../host/views.ts";
import { jsonEqual, useHostInternal, useSelector } from "./context.ts";
import { NavigationButtons } from "./NavigationButtons.tsx";
import { panelToggleRoom } from "./PanelToggle.tsx";
import { ResizeHandle } from "./ResizeHandle.tsx";
import { SidebarIcon } from "./SidebarIcon.tsx";
import { hideDragImage, prepareDragImage, tabDrag } from "./tab-drag.ts";
import type { ActiveTabDrag } from "./tab-drag.ts";
import { enterTab, leaveTab } from "./tab-marquee.ts";
import {
  dragStyle,
  noDragStyle,
  TOP_ROW_HEIGHT,
  topRowPad,
  useTitleBarInset,
} from "./title-bar.ts";

export const TAB_MIME = DRAG_TYPES.tab;
export const DOC_MIME = DRAG_TYPES.doc;

type Shape =
  | { type: "group"; id: string }
  | { type: "split"; id: string; direction: "row" | "column"; sizes: number[]; children: Shape[] };

function shapeOf(node: LayoutNode): Shape {
  if (node.type === "group") return { type: "group", id: node.id };
  return {
    type: "split",
    id: node.id,
    direction: node.direction,
    sizes: node.sizes,
    children: node.children.map(shapeOf),
  };
}

function windowOf(layout: Layout, windowId: string) {
  return layout.windows.find((w) => w.id === windowId) ?? layout.windows[0]!;
}

type Ends = {
  topLeft: string;
  topRight: string;
  top: string[];
  bottomLeft: string;
  bottomRight: string;
};

// The group at the top left (gets the title-bar inset when the sidebar is closed) and at the top
// right (gets the right-panel toggle), and every group along the window's top (their tab rows are
// as tall as the title bar). The groups at the bottom corners can be in the window's corners.
function corners(shape: Shape): Ends {
  const walk = (s: Shape, side: "left" | "right", end: "top" | "bottom" = "top"): string => {
    if (s.type === "group") return s.id;
    const pick =
      s.direction === "row"
        ? side === "left"
          ? s.children[0]!
          : s.children.at(-1)!
        : end === "top"
          ? s.children[0]!
          : s.children.at(-1)!;
    return walk(pick, side, end);
  };
  const top = (s: Shape): string[] =>
    s.type === "group"
      ? [s.id]
      : s.direction === "row"
        ? s.children.flatMap(top)
        : top(s.children[0]!);
  return {
    topLeft: walk(shape, "left"),
    topRight: walk(shape, "right"),
    top: top(shape),
    bottomLeft: walk(shape, "left", "bottom"),
    bottomRight: walk(shape, "right", "bottom"),
  };
}

// A view stays mounted while its tab moves within a page (to a heading).
export function pageKey(path: TabPath): string {
  return path.split("#")[0]!;
}

export function WindowLayout() {
  const host = useHostInternal();
  const shape = useSelector(
    host.subscribeLayout,
    host.getLayout,
    (s) => shapeOf(windowOf(s, host.windowId).root),
    jsonEqual,
  );
  // The panes the window opens with are here already: none of them arrives.
  useState(() => {
    for (const id of groupIds(shape)) seenPanes.add(id);
  });
  const ends = corners(shape);
  return <NodeView shape={shape} ends={ends} />;
}

function NodeView({ shape, ends }: { shape: Shape; ends: Ends }) {
  if (shape.type === "group") {
    return (
      <GroupView
        groupId={shape.id}
        top={ends.top.includes(shape.id)}
        topLeft={ends.topLeft === shape.id}
        topRight={ends.topRight === shape.id}
        bottomLeft={ends.bottomLeft === shape.id}
        bottomRight={ends.bottomRight === shape.id}
      />
    );
  }
  return <SplitView shape={shape} ends={ends} />;
}

function SplitView({ shape, ends }: { shape: Extract<Shape, { type: "split" }>; ends: Ends }) {
  const host = useHostInternal();
  const container = useRef<HTMLDivElement>(null);
  const start = useRef<number[] | null>(null);
  const row = shape.direction === "row";

  const resize = (index: number, deltaPx: number) => {
    const el = container.current;
    const base = start.current ?? shape.sizes;
    if (!el) return;
    const total = row ? el.clientWidth : el.clientHeight;
    if (total <= 0) return;
    const delta = deltaPx / total;
    const sizes = [...base];
    const pair = base[index]! + base[index + 1]!;
    const a = Math.min(pair - 0.05, Math.max(0.05, base[index]! + delta));
    sizes[index] = a;
    sizes[index + 1] = pair - a;
    host.dispatch({ type: "resize", splitId: shape.id, sizes });
  };

  const children: ReactNode[] = [];
  shape.children.forEach((child, i) => {
    if (i > 0) {
      children.push(
        <ResizeHandle
          key={`handle-${child.id}`}
          orientation={row ? "vertical" : "horizontal"}
          label="Resize panes"
          value={Math.round((shape.sizes[i - 1] ?? 0) * 100)}
          onDragStart={() => (start.current = shape.sizes)}
          onDragEnd={() => (start.current = null)}
          onDrag={(delta) => resize(i - 1, delta)}
          onStep={(delta) => {
            start.current = null;
            resize(i - 1, delta * 2);
          }}
          onReset={() =>
            host.dispatch({ type: "resize", splitId: shape.id, sizes: shape.sizes.map(() => 1) })
          }
        />,
      );
    }
    children.push(
      <Pane
        key={child.id}
        id={child.id}
        arrives={child.type === "group"}
        size={shape.sizes[i] ?? 1}
      >
        <NodeView shape={child} ends={ends} />
      </Pane>,
    );
  });
  return (
    <div
      ref={container}
      className={clsx("flex min-h-0 min-w-0 grow", row ? "flex-row" : "flex-col")}
    >
      {children}
    </div>
  );
}

// Panes that have been on screen. One that has not, and is a pane of tabs opened beside another,
// slides in from its far edge instead of appearing at its full size.
const seenPanes = new Set<string>();
const PANE_IN_MS = 340;

function groupIds(shape: Shape): string[] {
  return shape.type === "group" ? [shape.id] : shape.children.flatMap(groupIds);
}

function Pane({
  id,
  arrives,
  size,
  children,
}: {
  id: string;
  // A pane of tabs (not a nested split, whose panes were here before it).
  arrives: boolean;
  size: number;
  children: ReactNode;
}) {
  const el = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    const node = el.current;
    const fresh = arrives && !seenPanes.has(id);
    seenPanes.add(id);
    if (!node || !fresh || typeof node.animate !== "function") return;
    if (prefersReducedMotion()) return;
    // It comes in from the edge it was opened towards, over its own place: the panes beside it
    // take their new size at once, so nothing in them is laid out again on every frame.
    const along = node.parentElement?.classList.contains("flex-col") ? "Y" : "X";
    const parent = node.parentElement;
    if (parent) parent.style.overflow = "hidden";
    const animation = node.animate(
      [
        { transform: `translate${along}(28%)`, opacity: 0 },
        { transform: "none", opacity: 1 },
      ],
      { duration: PANE_IN_MS, easing: "cubic-bezier(0.23, 1, 0.32, 1)" },
    );
    const done = () => {
      if (parent) parent.style.overflow = "";
    };
    // Cut short (the pane closed again) is not an error.
    animation.finished.catch(() => {});
    animation.addEventListener("finish", done);
    animation.addEventListener("cancel", done);
    return () => animation.cancel();
    // Once, when the pane first shows.
    // oxlint-disable-next-line react-hooks/exhaustive-deps
  }, []);
  return (
    <div ref={el} className="flex min-h-0 min-w-0" style={{ flex: `${size} 1 0px` }}>
      {children}
    </div>
  );
}

type GroupShape = { tabIds: string[]; activeTabId: string | null };

function useGroup(groupId: string): GroupShape {
  const host = useHostInternal();
  return useSelector(
    (l) => host.layout.subscribeGroup(groupId, l),
    () => host.layout.getGroup(groupId),
    (g: TabGroup | null) => ({
      tabIds: g?.tabs.map((t) => t.id) ?? [],
      activeTabId: g?.activeTabId ?? null,
    }),
    jsonEqual,
  );
}

function useFocusedGroup(): string {
  const host = useHostInternal();
  return useSelector(
    host.subscribeLayout,
    host.getLayout,
    (s) => windowOf(s, host.windowId).activeGroupId,
  );
}

function usePool(): number {
  const host = useHostInternal();
  return useSyncExternalStore(host.pool.subscribe, host.pool.version, host.pool.version);
}

type DropZone = Side | "center" | null;

function zoneAt(event: DragEvent<HTMLElement>): DropZone {
  const rect = event.currentTarget.getBoundingClientRect();
  const x = (event.clientX - rect.left) / rect.width;
  const y = (event.clientY - rect.top) / rect.height;
  const edge = 0.22;
  if (x < edge) return "left";
  if (x > 1 - edge) return "right";
  if (y < edge) return "up";
  if (y > 1 - edge) return "down";
  return "center";
}

// The preview is a card of its own inside the group's card, inset by a gap. Only top/right/
// bottom/left change between zones, so it glides from one to the next instead of jumping.
const GAP = 6;
const HALF = `calc(50% + ${GAP / 2}px)`;
const ZONE_RECT: Record<Exclude<DropZone, null>, CSSProperties> = {
  center: { top: GAP, right: GAP, bottom: GAP, left: GAP },
  left: { top: GAP, right: HALF, bottom: GAP, left: GAP },
  right: { top: GAP, right: GAP, bottom: GAP, left: HALF },
  up: { top: GAP, right: GAP, bottom: HALF, left: GAP },
  down: { top: HALF, right: GAP, bottom: GAP, left: GAP },
};
const ZONE_LABEL: Record<Exclude<DropZone, null>, string> = {
  center: "Open here",
  left: "Split left",
  right: "Split right",
  up: "Split up",
  down: "Split down",
};
const EASE = "cubic-bezier(0.32, 0.72, 0, 1)";

// Where a drop lands, after Dia: a soft card fills that part of the pane, the rest dims a little,
// and a pill names the result. It stays mounted while fading out, so it leaves where it was.
function DropPreview({ zone }: { zone: DropZone }) {
  const [shown, setShown] = useState<Exclude<DropZone, null>>(zone ?? "center");
  if (zone && zone !== shown) setShown(zone);
  const visible = zone !== null;
  const split = shown !== "center";
  return (
    <div aria-hidden className="pointer-events-none absolute inset-0 z-20">
      <div
        className={clsx(
          "absolute inset-0 bg-gray-950/4 transition-opacity duration-200 motion-reduce:transition-none",
          visible && split ? "opacity-100" : "opacity-0",
        )}
      />
      <div
        data-testid={visible ? `drop-zone-${shown}` : undefined}
        className={clsx(
          "absolute flex items-center justify-center rounded-[10px] bg-elevated/70 shadow-lg ring-1 ring-gray-950/10 backdrop-blur-md",
          "motion-reduce:transition-none",
          visible ? "scale-100 opacity-100" : "scale-[0.97] opacity-0",
        )}
        style={{
          ...ZONE_RECT[shown],
          transition: `top 280ms ${EASE}, right 280ms ${EASE}, bottom 280ms ${EASE}, left 280ms ${EASE}, opacity 160ms ease-out, scale 220ms ${EASE}`,
        }}
      >
        <span className="flex items-center gap-2 rounded-full bg-gray-950/5 py-1 pr-3 pl-2 text-xs font-medium text-gray-600">
          <ZoneGlyph zone={shown} />
          {ZONE_LABEL[shown]}
        </span>
      </div>
    </div>
  );
}

// A tiny pane with the part the drop takes filled in.
function ZoneGlyph({ zone }: { zone: Exclude<DropZone, null> }) {
  const fill: Record<Exclude<DropZone, null>, string> = {
    center: "inset-0.5",
    left: "inset-y-0.5 left-0.5 w-[calc(50%-2px)]",
    right: "inset-y-0.5 right-0.5 w-[calc(50%-2px)]",
    up: "inset-x-0.5 top-0.5 h-[calc(50%-2px)]",
    down: "inset-x-0.5 bottom-0.5 h-[calc(50%-2px)]",
  };
  return (
    <span className="relative h-3 w-4 rounded-[3px] ring-1 ring-gray-950/30">
      <span className={clsx("absolute rounded-[1.5px] bg-gray-950/45", fill[zone])} />
    </span>
  );
}

// Where a document dragged in from elsewhere will open in the tab row: a gap that opens to a
// ghost pill. A dragged tab needs none: it is in the row itself (tab-drag.ts).
function TabDropGap() {
  return (
    <div
      aria-hidden
      className="h-7.5 w-10 shrink-0 rounded-lg bg-gray-950/5 ring-1 ring-gray-950/10 ring-inset transition-[width,opacity] duration-200 ease-out starting:w-0 starting:opacity-0 motion-reduce:transition-none"
    />
  );
}

function hasDragData(event: DragEvent) {
  const types = event.dataTransfer.types;
  return types.includes(TAB_MIME) || types.includes(DOC_MIME);
}

const GroupView = memo(function GroupView({
  groupId,
  top,
  topLeft,
  topRight,
  bottomLeft,
  bottomRight,
}: {
  groupId: string;
  top: boolean;
  topLeft: boolean;
  topRight: boolean;
  bottomLeft: boolean;
  bottomRight: boolean;
}) {
  const host = useHostInternal();
  const { tabIds, activeTabId } = useGroup(groupId);
  const focusedGroupId = useFocusedGroup();
  usePool();
  const [zone, setZone] = useState<DropZone>(null);
  const focused = focusedGroupId === groupId;
  const mounted = tabIds.filter((id) => id === activeTabId || host.pool.has(id));
  // The first tab sits on the card's left edge unless the sidebar toggle comes before it (the
  // top-left group). Then the active first tab runs straight down into the card, whose corner
  // gives way to it.
  const tabsAtEdge = !topLeft;

  const onDrop = (event: DragEvent<HTMLDivElement>) => {
    const target = zoneAt(event);
    setZone(null);
    const tabId = event.dataTransfer.getData(TAB_MIME);
    const docId = event.dataTransfer.getData(DOC_MIME);
    if (!tabId && !docId) return;
    event.preventDefault();
    tabDrag.end();
    if (tabId) {
      if (target === "center" || target === null) host.dispatch({ type: "move", tabId, groupId });
      else host.dispatch({ type: "moveToSplit", tabId, groupId, side: target });
    } else if (docId) {
      const path = docPath(docId);
      if (target === "center" || target === null)
        host.dispatch({ type: "open", path, groupId, mode: "tab" });
      else host.dispatch({ type: "split", groupId, side: target, path });
    }
  };

  const onMouseUp = (event: MouseEvent) => {
    // In a browser tab the mouse's back and forward buttons are the browser's.
    if (!activeTabId || host.platform.capabilities.browserTab) return;
    if (event.button === 3) host.dispatch({ type: "back", tabId: activeTabId });
    else if (event.button === 4) host.dispatch({ type: "forward", tabId: activeTabId });
    else return;
    event.preventDefault();
  };

  return (
    // Focus and pointer handlers only track which group is active; the tabs and views inside are
    // the interactive elements.
    // oxlint-disable-next-line jsx-a11y/no-noninteractive-element-interactions
    <section
      aria-label="Tab group"
      data-testid="tab-group"
      data-group-id={groupId}
      data-focused={focused || undefined}
      className="flex min-h-0 min-w-0 grow flex-col"
      onFocusCapture={() => {
        if (!focused) host.dispatch({ type: "focusGroup", groupId });
      }}
      onPointerDownCapture={() => {
        if (!focused) host.dispatch({ type: "focusGroup", groupId });
      }}
      onMouseUp={onMouseUp}
    >
      <TabBar
        groupId={groupId}
        tabIds={tabIds}
        activeTabId={activeTabId}
        focused={focused}
        top={top}
        topLeft={topLeft}
        topRight={topRight}
      />
      <div
        data-testid="tab-group-card"
        className={clsx(
          // As round as the tabs (TAB_CORNER), so the card and its active tab read as one shape.
          "surface-depth relative min-h-0 grow overflow-hidden rounded-[10px] bg-surface",
          tabsAtEdge && activeTabId !== null && tabIds[0] === activeTabId && "rounded-tl-none",
        )}
        // In a corner of the window, the card follows its curve (`--corner-bl` and `--corner-br`
        // are set by `LydieApp` while nothing is beside the layout on that side).
        style={{
          borderBottomLeftRadius: bottomLeft ? "var(--corner-bl, var(--radius-lg))" : undefined,
          borderBottomRightRadius: bottomRight ? "var(--corner-br, var(--radius-lg))" : undefined,
        }}
        onDragOver={(event) => {
          if (!hasDragData(event)) return;
          event.preventDefault();
          event.dataTransfer.dropEffect = "move";
          const next = zoneAt(event);
          if (next !== zone) setZone(next);
        }}
        onDragLeave={(event) => {
          if (!event.currentTarget.contains(event.relatedTarget as Node | null)) setZone(null);
        }}
        onDrop={onDrop}
      >
        {mounted.map((id) => (
          <TabSlot
            key={id}
            tabId={id}
            groupId={groupId}
            active={id === activeTabId}
            focused={focused && id === activeTabId}
          />
        ))}
        <DropPreview zone={zone} />
      </div>
    </section>
  );
});

function useTabPath(tabId: string): TabPath | null {
  const host = useHostInternal();
  return useSelector(
    (l) => host.layout.subscribeTab(tabId, l),
    () => host.layout.getTab(tabId),
    (t: Tab | null) => t?.path ?? null,
  );
}

function useTabPinned(tabId: string): boolean {
  const host = useHostInternal();
  return useSelector(
    (l) => host.layout.subscribeTab(tabId, l),
    () => host.layout.getTab(tabId),
    (t: Tab | null) => t?.pinned ?? false,
  );
}

// How long a tab rests on a page before the pages beside it in its history are mounted.
const NEIGHBOUR_DELAY_MS = 400;

type Neighbour = { path: TabPath; state: TabHistoryEntry["state"] };

function useTabNeighbours(tabId: string): readonly (Neighbour | null)[] {
  const host = useHostInternal();
  const subscribe = (l: () => void) => host.layout.subscribeTab(tabId, l);
  const get = () => host.layout.getTab(tabId);
  const back = useSelector(subscribe, get, (t: Tab | null) => t?.back.at(-1) ?? null);
  const forward = useSelector(subscribe, get, (t: Tab | null) => t?.forward[0] ?? null);
  return [back, forward];
}

// One tab's pages. Mounted while visible or pooled; hidden ones keep their DOM, state and scroll
// position but are skipped by layout and paint (content-visibility) and by focus and the a11y tree.
// The visible tab also keeps the pages one step back and forward in its history mounted, hidden:
// going there shows a page that is already here, and a swipe slides the real one in
// (swipe-cards.ts). A page that was not here yet is mounted once the tab has rested.
const TabSlot = memo(function TabSlot({
  tabId,
  groupId,
  active,
  focused,
}: {
  tabId: string;
  groupId: string;
  active: boolean;
  focused: boolean;
}) {
  const path = useTabPath(tabId);
  const neighbours = useTabNeighbours(tabId);
  const current = path ? pageKey(path) : null;
  const [rested, setRested] = useState<string | null>(null);
  // In the order they were mounted, so a page never moves in the DOM (which would lose its scroll).
  const [mounted, setMounted] = useState<readonly string[]>([]);
  useEffect(() => {
    if (!active || !current) return;
    const timer = setTimeout(() => setRested(current), NEIGHBOUR_DELAY_MS);
    return () => clearTimeout(timer);
  }, [active, current]);
  if (!path || !current) return null;

  const kept = new Map<string, Neighbour>();
  if (active) {
    for (const neighbour of neighbours) {
      const key = neighbour ? pageKey(neighbour.path) : null;
      if (!neighbour || !key || key === current || kept.has(key)) continue;
      if (mounted.includes(key) || rested === current) kept.set(key, neighbour);
    }
  }
  const wanted = new Set([current, ...kept.keys()]);
  const next = [...mounted.filter((key) => wanted.has(key))];
  for (const key of wanted) if (!next.includes(key)) next.push(key);
  if (next.length !== mounted.length || next.some((key, i) => key !== mounted[i])) setMounted(next);

  return next.map((key) => {
    const neighbour = kept.get(key);
    return (
      <TabPage
        key={key}
        tabId={tabId}
        groupId={groupId}
        path={neighbour ? neighbour.path : path}
        kept={neighbour ?? null}
        active={active}
        focused={focused}
      />
    );
  });
});

// A kept page (`kept`) is its view in a tab of its own that is not in the layout, with the state
// its history entry holds: what it registers and writes by tab id stays apart from the page shown.
function TabPage({
  tabId,
  groupId,
  path,
  kept,
  active,
  focused,
}: {
  tabId: string;
  groupId: string;
  path: TabPath;
  kept: Neighbour | null;
  active: boolean;
  focused: boolean;
}) {
  const views = useContributions("view");
  const key = pageKey(path);
  const shown = kept === null;
  const tab: TabInfo = shown
    ? { id: tabId, groupId, path, isActive: active, isFocused: focused }
    : { id: `${tabId}:kept:${key}`, groupId, path, isActive: false, isFocused: false };
  const view = findView(views, path);
  return (
    <div
      role={shown ? "tabpanel" : undefined}
      id={shown ? `tabpanel-${tabId}` : undefined}
      aria-labelledby={shown ? `tab-${tabId}` : undefined}
      data-testid={shown ? "tab-view" : undefined}
      data-tab-id={tabId}
      data-page={key}
      data-page-kept={shown ? undefined : ""}
      data-active={(shown && active) || undefined}
      data-focused={(shown && focused) || undefined}
      inert={!shown || !active}
      // isolate: a view's own z-indexes (sticky table headers, popovers) stay below the drop preview.
      // clip, not hidden: hidden can still be scrolled, so focus in something sliding in from the
      // edge (a collection's page panel and its title) would shift the whole view sideways.
      className="isolate absolute inset-0 flex flex-col overflow-clip"
      style={active ? undefined : { visibility: "hidden", contentVisibility: "hidden" }}
    >
      <TabProvider tab={tab} state={kept?.state}>
        {view ? (
          <ContributionBoundary pluginId={view.pluginId} label="View" resetKey={key}>
            <view.component key={key} tab={tab} />
          </ContributionBoundary>
        ) : (
          <EmptyState className="h-full" title="Nothing can show this page" description={key} />
        )}
      </TabProvider>
    </div>
  );
}

// The tab row's plus and close glyphs are drawn at different sizes; a stroke fixed in screen
// pixels keeps them the same weight (MingCute's 2-unit stroke would scale with each).
const tabRowIconStroke =
  "[&_path]:[vector-effect:non-scaling-stroke] [&_path]:[stroke-width:1.3px]";

// The row's tabs with the leaving ones put back where they were drawn: after the nearest tab
// before them that is still drawn.
function withLeaving(tabIds: string[], shown: string[], leaving: string[]): string[] {
  const out = [...tabIds];
  shown.forEach((id, i) => {
    if (!leaving.includes(id)) return;
    const before = shown.slice(0, i).findLast((other) => out.includes(other));
    out.splice(before === undefined ? 0 : out.indexOf(before) + 1, 0, id);
  });
  return out;
}

function TabBar({
  groupId,
  tabIds,
  activeTabId,
  focused,
  top,
  topLeft,
  topRight,
}: {
  groupId: string;
  tabIds: string[];
  activeTabId: string | null;
  // Whether this group has focus (with splits, its active tab is drawn stronger).
  focused: boolean;
  // Along the window's top, not under another group.
  top: boolean;
  topLeft: boolean;
  topRight: boolean;
}) {
  const host = useHostInternal();
  const inset = useTitleBarInset(host.platform);
  const sidebarOpen = useSyncExternalStore(
    host.shell.subscribe,
    () => host.shell.get().sidebarOpen,
  );
  const sidebarWidth = useSyncExternalStore(
    host.shell.subscribe,
    () => host.shell.get().sidebarWidth,
  );
  const panelOpen = useSyncExternalStore(host.shell.subscribe, () => host.shell.get().panelOpen);
  const sidebarKeys = useShortcut("core.toggleSidebar");
  const newTabKeys = useShortcut("core.newTab");
  const [dropIndex, setDropIndex] = useState<number | null>(null);
  // A drag cancelled over the row ends without a dragleave that says it left.
  const dropping = dropIndex !== null;
  useEffect(() => {
    if (!dropping) return;
    const clear = () => setDropIndex(null);
    document.addEventListener("dragend", clear, true);
    document.addEventListener("drop", clear, true);
    return () => {
      document.removeEventListener("dragend", clear, true);
      document.removeEventListener("drop", clear, true);
    };
  }, [dropping]);
  const list = useRef<HTMLDivElement>(null);
  const drag = useSyncExternalStore(tabDrag.subscribe, tabDrag.strip, tabDrag.strip);
  // The slot the dragged tab holds in this row, among the row's other tabs.
  const openSlot = drag && drag.overGroupId === groupId ? drag.index : null;
  const others = drag ? tabIds.filter((id) => id !== drag.tabId) : tabIds;
  const [menu, setMenu] = useState<{ tabId: string; x: number; y: number } | null>(null);
  // Tabs that joined the row since the last render open with an animation (`TabButton`). Not
  // the row's first tabs (a restored layout, a new split), nor a tab dropped here by a drag.
  // Closed tabs stay where they were while they collapse (`leaving`), so the row closes up
  // behind them; `shown` is the row as drawn, with those tabs in it. Not a tab that went to
  // another row, which still exists.
  const [seen, setSeen] = useState(tabIds);
  const [opening, setOpening] = useState<string[]>([]);
  const [leaving, setLeaving] = useState<string[]>([]);
  const [shown, setShown] = useState(tabIds);
  if (seen.join() !== tabIds.join()) {
    setSeen(tabIds);
    const added = prefersReducedMotion()
      ? []
      : tabIds.filter((id) => !seen.includes(id) && !tabDrag.landed(id));
    if (added.length > 0) setOpening([...opening.filter((id) => tabIds.includes(id)), ...added]);
    const closed = seen.filter((id) => !tabIds.includes(id) && !host.layout.getTab(id));
    const stay = prefersReducedMotion()
      ? []
      : [...leaving.filter((id) => !tabIds.includes(id)), ...closed];
    setLeaving(stay);
    setShown(withLeaving(tabIds, shown, stay));
  }
  const onLeft = (id: string) => {
    setLeaving((ids) => ids.filter((other) => other !== id));
    setShown((ids) => ids.filter((other) => other !== id));
  };
  // As in a browser: closing tabs with the pointer keeps the others as wide as they were, so the
  // next close button slides in under the pointer and tabs can be closed one click after another.
  // They take their room again once the pointer leaves the row.
  const [frozen, setFrozen] = useState<number | null>(null);
  const [settle, setSettle] = useState<{ from: number } | null>(null);
  const freeze = () => {
    if (frozen !== null) return;
    const tab = list.current?.querySelector<HTMLElement>("[role=tab]:not([data-pinned])");
    // Committed before the close, so the closed tab collapses from the width it had.
    if (tab) flushSync(() => setFrozen(tab.getBoundingClientRect().width));
  };
  const release = () => {
    if (frozen === null) return;
    setFrozen(null);
    setSettle({ from: frozen });
  };
  // From the frozen width to the width each tab now has, measured before paint. A CSS transition
  // would run to the tabs' 190px basis, which the row caps far sooner, so it would look abrupt.
  useLayoutEffect(() => {
    const tabs = list.current?.querySelectorAll<HTMLElement>("[role=tab]:not([data-pinned])");
    if (!settle || !tabs || prefersReducedMotion()) return;
    // Every width first: an animation already started puts its tab back at the frozen width,
    // which would give the tabs after it more room.
    const widths = [...tabs].map((tab) => [tab, tab.getBoundingClientRect().width] as const);
    const animations = widths.flatMap(([tab, to]) => {
      if (Math.abs(to - settle.from) < 1) return [];
      return [tab.animate([{ width: `${settle.from}px` }, { width: `${to}px` }], TAB_SETTLE)];
    });
    return () => {
      for (const animation of animations) animation.cancel();
    };
  }, [settle]);
  // With the sidebar collapsed, the window buttons sit in this row. The row gives them the room
  // the sidebar does not cover: `--sidebar-width` is the sidebar's width as drawn, which `LydieApp`
  // writes on this row every frame it opens or closes, so the row's buttons and tabs slide with
  // its edge instead of jumping under the window buttons and back. Until it is written (a row
  // that has just become the top-left one), the width the sidebar rests at.
  const insetLeft =
    topLeft && inset.left > 0
      ? `max(0px, ${inset.left}px - var(--sidebar-width, ${sidebarOpen ? sidebarWidth : 0}px))`
      : 0;
  const pad = top ? topRowPad(inset) : 0;
  const openNewTab = () => host.dispatch({ type: "open", path: HOME_PATH, groupId, mode: "tab" });

  const onKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    const index = tabIds.indexOf(activeTabId ?? "");
    let next: number;
    if (event.key === "ArrowRight") next = Math.min(index + 1, tabIds.length - 1);
    else if (event.key === "ArrowLeft") next = Math.max(index - 1, 0);
    else if (event.key === "Home") next = 0;
    else if (event.key === "End") next = tabIds.length - 1;
    else return;
    event.preventDefault();
    const id = tabIds[next];
    if (!id) return;
    host.dispatch({ type: "activate", tabId: id });
    requestAnimationFrame(() => document.getElementById(`tab-${id}`)?.focus());
  };

  const indexAt = (event: DragEvent<HTMLElement>) => {
    const items = [...(list.current?.querySelectorAll<HTMLElement>("[role=tab]") ?? [])];
    for (let i = 0; i < items.length; i++) {
      const rect = items[i]!.getBoundingClientRect();
      if (event.clientX < rect.left + rect.width / 2) return i;
    }
    return items.length;
  };

  // Where the dragged tab sits in this row for the pointer's position: it follows the pointer
  // between the first slot and the one after the last tab, and takes the slot it is mostly over.
  // The other tabs are measured where the layout puts them (offsetLeft), not where their shift
  // draws them.
  const placeTab = (event: DragEvent<HTMLElement>, dragged: ActiveTabDrag) => {
    const el = list.current;
    if (!el) return null;
    const rect = el.getBoundingClientRect();
    const style = getComputedStyle(el);
    const px = (value: string) => Number.parseFloat(value) || 0;
    const gap = px(style.columnGap);
    const tabs = [...el.querySelectorAll<HTMLElement>("[role=tab]")].filter(
      (tab) => tab.dataset.tabId !== dragged.tabId,
    );
    const origin = rect.left + el.clientLeft - el.scrollLeft;
    const first = tabs[0];
    const last = tabs.at(-1);
    const start = first ? origin + first.offsetLeft : rect.left + px(style.paddingLeft);
    const end = last ? origin + last.offsetLeft + last.offsetWidth + gap : start;
    const left = Math.min(Math.max(event.clientX - dragged.grabX, start), end);
    const inner = el.clientHeight - px(style.paddingTop) - px(style.paddingBottom);
    return {
      index: tabs.filter((tab) => left > origin + tab.offsetLeft + (dragged.width + gap) / 2)
        .length,
      left,
      top: rect.top + el.clientTop + px(style.paddingTop) + (inner - dragged.height) / 2,
    };
  };

  const menuItems = (tabId: string): ContextMenuItem[] => {
    const pinned = host.layout.getTab(tabId)?.pinned ?? false;
    return [
      { id: "close", label: "Close" },
      { id: "closeOthers", label: "Close others" },
      { id: "pin", label: pinned ? "Unpin" : "Pin" },
      { type: "separator", id: "s1" },
      { id: "splitRight", label: "Split right" },
      { id: "splitDown", label: "Split down" },
    ];
  };

  const onMenuAction = (tabId: string, action: string) => {
    const tab = host.layout.getTab(tabId);
    if (!tab) return;
    if (action === "close") host.dispatch({ type: "close", tabId });
    else if (action === "closeOthers") host.dispatch({ type: "closeOthers", tabId });
    else if (action === "pin") host.dispatch({ type: "pin", tabId, pinned: !tab.pinned });
    else if (action === "splitRight" || action === "splitDown") {
      host.dispatch({
        type: "moveToSplit",
        tabId,
        groupId,
        side: action === "splitRight" ? "right" : "down",
      });
    }
  };

  return (
    // The tab row sits on the window background above the group's card (as in v1). Double-clicking
    // its empty part opens a new tab.
    // oxlint-disable-next-line jsx-a11y/no-static-element-interactions
    <div
      className="group/tab-row flex min-w-0 shrink-0 items-center gap-1"
      style={{
        height: TOP_ROW_HEIGHT + pad,
        paddingTop: pad,
        paddingLeft: insetLeft,
        ...(inset.custom ? dragStyle : {}),
      }}
      data-testid="tab-bar"
      data-window-inset={topLeft ? "" : undefined}
      onPointerLeave={release}
      onDoubleClick={(event) => {
        if ((event.target as HTMLElement).dataset.tabBarSpace !== undefined) openNewTab();
      }}
      // The whole row takes the drag, so a tab stays docked past the ends of the list.
      onDragOver={(event) => {
        if (!hasDragData(event)) return;
        event.preventDefault();
        const dragged = tabDrag.active();
        if (!dragged) {
          setDropIndex(indexAt(event));
          return;
        }
        event.dataTransfer.dropEffect = "move";
        const place = placeTab(event, dragged);
        if (place) tabDrag.dock(groupId, place);
      }}
      onDragLeave={(event) => {
        // By position: a dragleave between the row's own children does not always say where
        // the pointer went (relatedTarget), and undocking for one would close the tab's slot.
        const rect = event.currentTarget.getBoundingClientRect();
        const inside =
          event.clientX >= rect.left &&
          event.clientX < rect.right &&
          event.clientY >= rect.top &&
          event.clientY < rect.bottom;
        if (inside) return;
        setDropIndex(null);
        tabDrag.undock(groupId);
      }}
      onDrop={(event) => {
        if (!hasDragData(event)) return;
        event.preventDefault();
        setDropIndex(null);
        const dragged = tabDrag.active();
        const tabId = event.dataTransfer.getData(TAB_MIME);
        const docId = event.dataTransfer.getData(DOC_MIME);
        if (dragged) {
          // The slot counts the row's other tabs, as the move does.
          const index = placeTab(event, dragged)?.index;
          tabDrag.end();
          host.dispatch({ type: "move", tabId: dragged.tabId, groupId, index });
        } else if (tabId) {
          // A tab from another window. Moving right within the same group: the tab's own slot
          // disappears first.
          const index = indexAt(event);
          const from = tabIds.indexOf(tabId);
          host.dispatch({
            type: "move",
            tabId,
            groupId,
            index: from !== -1 && from < index ? index - 1 : index,
          });
        } else if (docId) {
          host.dispatch({ type: "open", path: docPath(docId), groupId, mode: "tab" });
        }
      }}
    >
      {/* The sidebar's toggle starts the row, open or collapsed (as in Dia). */}
      {topLeft && (
        <Button
          variant="ghost"
          size="icon-sm"
          aria-label={sidebarOpen ? "Collapse sidebar" : "Expand sidebar"}
          tooltipOptions={{ hotkeys: sidebarKeys }}
          // As far in from the card's edge as the first tab is from it.
          className="relative z-20 ml-1 shrink-0 text-gray-500"
          style={noDragStyle}
          onPress={() => host.app.panels.toggle("left")}
        >
          <SidebarIcon collapsed={!sidebarOpen} />
        </Button>
      )}
      {topLeft && <NavigationButtons />}
      {/* Sets the buttons off from an inactive first tab; an active one is set off by its shape.
          It takes no room (no width, its gap taken back): the line is drawn in the middle of the
          gap before the tabs, so the first tab sits as far from the buttons either way. A hovered
          first tab is set off by its pill. */}
      {topLeft && (
        <span
          aria-hidden
          className={clsx(
            "relative z-20 -ml-1 h-4 w-0 shrink-0 group-has-[[role=tab]:first-child:hover]/tab-row:invisible before:absolute before:inset-y-0 before:left-0.5 before:w-px before:bg-gray-950/7",
            tabIds[0] === activeTabId && "invisible",
          )}
        />
      )}
      {/* Roving tabindex: the selected tab is the tab stop, not the list. The padding (taken back
          by the margin) keeps the focus ring inside the scrolling list, and is as wide as a foot of
          the active tab, which the list would clip otherwise. It runs under the buttons either
          side (z-20), where a foot is all but flat, so the tabs sit close to them. The list runs
          2px into the card, above it, so the active tab covers the card's top hairline and the
          inset highlight under it (dark mode), and joins it. The gap keeps a neighbour's hover
          pill clear of the active tab's foot. */}
      {/* oxlint-disable-next-line jsx-a11y/interactive-supports-focus */}
      <div
        ref={list}
        role="tablist"
        aria-label="Open tabs"
        className={clsx(
          "relative -mr-3 -mb-[2px] flex min-w-0 items-center gap-1.5 self-stretch overflow-x-auto pr-4 pb-[2px] [scrollbar-width:none]",
          topLeft ? "-ml-4 pl-4" : "-ml-1 pl-1",
          // The dragged tab is drawn from its own row, above the other rows and the buttons.
          drag?.sourceGroupId === groupId ? "z-30" : "z-10",
        )}
        style={
          frozen === null
            ? noDragStyle
            : ({ ...noDragStyle, "--tab-frozen-width": `${frozen}px` } as CSSProperties)
        }
        onKeyDown={onKeyDown}
      >
        {shown.map((id) => {
          const dragging = drag?.tabId === id;
          const i = tabIds.indexOf(id);
          return (
            <TabButton
              key={id}
              tabId={id}
              groupId={groupId}
              active={id === activeTabId}
              groupFocused={focused}
              atEdge={i === 0 && !topLeft}
              dropBefore={i !== -1 && dropIndex === i}
              dragging={dragging}
              opening={opening.includes(id)}
              onOpened={() => setOpening((ids) => ids.filter((other) => other !== id))}
              leaving={leaving.includes(id)}
              onLeft={() => onLeft(id)}
              frozen={frozen !== null}
              onPointerClose={freeze}
              // Tabs from the dragged one's slot on stand one tab further along.
              shift={
                drag && !dragging && openSlot !== null && others.indexOf(id) >= openSlot
                  ? drag.width + TAB_GAP
                  : 0
              }
              animate={drag?.settled ?? false}
              onContextMenu={(x, y) => setMenu({ tabId: id, x, y })}
            />
          );
        })}
        {dropIndex === tabIds.length && <TabDropGap />}
        {/* The dragged tab is out of the flow: this keeps its room in the row it is docked in,
            so what follows the list stays put. */}
        {drag && (
          <span
            aria-hidden
            className={clsx(
              "shrink-0",
              drag.settled &&
                "transition-[width,margin] duration-200 ease-out motion-reduce:transition-none",
            )}
            style={openSlot !== null ? { width: drag.width } : { width: 0, marginLeft: -TAB_GAP }}
          />
        )}
      </div>
      <Button
        variant="ghost"
        size="icon-sm"
        aria-label="New tab"
        tooltipOptions={{ hotkeys: newTabKeys }}
        className="relative z-20 shrink-0 text-gray-500"
        style={noDragStyle}
        onPress={openNewTab}
      >
        <AddRegular className={clsx("size-4", tabRowIconStroke)} />
      </Button>
      <div data-tab-bar-space="" className="h-full min-w-4 grow" />
      {topRight && !sidebarOpen && <OfflineStatus />}
      {/* The right panel's toggle (`PanelToggle`) sits over the end of this row, or of the
          panel's own row while the panel is open. */}
      {topRight && !panelOpen && (
        <div className="shrink-0" style={{ width: panelToggleRoom(inset) }} />
      )}
      <ContextMenu
        label="Tab actions"
        position={menu ? { x: menu.x, y: menu.y } : null}
        items={menu ? menuItems(menu.tabId) : []}
        onAction={(action) => menu && onMenuAction(menu.tabId, action)}
        onClose={() => setMenu(null)}
      />
    </div>
  );
}

// The sidebar footer says when the window is offline; with the sidebar collapsed this says it in
// the tab row instead: the status item that shows the sync state (with its details), else the
// host's indicator. Its own component, so a status change re-renders only this.
function OfflineStatus() {
  const status = useStatus();
  const items = useContributions("statusBar").filter((item) => item.replacesSyncIndicator);
  if (status.sync !== "offline") return null;
  return (
    <div className="flex shrink-0 items-center" style={noDragStyle} data-testid="tab-bar-offline">
      {items.length > 0 ? (
        items.map((item) => (
          <ContributionBoundary
            key={`${item.pluginId}:${item.id}`}
            pluginId={item.pluginId}
            label="Status"
            compact
          >
            <item.component />
          </ContributionBoundary>
        ))
      ) : (
        <SyncIndicator
          state="offline"
          pending={status.pendingOperations + status.pendingUploads}
          className="px-2"
        />
      )}
    </div>
  );
}

function TabButton({
  tabId,
  groupId,
  active,
  groupFocused,
  atEdge,
  dropBefore,
  dragging,
  opening,
  onOpened,
  leaving,
  onLeft,
  frozen,
  onPointerClose,
  shift,
  animate,
  onContextMenu,
}: {
  tabId: string;
  groupId: string;
  active: boolean;
  groupFocused: boolean;
  // First in the row, on the card's left edge: no foot curving out to the left.
  atEdge: boolean;
  dropBefore: boolean;
  // This tab is the one being dragged: drawn where the drag has it, out of the row's flow.
  dragging: boolean;
  // Newly opened: the tab grows into the row and fades in, and what follows it slides along
  // from where it stood (the starting margin takes back the row's gap). The growth starts gently,
  // so the new tab button beside it glides over instead of jumping, and the tab fades in once it
  // has some room, so its label does not show squeezed.
  opening: boolean;
  onOpened: () => void;
  // Closed: the tab, gone from the layout, is drawn as it last was while it quickly fades and
  // collapses, so what follows it slides back; then `onLeft`.
  leaving: boolean;
  onLeft: () => void;
  // Held at the width the row's tabs had when one was closed with the pointer
  // (`--tab-frozen-width`) until the pointer leaves the row.
  frozen: boolean;
  // Called before the tab closes from its close button or a middle click.
  onPointerClose: () => void;
  // How far along the row the tab stands aside for the dragged one, and whether it glides there.
  shift: number;
  animate: boolean;
  onContextMenu: (x: number, y: number) => void;
}) {
  const host = useHostInternal();
  // The transitions' ends are the way out of opening and leaving; these are for transitions
  // that never run (a row out of view, a hidden window).
  const opened = useEffectEvent(onOpened);
  const left = useEffectEvent(onLeft);
  useEffect(() => {
    if (!opening) return;
    const timer = setTimeout(opened, TAB_TRANSITION_FALLBACK_MS);
    return () => clearTimeout(timer);
  }, [opening]);
  useEffect(() => {
    if (!leaving) return;
    const timer = setTimeout(left, TAB_TRANSITION_FALLBACK_MS);
    return () => clearTimeout(timer);
  }, [leaving]);
  const getPosition = () => (dragging ? tabDrag.position() : null);
  const position = useSyncExternalStore(tabDrag.subscribe, getPosition, getPosition);
  // Docked in a row the tab is part of the card as ever; between rows it is a card of its own.
  const floating = position !== null && !position.docked;
  const livePath = useTabPath(tabId);
  const livePinned = useTabPinned(tabId);
  const [last, setLast] = useState({ path: livePath, pinned: livePinned });
  if (livePath && (livePath !== last.path || livePinned !== last.pinned)) {
    setLast({ path: livePath, pinned: livePinned });
  }
  const path = livePath ?? (leaving ? last.path : null);
  const pinned = livePath ? livePinned : last.pinned;
  const closeKeys = useShortcut("core.closeTab");
  const views = useContributions("view");
  const tintOf = useSelector(
    host.tabTints.subscribe,
    host.tabTints.get,
    (tints) => tints.get(tabId) ?? null,
  );
  // Only the active tab is drawn as part of the card, and only that runs on into the view.
  const tint = active && !floating ? tintOf : null;
  // A fill's end coming down through the tab takes the tint's ink with it once it passes the
  // label's middle, as the page bar's does.
  const tone =
    tint?.fill && tint.fill.y + tint.fill.height < TAB_SEAM + TAB_LABEL_RISE
      ? undefined
      : tint?.tone;
  if (!path) return null;
  const view = findView(views, path);
  const Title = view?.tabTitle;
  const title = typeof view?.title === "function" ? view.title(path) : (view?.title ?? "Untitled");
  const docId = docIdOf(path);

  return (
    <>
      {dropBefore && <TabDropGap />}
      {/* A tab, or while leaving an inert picture of one: the rule cannot see a role chosen
          by a condition. */}
      {/* oxlint-disable-next-line jsx-a11y/no-static-element-interactions */}
      <div
        id={leaving ? undefined : `tab-${tabId}`}
        role={leaving ? "none" : "tab"}
        aria-selected={leaving ? undefined : active}
        aria-controls={leaving ? undefined : `tabpanel-${tabId}`}
        aria-hidden={leaving || undefined}
        inert={leaving}
        tabIndex={active ? 0 : -1}
        draggable={!leaving}
        data-testid={leaving ? undefined : "tab"}
        data-tab-id={tabId}
        data-group-id={groupId}
        data-pinned={pinned || undefined}
        onDragStart={(event) => {
          event.dataTransfer.setData(TAB_MIME, tabId);
          if (docId) event.dataTransfer.setData(DOC_MIME, docId);
          event.dataTransfer.effectAllowed = "move";
          hideDragImage(event.dataTransfer);
          const el = event.currentTarget;
          const row = [...(el.parentElement?.querySelectorAll("[role=tab]") ?? [])];
          const frame = el.closest("[data-framed]")?.getBoundingClientRect();
          tabDrag.start({
            tabId,
            groupId,
            index: Math.max(0, row.indexOf(el)),
            rect: el.getBoundingClientRect(),
            origin: { x: frame?.left ?? 0, y: frame?.top ?? 0 },
            x: event.clientX,
            y: event.clientY,
          });
        }}
        onMouseDown={(event) => {
          prepareDragImage();
          if (event.button === 1) event.preventDefault();
          // As in a browser, pressing a tab selects it, so the tab being dragged is the active
          // one. Not from its close button, which would change what closing it leaves selected.
          else if (event.button === 0 && !active && !(event.target as Element).closest("button"))
            host.dispatch({ type: "activate", tabId });
        }}
        onAuxClick={(event) => {
          if (event.button !== 1) return;
          onPointerClose();
          host.dispatch({ type: "close", tabId });
        }}
        onClick={() => host.dispatch({ type: "activate", tabId })}
        onPointerEnter={(event) => enterTab(event.currentTarget)}
        onPointerLeave={(event) => leaveTab(event.currentTarget)}
        onPointerDown={(event) => leaveTab(event.currentTarget)}
        onTransitionEnd={(event) => {
          if (event.target !== event.currentTarget) return;
          // A pinned tab has no set width: it collapses through its max-width.
          if (leaving && event.propertyName === (pinned ? "max-width" : "width")) onLeft();
          else if (opening && event.propertyName === "width") onOpened();
        }}
        onTransitionCancel={(event) => {
          if (leaving && event.target === event.currentTarget) onLeft();
        }}
        onContextMenu={(event) => {
          event.preventDefault();
          onContextMenu(event.clientX, event.clientY);
        }}
        onKeyDown={(event) => {
          if (event.key === "Enter" || event.key === " ") {
            event.preventDefault();
            host.dispatch({ type: "activate", tabId });
          } else if (event.key === "Delete" || event.key === "Backspace") {
            event.preventDefault();
            host.dispatch({ type: "close", tabId });
          } else if (event.key === "ContextMenu" || (event.shiftKey && event.key === "F10")) {
            event.preventDefault();
            const rect = event.currentTarget.getBoundingClientRect();
            onContextMenu(rect.left, rect.bottom);
          }
        }}
        // Fixed-width pills as in v1; many tabs shrink to 80px before the row scrolls.
        className={clsx(
          "group/tab relative flex h-7.5 cursor-default items-center rounded-lg text-sm font-medium select-none",
          focusRingClass,
          pinned || frozen ? "shrink-0" : "shrink",
          leaving
            ? clsx(
                "-ml-1.5 min-w-0 overflow-hidden px-0 opacity-0 transition-[width,max-width,min-width,padding,margin,opacity] duration-[200ms,200ms,200ms,200ms,200ms,120ms] ease-[ease]",
                pinned ? "max-w-0" : "w-0",
              )
            : clsx(
                "min-w-20 px-3",
                pinned ? "max-w-[190px]" : frozen ? "w-(--tab-frozen-width)" : "w-[190px]",
              ),
          active
            ? clsx("z-10", tone ? TINT_INK[tone] : groupFocused ? "text-gray-900" : "text-gray-700")
            : "text-gray-600 hover:bg-gray-950/3",
          floating && "surface-depth bg-surface opacity-90",
          opening &&
            !dragging &&
            !leaving &&
            "transition-[width,min-width,padding,margin,opacity] duration-[160ms,160ms,160ms,160ms,120ms] ease-[ease] [transition-delay:0ms,0ms,0ms,0ms,30ms] motion-reduce:transition-none starting:-ml-1.5 starting:w-0 starting:min-w-0 starting:px-0 starting:opacity-0",
          animate &&
            !dragging &&
            !opening &&
            !leaving &&
            "transition-transform duration-200 ease-out motion-reduce:transition-none",
        )}
        style={
          position
            ? {
                position: "fixed",
                left: position.left,
                top: position.top,
                width: position.width,
                zIndex: 50,
                // The rows and cards under the tab take the drag, not the tab.
                pointerEvents: "none",
              }
            : shift
              ? { transform: `translateX(${shift}px)` }
              : undefined
        }
      >
        {active && !floating && <ActiveTabShape atEdge={atEdge && !dragging} tint={tint} />}
        {/* The title runs to the tab's padding and fades out instead of an ellipsis (also a
            plugin's `tabTitle`); where the close button shows, it fades out before it, so the
            button lies over the end of the title instead of taking its room. A mask, so it
            works over any background (the card, a hover pill). */}
        <span
          data-tab-label=""
          className={clsx(
            "flex min-w-0 flex-1 items-center gap-1.5 overflow-hidden [&_*]:text-clip",
            "[mask-image:linear-gradient(to_right,black_calc(100%_-_var(--tab-fade-end,0px)_-_16px),transparent_calc(100%_-_var(--tab-fade-end,0px)))]",
            !pinned && (active ? "[--tab-fade-end:20px]" : "group-hover/tab:[--tab-fade-end:20px]"),
          )}
        >
          {Title && view ? (
            <ContributionBoundary pluginId={view.pluginId} label="Tab title" fallback="Untitled">
              <Title path={path} />
            </ContributionBoundary>
          ) : (
            <>
              {/* The view's icon, as its row in the sidebar shows it. */}
              {view?.icon && (
                <span
                  aria-hidden
                  className="inline-flex size-4 shrink-0 items-center justify-center text-gray-500 [&_svg]:size-4"
                >
                  {view.icon}
                </span>
              )}
              <span className="truncate">{title}</span>
            </>
          )}
        </span>
        {pinned ? (
          <span aria-label="Pinned" className="ml-1.5 size-1.5 shrink-0 rounded-full bg-gray-400" />
        ) : (
          <WithTooltip label="Close tab" hotkeys={active ? closeKeys : null}>
            {/* A plain button with the ghost look: react-aria's press handling cancels the
                pointer-down, which would stop a drag of the tab starting on it. `active:` stands
                in for `pressed:`, which only react-aria sets. */}
            <button
              type="button"
              tabIndex={-1}
              aria-label="Close tab"
              onClick={(event) => {
                event.stopPropagation();
                onPointerClose();
                host.dispatch({ type: "close", tabId });
              }}
              className={buttonStyles({
                variant: "ghost",
                size: "icon-2xs",
                className: clsx(
                  "absolute right-2 text-gray-500 hover:text-gray-800 active:bg-gray-950/8",
                  active ? "opacity-100" : "opacity-0 group-hover/tab:opacity-100",
                ),
              })}
            >
              {/* As in Dia: centred on the title's capitals and as tall as them. */}
              <CloseRegular className={clsx("size-4", tabRowIconStroke)} />
            </button>
          </WithTooltip>
        )}
      </div>
    </>
  );
}

// The active tab is part of its group's card, as in Dia: the card's colour and hairline run up
// around it and its feet flare out into the card's top edge. It reaches 7px below the tab, to the
// bottom of the tab list (2px into the card), and 3px above it so the label sits near its middle.
// As in Dia, its top edge catches the light (`--depth-shine`, dark mode only), fading down the sides.
// `tint`: what its view has at the top (`useSetTabTint`: a page's cover). A colour takes the
// card's place; a gradient (`fill`) is mirrored in the card's edge (`TabGradient`); anything else
// (an image), which the feet would lie over, has the tab stop at the card's edge, on its hairline,
// without feet.
function ActiveTabShape({ atEdge, tint }: { atEdge: boolean; tint: TabTint | null }) {
  const detached = tint !== null && tint.color === null && !tint.fill;
  const height = detached ? TAB_HEIGHT - TAB_INTO_CARD : TAB_HEIGHT;
  const leftFoot = !atEdge && !detached;
  const rightFoot = !detached;
  // Under a gradient the parts draw only their edges.
  const color = tint?.fill ? "transparent" : (tint?.color ?? null);
  return (
    <span
      aria-hidden
      className={clsx(
        "pointer-events-none absolute inset-x-0 -top-[3px] -z-10",
        detached ? "-bottom-[5px]" : "-bottom-[7px]",
      )}
    >
      {tint?.fill && (
        <TabGradient fill={tint.fill} leftFoot={leftFoot} rightFoot={rightFoot} height={height} />
      )}
      <TabSide foot={leftFoot} height={height} tint={color} />
      {/* bg-clip-padding: the top edge over the canvas, as the sides' (`TabSide`). */}
      <span
        className="absolute inset-y-0 border-t border-(--depth-shine) bg-surface bg-clip-padding"
        style={{
          left: TAB_CORNER,
          right: TAB_CORNER,
          ...(color ? { backgroundColor: color } : {}),
        }}
      />
      <TabSide foot={rightFoot} right height={height} tint={color} />
    </span>
  );
}

// A gradient at the view's top, painted over the whole tab, feet included: one element masked to
// the tab's shape (the sides' outlines as SVG, the middle below its 1px top edge), so the
// gradient runs on unbroken. It is the view's top mirrored in the tab's bottom edge: where the two
// meet they show the same row, also while the view scrolls, and a gradient that changes downwards
// (aurora) has no step there. As the image leaves the view's top its end comes down through the
// tab, the card's colour above it, as the page bar's surface follows a cover's edge (a fade
// stood pale over the strip still showing). Laid out against the card, which the view fills, so
// it lines up with the view's; measured again when the card resizes or the tab moves along the row.
function TabGradient({
  fill,
  leftFoot,
  rightFoot,
  height,
}: {
  fill: TabFill;
  leftFoot: boolean;
  rightFoot: boolean;
  height: number;
}) {
  const box = useRef<HTMLSpanElement>(null);
  const image = useRef<HTMLSpanElement>(null);
  const align = useEffectEvent(() => {
    const el = box.current;
    const card = el
      ?.closest("section")
      ?.querySelector<HTMLElement>('[data-testid="tab-group-card"]');
    if (!el || !card || !image.current) return;
    const own = el.getBoundingClientRect();
    const edge = card.getBoundingClientRect();
    // The image is flipped about its middle, so laid out as if it stood just under the tab.
    const x = fill.x - (own.left - edge.left - card.clientLeft);
    const y = fill.y - (own.bottom - edge.top - card.clientTop);
    image.current.style.backgroundPosition = `${x}px ${y}px`;
  });
  useLayoutEffect(() => align(), [fill]);
  useLayoutEffect(() => {
    const el = box.current;
    const card = el?.closest("section")?.querySelector('[data-testid="tab-group-card"]');
    const row = el?.closest('[role="tablist"]');
    const resize = new ResizeObserver(() => align());
    if (card) resize.observe(card);
    row?.addEventListener("transitionend", align);
    row?.addEventListener("scroll", align, { passive: true });
    return () => {
      resize.disconnect();
      row?.removeEventListener("transitionend", align);
      row?.removeEventListener("scroll", align);
    };
  }, []);
  const left = leftFoot ? TAB_FOOT_WIDTH : 0;
  const right = rightFoot ? TAB_FOOT_WIDTH : 0;
  const leftWidth = left + TAB_CORNER;
  const rightWidth = right + TAB_CORNER;
  return (
    <span
      ref={box}
      className="absolute inset-y-0 bg-surface"
      style={{
        left: -left,
        right: -right,
        maskImage: `${sideMask(leftFoot, height)}, linear-gradient(#000 0 0), ${sideMask(rightFoot, height, true)}`,
        maskPosition: `0 0, ${leftWidth}px 1px, 100% 0`,
        maskSize: `${leftWidth}px ${height}px, calc(100% - ${leftWidth + rightWidth}px) calc(100% - 1px), ${rightWidth}px ${height}px`,
        maskRepeat: "no-repeat",
      }}
    >
      <span
        ref={image}
        className="absolute inset-0 -scale-y-100 bg-no-repeat"
        style={{ backgroundImage: fill.image, backgroundSize: `${fill.width}px ${fill.height}px` }}
      />
    </span>
  );
}

function sideMask(foot: boolean, height: number, right = false): string {
  const { width, area } = tabSidePaths(foot, height);
  const flip = right ? ` transform="matrix(-1 0 0 1 ${width} 0)"` : "";
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}"><path${flip} d="${area}"/></svg>`;
  return `url("data:image/svg+xml,${encodeURIComponent(svg)}")`;
}

// The ink of a tinted tab, by how light the tint is; literal white and black, as the bar's over a
// cover. On the tab rather than on its parts, so a view's `tabTitle` follows.
const TINT_INK = {
  dark: "text-white/90 [&_*]:text-white/85! [&_button:hover]:bg-white/15! [&_button:hover]:text-white!",
  light:
    "text-black/80 [&_*]:text-black/60! [&_button:hover]:bg-black/8! [&_button:hover]:text-black/90!",
} as const;

// Measured from Dia's tabs: round top corners, and feet that are wider than tall, leaving the
// side quickly and running a long way along the card's edge.
const TAB_GAP = 6; // the tab list's gap-1.5
const TAB_SETTLE = { duration: 350, easing: "ease" }; // back from a frozen width
const TAB_TRANSITION_FALLBACK_MS = 400; // longer than opening's 160ms and leaving's 200ms
const TAB_HEIGHT = 40; // ActiveTabShape: the tab's 30px, 3 above, 7 below
const TAB_INTO_CARD = 2; // of those 7, how far into the card
const TAB_SEAM = TAB_INTO_CARD - 1; // the tab's bottom below the top of the view, inside the card's 1px border
const TAB_LABEL_RISE = 22; // the label's middle above the tab's bottom: 7, and half the tab's 30
const TAB_CORNER = 10;
const TAB_FOOT_WIDTH = 16; // also the tab list's side padding
const TAB_FOOT_HEIGHT = 14;
const CORNER_HANDLE = 0.5523; // a circle's
const FOOT_SIDE_HANDLE = 0.35;
const FOOT_BASE_HANDLE = 0.7;

// One side of the active tab: its outline as a single path, so the hairline runs unbroken from
// the card's top edge, round the foot, up the side and round the top corner, and the area inside
// it. Coordinates are hairline centres, for the left side.
function tabSidePaths(foot: boolean, h: number) {
  const f = foot ? TAB_FOOT_WIDTH : 0;
  const width = f + TAB_CORNER;
  const x = f + 0.5; // the side
  const base = h - 1.5; // the card's top hairline, with the highlight row under it
  const top = base - TAB_FOOT_HEIGHT; // where the foot leaves the side
  const r = TAB_CORNER;
  const outline = [
    foot
      ? `M0.5 ${base}C${0.5 + FOOT_BASE_HANDLE * f} ${base} ${x} ${top + FOOT_SIDE_HANDLE * TAB_FOOT_HEIGHT} ${x} ${top}`
      : `M${x} ${h}`,
    `L${x} ${r + 0.5}`,
    `C${x} ${r + 0.5 - CORNER_HANDLE * r} ${x + r - CORNER_HANDLE * r} 0.5 ${x + r} 0.5`,
    `L${width} 0.5`,
  ].join("");
  return { f, width, top, outline, area: `${outline}L${width} ${h}L0.5 ${h}Z` };
}

// The right side is the left one mirrored.
function TabSide({
  foot,
  right,
  height: h,
  tint,
}: {
  foot: boolean;
  right?: boolean;
  height: number;
  tint: string | null;
}) {
  const shine = useId();
  const { f, width, top, outline, area } = tabSidePaths(foot, h);
  return (
    <svg
      viewBox={`0 0 ${width} ${h}`}
      width={width}
      height={h}
      className={clsx("absolute top-0", right && "-scale-x-100")}
      style={right ? { right: -f } : { left: -f }}
    >
      {/* The shine fades into the card's hairline by where the foot leaves the side. */}
      <linearGradient id={shine} gradientUnits="userSpaceOnUse" x1="0" y1="0" x2="0" y2={top}>
        <stop offset="0" style={{ stopColor: "var(--depth-shine)" }} />
        <stop offset="1" style={{ stopColor: "var(--depth-border)" }} />
      </linearGradient>
      <path d={area} className="fill-surface" style={tint ? { fill: tint } : undefined} />
      {/* The card's hairline is a translucent border over the window's canvas (its background
          stops inside it), so this one is laid over the canvas too: over the tab's fill, and over
          the card's own hairline where the foot meets it, it would come out lighter and doubled,
          a visible step at the join and a dark rim round a tinted tab. */}
      <path d={outline} fill="none" className="stroke-canvas" />
      <path d={outline} fill="none" stroke={`url(#${shine})`} />
    </svg>
  );
}
