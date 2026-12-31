/* oxlint-disable jsx-a11y/prefer-tag-over-role, jsx-a11y/interactive-supports-focus, jsx-a11y/no-static-element-interactions, jsx-a11y/no-noninteractive-element-interactions -- columns are labelled groups and drop targets; cards open through their buttons */
// The board: one column per group (select, status, person, relation, …), optionally sub-grouped
// (rows of columns) by a second property. Each column loads its own window and grows as it scrolls. Cards drag between
// columns (setting the grouped value) and within one (manual order); drops paint at once. Columns
// drag by their headers, which writes the view's manual group order.
import { docPath, PageLink, useApp } from "@lydie/plugin-api";
import type { OpenMode } from "@lydie/plugin-api";
import {
  activeSorts,
  canGroupBy,
  groupsSpanYears,
  moveGroup,
  OPTION_COLORS,
  optionFor,
  showGroup,
  useDatabaseView,
  useGroupLabel,
  visibleColumns,
  withOrder,
} from "@lydie/plugin-api/databases";
import type { DatabaseProperty, GroupKey, ViewRow } from "@lydie/plugin-api/databases";
import {
  AddRegular,
  BoardIllustration,
  Button,
  DotsVerticalRegular,
  EmptyState,
  Menu,
  MenuItem,
  MenuSeparator,
  MenuTrigger,
  More1Regular,
  Select,
  SelectItem,
} from "@lydie/plugin-api/ui";
import { useEffect, useRef, useState } from "react";
import type { DragEvent } from "react";

import { Card } from "../Card.tsx";
import { useViewContext } from "../context.tsx";
import { OBJECT_COVER_HEIGHT } from "../CoverObject.tsx";
import { useDragState } from "../drag-state.ts";
import { notifyError } from "../notify.ts";
import { usePageScroll } from "../page-scroll.tsx";
import { rowMenuHandlers, useRowMenu } from "../row-menu.tsx";
import {
  BOARD_CARD,
  BOARD_COLUMN,
  BOARD_COLUMN_BG,
  BOARD_FOOTER,
  BOARD_GAP,
  BOARD_HEADER,
  BOARD_LANE,
  BOARD_LIST,
  BOARD_LIST_TOP,
  BOARD_SCROLL,
  BoardSkeleton,
  CardSkeleton,
} from "../skeleton.tsx";
import { cardLayout, cardRange, firstAbove, hasLeft, spacers } from "./board-layout.ts";
import type { BoardCell } from "./board-layout.ts";

const CARD_MIME = "application/x-lydie-db-card";
const COLUMN_MIME = "application/x-lydie-db-board-column";
const COLUMN_LINE_BEFORE = "shadow-[inset_2px_0_0_var(--color-blue-500)]";
const COLUMN_LINE_AFTER = "shadow-[inset_-2px_0_0_var(--color-blue-500)]";
const HOVER_ONLY =
  "opacity-0 group-hover/column:opacity-100 focus-visible:opacity-100 aria-expanded:opacity-100 pointer-coarse:opacity-100";
const PAGE = 50;
const SETTLE_MS = 1000;
// A card's height until it has been measured (a title and a line or two), without its cover.
const CARD_ESTIMATE = 72;
// The list renders the cards within this much of its viewport, and its scroll position is kept
// in steps of this much, so scrolling within one renders nothing.
const BAND = 400;
// On a collection's own page: a column's cards are at most as tall as the room under the bar of
// views, less the column's own header, footer and padding and the board's padding; and they scroll
// once the page has scrolled its title away (`data-page-moves`, page-scroll.tsx), so the wheel
// moves one thing at a time. The gutter keeps the cards' width when a scrollbar comes (Windows).
const COLUMN_FILLS = "max-h-[max(16rem,calc(100cqh-var(--view-top)-94px))]";
const COLUMN_WAITS = "[scrollbar-gutter:stable] in-data-page-moves:overflow-y-hidden";

// Heights of the cards measured since the last time.
function measured(entries: readonly ResizeObserverEntry[]) {
  const out: [string, number][] = [];
  for (const entry of entries) {
    const el = entry.target as HTMLElement;
    const id = el.dataset.card;
    if (id) out.push([id, entry.borderBoxSize[0]?.blockSize ?? el.offsetHeight]);
  }
  return out;
}

function withHeights(
  heights: ReadonlyMap<string, number>,
  sizes: readonly [string, number][],
): ReadonlyMap<string, number> {
  let next: Map<string, number> | null = null;
  for (const [id, height] of sizes) {
    if (heights.get(id) === height) continue;
    next ??= new Map(heights);
    next.set(id, height);
  }
  return next ?? heights;
}

type Pending = { row: ViewRow; to: BoardCell; left: readonly BoardCell[]; beforeId: string | null };

// Reordering and hiding columns: they write the view's manual group order.
type ColumnArrange = {
  // The shown columns on either side (undefined at an end; null is the "no value" column).
  previous: GroupKey | undefined;
  next: GroupKey | undefined;
  only: boolean;
  move: (key: GroupKey, target: GroupKey, side: "before" | "after") => void;
  hide: (key: GroupKey) => void;
};

export function BoardView({ maxHeight }: { maxHeight?: number | undefined }) {
  const { definition, view, params, updateView } = useViewContext();
  const page = usePageScroll();
  const rowMenu = useRowMenu();
  const groupLabel = useGroupLabel();
  const groupBy = view.config.groupBy;
  const shape = useDatabaseView(groupBy ? { ...params, window: { offset: 0, limit: 0 } } : null);
  // Every column in order: hidden for being empty, one still belongs in a manual order made from
  // this one, and lanes that each hide others do not tell it.
  const hiddenEmpty = !!groupBy && !groupBy.order && !!groupBy.hideEmpty;
  const everyGroup = useDatabaseView(
    hiddenEmpty
      ? {
          ...params,
          view: {
            ...params.view,
            config: {
              ...params.view?.config,
              groupBy: { ...groupBy, hideEmpty: false },
              subGroupBy: null,
            },
          },
          window: { offset: 0, limit: 0 },
        }
      : null,
  );
  const [pending, setPending] = useState<ReadonlyMap<string, Pending>>(new Map());
  const groupProperty = definition.properties.find((p) => p.id === groupBy?.propertyId);
  const subProperty = definition.properties.find(
    (p) => p.id === view.config.subGroupBy?.propertyId,
  );
  // A card leaves out what its column and lane already say.
  const grouped = [view.config.groupBy?.propertyId, view.config.subGroupBy?.propertyId];
  const columns = visibleColumns(definition, view).filter((c) => !grouped.includes(c.property.id));

  if (!groupBy || !groupProperty) {
    const candidates = definition.properties.filter(canGroupBy);
    return (
      <EmptyState
        className="w-[var(--page-width)]"
        title="Choose how to group the board"
        illustration={<BoardIllustration />}
        description="Columns come from a select, status, person, relation or other property."
        action={
          <Select
            aria-label="Columns by"
            placeholder="Columns by…"
            className="w-48"
            onSelectionChange={(key) =>
              key !== null &&
              updateView(
                { groupBy: { propertyId: String(key), direction: "asc" } },
                { label: "Group board" },
              )
            }
          >
            {candidates.map((p) => (
              <SelectItem key={p.id} id={p.id}>
                {p.name}
              </SelectItem>
            ))}
          </Select>
        }
      />
    );
  }
  if (shape.isLoading)
    return (
      <div className="flex min-h-0 w-[var(--page-width)] grow flex-col">
        <BoardSkeleton />
      </div>
    );

  const lanes: GroupKey[] = [];
  const present: GroupKey[] = [];
  const counts = new Map<string, number>();
  const labels = new Map<GroupKey, string | undefined>();
  const laneLabels = new Map<GroupKey, string | undefined>();
  for (const g of shape.groups) {
    if (!lanes.includes(g.subKey)) lanes.push(g.subKey);
    if (!present.includes(g.key)) present.push(g.key);
    counts.set(JSON.stringify([g.subKey, g.key]), g.count);
    labels.set(g.key, g.label);
    laneLabels.set(g.subKey, g.subLabel);
  }
  const spansYears = groupsSpanYears(groupProperty, present);
  const lanesSpanYears = groupsSpanYears(subProperty, lanes);
  const laneTotal = (sub: GroupKey) =>
    shape.groups.filter((g) => g.subKey === sub).reduce((n, g) => n + g.count, 0);
  const base =
    groupBy.order ??
    (hiddenEmpty ? (everyGroup.isLoading ? null : everyGroup.groups.map((g) => g.key)) : present);
  const keys = base?.filter((key) => present.includes(key)) ?? present;
  const arrangeAt = (i: number): ColumnArrange | undefined =>
    base
      ? {
          previous: i > 0 ? keys[i - 1] : undefined,
          next: i < keys.length - 1 ? keys[i + 1] : undefined,
          only: keys.length === 1,
          move: (key, target, side) =>
            updateView(
              { groupBy: withOrder(groupBy, moveGroup(base, key, target, side)) },
              { label: "Move column" },
            ),
          hide: (key) =>
            updateView(
              { groupBy: withOrder(groupBy, showGroup(base, key, false)) },
              { label: "Hide column" },
            ),
        }
      : undefined;

  return (
    <div
      className={`grow ${page ? "" : "min-h-0 overflow-auto"} ${BOARD_SCROLL}`}
      style={maxHeight ? { maxHeight } : undefined}
      data-testid="board-view"
      {...rowMenuHandlers(rowMenu.open)}
    >
      {lanes.map((sub) => (
        <section
          key={JSON.stringify(sub)}
          aria-label={
            subProperty
              ? groupLabel(sub, subProperty, laneLabels.get(sub), lanesSpanYears)
              : "Board"
          }
          // As wide as its columns, so the scroller's right padding follows the last one.
          className="mb-6 w-max min-w-full last:mb-0"
        >
          {subProperty && (
            <h3 className="mb-1.5 flex h-7 items-center gap-2 px-2 text-sm font-medium text-gray-800">
              {groupLabel(sub, subProperty, laneLabels.get(sub), lanesSpanYears)}
              <span className="text-xs font-normal text-gray-400 tabular-nums">
                {laneTotal(sub)}
              </span>
            </h3>
          )}
          <div className={BOARD_LANE}>
            {keys.map((key, i) => {
              // Hidden in this lane for being empty: its place is kept, so the lanes line up.
              const count = counts.get(JSON.stringify([sub, key])) ?? 0;
              return (
                <BoardColumn
                  key={JSON.stringify(key)}
                  groupKey={key}
                  label={groupLabel(key, groupProperty, labels.get(key), spansYears)}
                  subKey={subProperty ? sub : undefined}
                  count={count}
                  property={groupProperty}
                  columns={columns}
                  pending={pending}
                  menuOpenId={rowMenu.openId}
                  arrange={arrangeAt(i)}
                  onMoved={(rowId, p) => setPending((m) => new Map(m).set(rowId, p))}
                  onSettled={(rowId, p) =>
                    setPending((m) => {
                      if (m.get(rowId) !== p) return m;
                      const next = new Map(m);
                      next.delete(rowId);
                      return next;
                    })
                  }
                />
              );
            })}
          </div>
        </section>
      ))}
      {rowMenu.element}
    </div>
  );
}

function BoardColumn({
  groupKey,
  label,
  subKey,
  count,
  property,
  columns,
  pending,
  menuOpenId,
  onMoved,
  onSettled,
  arrange,
}: {
  groupKey: GroupKey;
  label: string;
  subKey: GroupKey | undefined;
  count: number;
  property: DatabaseProperty;
  columns: ReturnType<typeof visibleColumns>;
  pending: ReadonlyMap<string, Pending>;
  menuOpenId: string | null;
  onMoved: (rowId: string, pending: Pending) => void;
  // The move's write is done and the views have had time to show it (a later move of the same
  // card keeps its own).
  onSettled: (rowId: string, pending: Pending) => void;
  // Absent until the board knows every group (the order a move or hide starts from).
  arrange: ColumnArrange | undefined;
}) {
  const ctx = useViewContext();
  const page = usePageScroll();
  const { view, params } = ctx;
  const app = useApp();
  const [limit, setLimit] = useState(PAGE);
  const [dropAt, setDropAt] = useDragState<number>();
  // Which side of this column a dragged column would land on.
  const [columnSide, setColumnSide] = useDragState<"before" | "after">();
  // The card being dragged from this column, faded in its place.
  const [dragging, setDragging] = useDragState<string>();
  const list = useRef<HTMLDivElement>(null);
  // Only the cards near the list's viewport are rendered (a column can hold 1,000): measured as
  // they render, so the rest are placed by their heights, or an estimate before they have been.
  const [heights, setHeights] = useState<ReadonlyMap<string, number>>(() => new Map());
  const [observer] = useState(() =>
    typeof ResizeObserver === "undefined"
      ? null
      : new ResizeObserver((entries) => {
          const sizes = measured(entries);
          if (sizes.length) setHeights((current) => withHeights(current, sizes));
        }),
  );
  useEffect(() => () => observer?.disconnect(), [observer]);
  const observe = (el: HTMLElement | null) => {
    if (!el || !observer) return;
    observer.observe(el);
    return () => observer.unobserve(el);
  };
  const [viewport, setViewport] = useState(() => ({ band: 0, height: window.innerHeight }));
  const win = useDatabaseView({
    ...params,
    window: {
      offset: 0,
      limit,
      group: groupKey,
      ...(subKey !== undefined ? { subGroup: subKey } : {}),
    },
  });
  // Moved cards paint in their new column before the write lands.
  const cell: BoardCell = { key: groupKey, sub: subKey ?? null };
  const rows = win.rows.filter((r) => {
    const p = pending.get(r.id);
    return !p || !hasLeft(cell, p.to, p.left);
  });
  for (const [id, p] of pending) {
    if (p.to.key !== cell.key || p.to.sub !== cell.sub) continue;
    if (rows.some((r) => r.id === id)) continue;
    const at = p.beforeId ? rows.findIndex((r) => r.id === p.beforeId) : -1;
    rows.splice(at === -1 ? rows.length : at, 0, p.row);
  }
  const option = groupKey !== null ? optionFor(property, groupKey) : null;
  // Darker while a card is dragged over it.
  const tint =
    view.config.layout.colorColumns && option
      ? OPTION_COLORS[option.color]
      : `${BOARD_COLUMN_BG} data-drop-target:bg-gray-950/[0.06]`;
  const viewLayout = view.config.layout;
  const coverHeight = !viewLayout.cover
    ? 0
    : viewLayout.coverStyle === "book" || viewLayout.coverStyle === "cassette"
      ? OBJECT_COVER_HEIGHT
      : 120;
  const manual = activeSorts(view.config, ctx.definition.properties).length === 0;
  const layout = cardLayout(
    rows.map((r) => r.id),
    heights,
    CARD_ESTIMATE + coverHeight,
    BOARD_GAP,
  );
  const scrolled = viewport.band * BAND;
  const { start, end } = cardRange(
    layout.tops,
    scrolled - BAND,
    scrolled + viewport.height + 2 * BAND,
  );
  const room = spacers(layout.tops, start, end, BOARD_GAP);

  // From the cards' places, not their boxes: one rect per dragover, not one per card.
  const indexAt = (event: DragEvent) => {
    const el = list.current;
    if (!el) return rows.length;
    const y = event.clientY - el.getBoundingClientRect().top + el.scrollTop - BOARD_LIST_TOP;
    return firstAbove(layout.mids, y);
  };

  const onDrop = (event: DragEvent) => {
    const raw = event.dataTransfer.getData(CARD_MIME);
    const at = dropAt ?? rows.length;
    setDropAt(null);
    if (!raw) return;
    event.preventDefault();
    const moving = JSON.parse(raw) as { row: ViewRow } & BoardCell;
    const others = rows.filter((r) => r.id !== moving.row.id);
    // `at` counts the card itself where it comes from further up in this column.
    const own = rows.findIndex((r) => r.id === moving.row.id);
    const place = own !== -1 && own < at ? at - 1 : at;
    const before = others[place] ?? null;
    const after = place > 0 ? (others[place - 1] ?? null) : null;
    const sameGroup = moving.key === groupKey && (subKey === undefined || moving.sub === subKey);
    if (sameGroup && (!manual || place === own)) return;
    const placed: Pending = {
      row: moving.row,
      to: cell,
      left: [...(pending.get(moving.row.id)?.left ?? []), { key: moving.key, sub: moving.sub }],
      beforeId: before?.id ?? null,
    };
    onMoved(moving.row.id, placed);
    // Through the view context: a personal grouping sets the value of the grouping shown.
    void ctx
      .moveRow(
        {
          row: moving.row,
          ...(manual && before
            ? { beforeId: before.id }
            : manual && after
              ? { afterId: after.id }
              : {}),
          ...(!sameGroup ? { group: groupKey, fromGroup: moving.key } : {}),
          ...(subKey !== undefined && moving.sub !== subKey
            ? { subGroup: subKey, fromSubGroup: moving.sub }
            : {}),
        },
        { label: "Move card" },
      )
      // Each column's query runs again after the write lands, in no set order: until both the
      // column it left and the one it joined have, the card stays painted where it was dropped.
      .then(
        () => setTimeout(() => onSettled(moving.row.id, placed), SETTLE_MS),
        (error: unknown) => {
          onSettled(moving.row.id, placed);
          notifyError(app, "Could not move the card")(error);
        },
      );
  };

  // A card is a link to its page: a plain click opens it to the side, a modified one as any link.
  const openCard = (row: ViewRow, mode: OpenMode) =>
    mode === "replace" ? ctx.peekRow(row.id) : app.openDoc(row.id, { mode });
  const create = () =>
    void ctx
      .createRow({ group: groupKey, ...(subKey !== undefined ? { subGroup: subKey } : {}) })
      .then((id) => ctx.peekRow(id));
  // The drop line sits in the gap above (or, at the end, below) a card, drawn over it so the
  // cards do not move while dragging. Each card's wrapper has 4px of room around the card.
  // Sorted, the sort decides the place: the column says by its colour that it takes the card.
  const lineAt = manual ? dropAt : null;
  const line = "pointer-events-none absolute inset-x-2 h-0.5 rounded-full bg-blue-500";

  return (
    <div
      role="group"
      aria-label={`${label} column`}
      data-group={JSON.stringify(groupKey)}
      data-drop-target={dropAt !== null || undefined}
      className={`group/column ${BOARD_COLUMN} ${tint} transition-[background-color] duration-150 ${columnSide === "before" ? COLUMN_LINE_BEFORE : columnSide === "after" ? COLUMN_LINE_AFTER : ""}`}
      onDragOver={(event) => {
        if (arrange && event.dataTransfer.types.includes(COLUMN_MIME)) {
          event.preventDefault();
          event.dataTransfer.dropEffect = "move";
          const box = event.currentTarget.getBoundingClientRect();
          const side = event.clientX < box.left + box.width / 2 ? "before" : "after";
          setColumnSide((s) => (s === side ? s : side));
          return;
        }
        if (!event.dataTransfer.types.includes(CARD_MIME)) return;
        event.preventDefault();
        event.dataTransfer.dropEffect = "move";
        const i = indexAt(event);
        setDropAt((d) => (d === i ? d : i));
      }}
      onDragLeave={(event) => {
        // By position: leaving one card for the next also fires here, and `relatedTarget` (where
        // the pointer went) is null in Safari, which would clear the line between cards.
        const box = event.currentTarget.getBoundingClientRect();
        const { clientX: x, clientY: y } = event;
        if (x <= box.left || x >= box.right || y <= box.top || y >= box.bottom) {
          setDropAt(null);
          setColumnSide(null);
        }
      }}
      onDrop={(event) => {
        const side = columnSide;
        setColumnSide(null);
        const raw = event.dataTransfer.getData(COLUMN_MIME);
        if (!raw) return onDrop(event);
        event.preventDefault();
        if (arrange && side) arrange.move(JSON.parse(raw) as GroupKey, groupKey, side);
      }}
    >
      <div
        className={`${BOARD_HEADER} ${arrange ? "cursor-grab active:cursor-grabbing" : ""}`}
        draggable={!!arrange}
        onDragStart={(event) => {
          event.dataTransfer.setData(COLUMN_MIME, JSON.stringify(groupKey));
          event.dataTransfer.effectAllowed = "move";
        }}
      >
        {option ? (
          <span
            className={`min-w-0 truncate rounded px-1.5 text-xs leading-5 font-medium ${OPTION_COLORS[option.color]}`}
          >
            {groupKey}
          </span>
        ) : (
          <span className="min-w-0 truncate text-sm font-medium text-gray-700">{label}</span>
        )}
        <span className="text-xs text-gray-400 tabular-nums" data-testid="column-count">
          {count}
        </span>
        <span className="ml-auto flex items-center">
          {arrange && (
            <MenuTrigger>
              <Button
                variant="ghost"
                size="icon-xs"
                aria-label={`Options for ${label}`}
                className={`text-gray-500 ${HOVER_ONLY}`}
              >
                <More1Regular aria-hidden />
              </Button>
              <Menu placement="bottom end" popoverClassName="min-w-44">
                <MenuItem
                  isDisabled={arrange.previous === undefined}
                  onAction={() =>
                    arrange.previous !== undefined &&
                    arrange.move(groupKey, arrange.previous, "before")
                  }
                >
                  Move left
                </MenuItem>
                <MenuItem
                  isDisabled={arrange.next === undefined}
                  onAction={() =>
                    arrange.next !== undefined && arrange.move(groupKey, arrange.next, "after")
                  }
                >
                  Move right
                </MenuItem>
                <MenuSeparator />
                <MenuItem isDisabled={arrange.only} onAction={() => arrange.hide(groupKey)}>
                  Hide column
                </MenuItem>
              </Menu>
            </MenuTrigger>
          )}
          <Button
            variant="ghost"
            size="icon-xs"
            aria-label={`New in ${label}`}
            onPress={create}
            className={`text-gray-500 ${HOVER_ONLY}`}
          >
            <AddRegular aria-hidden />
          </Button>
        </span>
      </div>
      <div
        ref={list}
        data-testid="column-cards"
        className={`${BOARD_LIST} relative overflow-y-auto ${page && subKey === undefined ? COLUMN_FILLS : "max-h-[70vh]"} ${page ? COLUMN_WAITS : ""}`}
        onScroll={(event) => {
          const el = event.currentTarget;
          const band = Math.floor(el.scrollTop / BAND);
          const height = el.clientHeight;
          setViewport((v) => (v.band === band && v.height === height ? v : { band, height }));
          if (el.scrollTop + el.clientHeight > el.scrollHeight - 200 && limit < count)
            setLimit((l) => Math.min(1000, l + PAGE));
        }}
      >
        {/* Spacers keep their height: the list is a flex column with a max height, where an
            empty item would shrink to take up the overflow and the scroll position would jump. */}
        {room.before > 0 && (
          <div aria-hidden className="shrink-0" style={{ height: room.before }} />
        )}
        {rows.slice(start, end).map((row, j) => (
          // Reaches 4px past the card, for the drop line.
          <div key={row.id} className="relative -m-1 p-1">
            {lineAt === start + j && <div data-drop-line className={`${line} top-0`} />}
            <div
              ref={observe}
              data-card={row.id}
              data-menu-row={row.id}
              data-menu-title={row.title}
              data-menu-open={menuOpenId === row.id || undefined}
              data-dragging={dragging === row.id || undefined}
              draggable
              onDragStart={(event) => {
                // The drag starts on the card's link; the card is what the pointer holds.
                const box = event.currentTarget.getBoundingClientRect();
                event.dataTransfer.setDragImage(
                  event.currentTarget,
                  event.clientX - box.left,
                  event.clientY - box.top,
                );
                event.dataTransfer.setData(CARD_MIME, JSON.stringify({ row, ...cell }));
                event.dataTransfer.effectAllowed = "move";
                setDragging(row.id);
              }}
              onDragEnd={() => setDragging(null)}
              className={`group/card relative cursor-pointer ${BOARD_CARD} outline-solid outline-0 outline-offset-2 outline-blue-600 transition-[box-shadow,opacity] duration-150 hover:shadow-sm hover:ring-gray-950/[0.12] has-[:focus-visible]:outline-2 data-menu-open:shadow-sm data-menu-open:ring-gray-950/[0.12] data-dragging:opacity-40`}
            >
              {/* Covers the card under its relation chips and grip, which are positioned and
                  later, so they stay above it. */}
              <PageLink
                path={docPath(row.id)}
                title={row.title}
                onOpen={(mode) => openCard(row, mode)}
                className="absolute inset-0 rounded-[inherit] outline-none"
              >
                <span className="sr-only">Open {row.title || "Untitled"}</span>
              </PageLink>
              <Card row={row} columns={columns} coverHeight={coverHeight} />
              {/* The grip shows that the card can be dragged (the whole card drags); it covers the
                  title's end on hover, like the table rows' grip. */}
              <span
                aria-hidden
                title="Drag to move"
                className="absolute top-1.5 right-1.5 flex size-5 cursor-grab items-center justify-center rounded bg-elevated text-gray-400 opacity-0 shadow-xs ring-1 ring-gray-950/[0.07] transition-opacity group-hover/card:opacity-100 hover:text-gray-700 active:cursor-grabbing pointer-coarse:hidden"
                onClick={(event) => event.stopPropagation()}
              >
                <DotsVerticalRegular aria-hidden className="size-3 rotate-90" />
              </span>
            </div>
            {lineAt === rows.length && start + j === rows.length - 1 && (
              <div data-drop-line className={`${line} bottom-0`} />
            )}
          </div>
        ))}
        {room.after > 0 && <div aria-hidden className="shrink-0" style={{ height: room.after }} />}
        {lineAt !== null && rows.length === 0 && <div data-drop-line className={`${line} top-0`} />}
        {win.isLoading &&
          rows.length === 0 &&
          Array.from({ length: Math.min(count, 3) }, (_, i) => (
            <div key={i} className={BOARD_CARD}>
              <CardSkeleton index={i} coverHeight={coverHeight} />
            </div>
          ))}
        {limit < count && (
          <Button
            variant="ghost"
            size="sm"
            onPress={() => setLimit((l) => Math.min(1000, l + PAGE))}
            className="font-normal text-gray-600"
          >
            Load more ({count - Math.min(limit, count)})
          </Button>
        )}
      </div>
      <Button
        variant="ghost"
        size="sm"
        onPress={create}
        className={`${BOARD_FOOTER} justify-start gap-1.5 px-2.5 font-normal text-gray-500`}
      >
        <AddRegular aria-hidden data-icon="inline-start" />
        New page
      </Button>
    </div>
  );
}
