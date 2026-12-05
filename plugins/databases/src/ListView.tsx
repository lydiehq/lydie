/* oxlint-disable jsx-a11y/prefer-tag-over-role, jsx-a11y/interactive-supports-focus, jsx-a11y/no-static-element-interactions, jsx-a11y/no-noninteractive-element-interactions -- a virtualised list of positioned rows */
// The list: one line per row (title, then the visible properties), virtualised, with group headers
// when grouped. A row's title is a link to its page.
import { docPath, PageLink } from "@lydie/plugin-api";
import {
  ButtonValue,
  isEmptyValue,
  PropertyValueView,
  relatedRows,
  rowValue,
  useDatabaseView,
} from "@lydie/plugin-api/databases";
import type { ViewLayout, ViewRow } from "@lydie/plugin-api/databases";
import { AddRegular, Button, EmptyState, Skeleton } from "@lydie/plugin-api/ui";
import { memo, useLayoutEffect, useMemo, useRef, useState } from "react";

import { FRESH_ROW, useAgentRows, useFreshRow, useFreshStyle } from "./AgentRun.tsx";
import { ObjectCover } from "./Card.tsx";
import { useViewContext } from "./context.tsx";
import { ROW_OBJECT } from "./CoverObject.tsx";
import type { CoverStyle } from "./CoverObject.tsx";
import { scrollParent, shownOf } from "./flow-scroll.ts";
import { rowMenuHandlers, useRowMenu } from "./row-menu.tsx";
import { barWidth, PLACEHOLDERS } from "./skeleton.tsx";
import { groupLabel, placeholderItems, tableItems, visibleColumns } from "./view-model.ts";
import type { Column } from "./view-model.ts";
import { prefixSums, visibleColumns as visibleSpan, visibleRange, windowFor } from "./virtual.ts";

const BASE_ROW = 36;
// Rows with a book or a cassette at the start (`layout.cover` + `layout.coverStyle`).
const OBJECT_ROW = 84;

// `flow`: the element is as tall as its content and scrolls with the page around it; `top` and
// `height` are then what that page shows of it.
export function useVirtualScroll(flow = false) {
  const ref = useRef<HTMLDivElement>(null);
  const [state, setState] = useState({ top: 0, height: 600, width: 800 });
  useLayoutEffect(() => {
    const el = ref.current;
    if (!el) return;
    const outer = flow ? scrollParent(el) : null;
    const measure = () => {
      const shown = flow ? shownOf(el, outer) : { top: el.scrollTop, height: el.clientHeight };
      const width = el.clientWidth;
      setState((s) =>
        s.top === shown.top && s.height === shown.height && s.width === width
          ? s
          : { top: shown.top, height: shown.height, width },
      );
    };
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(el);
    if (!outer) return () => observer.disconnect();
    observer.observe(outer);
    // The page's scrolling: at most one update per frame.
    let pending = 0;
    const scrolled = () => {
      if (pending) return;
      pending = requestAnimationFrame(() => {
        pending = 0;
        measure();
      });
    };
    outer.addEventListener("scroll", scrolled, { passive: true });
    return () => {
      observer.disconnect();
      outer.removeEventListener("scroll", scrolled);
      cancelAnimationFrame(pending);
    };
  }, [flow]);
  const frame = useRef<number | null>(null);
  const onScroll = () => {
    if (flow || frame.current !== null) return;
    frame.current = requestAnimationFrame(() => {
      frame.current = null;
      const el = ref.current;
      if (el) setState((s) => (s.top === el.scrollTop ? s : { ...s, top: el.scrollTop }));
    });
  };
  return { ref, ...state, onScroll };
}

// `flow`: embedded in a page, as tall as its pages and scrolling with that page.
export function ListView({ flow = false }: { flow?: boolean }) {
  const ctx = useViewContext();
  const { definition, view, params } = ctx;
  const rowMenu = useRowMenu();
  // Destructured: the React Compiler takes a read from an object holding a ref for a ref read.
  const { ref: scrollRef, top: scrollTop, height, onScroll } = useVirtualScroll(flow);
  // Until the first result (`pending`) the list draws placeholder lines.
  const [shape, setShape] = useState<{
    total: number;
    groups: ReturnType<typeof useDatabaseView>["groups"];
    pending: boolean;
  }>({
    total: 0,
    groups: [],
    pending: true,
  });
  const grouped = view.config.groupBy !== null;
  const groupProperty = definition.properties.find((p) => p.id === view.config.groupBy?.propertyId);
  const items = useMemo(
    () =>
      shape.pending
        ? placeholderItems(PLACEHOLDERS)
        : tableItems(shape.total, shape.groups, grouped, view.config.groupBy?.collapsed ?? []),
    [shape, grouped, view.config.groupBy?.collapsed],
  );
  const columns = useMemo(() => visibleColumns(definition, view), [definition, view]);
  const layout = view.config.layout;
  const markers = layout.markers ?? "none";
  // A list draws its image only as an object (no flat crop in a line): a book unless a cassette.
  const object: { cover: NonNullable<ViewLayout["cover"]>; style: CoverStyle } | null = layout.cover
    ? { cover: layout.cover, style: layout.coverStyle === "cassette" ? "cassette" : "book" }
    : null;
  const rowHeight = object ? OBJECT_ROW : BASE_ROW;
  // Group headings and "New" stay a line tall; only page rows grow to hold an object.
  const tops = useMemo(
    () =>
      rowHeight === BASE_ROW
        ? null
        : prefixSums(items.map((item) => (item.kind === "row" ? rowHeight : BASE_ROW))),
    [items, rowHeight],
  );
  const range = tops
    ? visibleSpan(tops, scrollTop, height, 8)
    : visibleRange(scrollTop, height, rowHeight, items.length);
  const topOf = (i: number) => (tops ? tops[i]! : i * rowHeight);
  let first = Number.POSITIVE_INFINITY;
  let last = 0;
  for (let i = range.start; i < range.end; i++) {
    const item = items[i];
    if (item?.kind === "row") {
      first = Math.min(first, item.position);
      last = Math.max(last, item.position + 1);
    }
  }
  if (first === Number.POSITIVE_INFINITY) first = 0;
  const result = useDatabaseView({
    ...params,
    window: windowFor(first, last, shape.total || undefined),
  });
  useAgentRows(result.rows);
  useLayoutEffect(() => {
    if (result.isLoading) return;
    setShape((s) =>
      !s.pending && s.total === result.total && s.groups === result.groups
        ? s
        : { total: result.total, groups: result.groups, pending: false },
    );
  }, [result]);

  return (
    <div
      ref={scrollRef}
      onScroll={onScroll}
      role="list"
      aria-label="Pages"
      aria-busy={shape.pending}
      className={
        flow
          ? `relative ${!shape.pending && shape.total === 0 && !grouped ? "min-h-40" : ""}`
          : "relative min-h-0 grow overflow-auto"
      }
      data-testid="list-view"
      {...rowMenuHandlers(rowMenu.open)}
    >
      <div className="relative" style={{ height: tops ? tops.at(-1)! : items.length * rowHeight }}>
        {items.slice(range.start, range.end).map((item, i) => {
          const top = topOf(range.start + i);
          if (item.kind === "group") {
            return (
              <div
                key={`g:${JSON.stringify(item.group.key)}`}
                role="presentation"
                className="absolute inset-x-0 flex items-end px-3 pb-1 text-sm font-medium text-gray-800"
                style={{ top, height: BASE_ROW }}
              >
                {groupLabel(item.group.key, groupProperty)}
                <span className="ml-2 text-xs font-normal text-gray-500">{item.group.count}</span>
              </div>
            );
          }
          if (item.kind === "add") {
            return (
              <div
                key={`a:${JSON.stringify(item.group ?? "all")}`}
                className="absolute inset-x-0 flex items-center px-3"
                style={{ top, height: BASE_ROW }}
              >
                <Button
                  variant="ghost"
                  size="sm"
                  onPress={() =>
                    void ctx
                      .createRow(item.group === undefined ? {} : { group: item.group })
                      .then((id) => ctx.peekRow(id))
                  }
                  className="font-normal text-gray-500"
                >
                  <AddRegular aria-hidden data-icon="inline-start" />
                  New
                </Button>
              </div>
            );
          }
          const row = result.rows[item.position - result.offset];
          return (
            <ListRow
              key={row ? `${row.id}:${JSON.stringify(item.group)}` : `p:${item.position}`}
              row={row}
              index={item.position}
              marker={markers}
              columns={columns}
              top={top}
              height={rowHeight}
              object={object}
              menuOpen={row !== undefined && rowMenu.openId === row.id}
            />
          );
        })}
      </div>
      {!shape.pending && shape.total === 0 && !grouped && (
        <div className="pointer-events-none absolute inset-x-0 top-10">
          <EmptyState title="No pages" />
        </div>
      )}
      {rowMenu.element}
    </div>
  );
}

const ListRow = memo(function ListRow({
  row,
  index,
  marker,
  columns,
  top,
  height,
  object,
  menuOpen,
}: {
  row: ViewRow | undefined;
  index: number;
  marker: string;
  columns: readonly Column[];
  top: number;
  height: number;
  object: { cover: NonNullable<ViewLayout["cover"]>; style: CoverStyle } | null;
  menuOpen: boolean;
}) {
  const fresh = useFreshRow(row);
  const arrival = useFreshStyle(fresh);
  return (
    <div
      role="listitem"
      data-fresh={fresh || undefined}
      data-menu-row={row?.id}
      data-menu-title={row?.title}
      className={`group/object absolute inset-x-0 flex items-center gap-3 border-b border-gray-100 px-3 ${menuOpen ? "bg-gray-50" : "hover:bg-gray-50"} ${fresh ? FRESH_ROW : ""}`}
      style={{ top, height, ...arrival }}
    >
      {marker !== "none" && (
        <span className="w-6 text-right text-xs text-gray-400">
          {marker === "number" ? `${index + 1}.` : "•"}
        </span>
      )}
      {object &&
        (row ? (
          <ObjectCover row={row} cover={object.cover} style={object.style} size="row" />
        ) : (
          <div className="shrink-0" style={{ width: ROW_OBJECT.width }} />
        ))}
      {row ? (
        <>
          <PageLink
            path={docPath(row.id)}
            title={row.title}
            className="min-w-0 truncate text-sm font-medium text-gray-900 hover:underline"
          >
            {row.title || "Untitled"}
          </PageLink>
          <span className="ml-auto flex min-w-0 items-center gap-3 overflow-hidden">
            {columns.slice(1).map((c) => {
              const value = rowValue(c.property, row);
              if (c.property.type === "button") {
                return (
                  <span key={c.property.id} className="flex max-w-48 min-w-0 shrink-0">
                    <ButtonValue property={c.property} rowId={row.id} />
                  </span>
                );
              }
              if (isEmptyValue(value)) return null;
              return (
                <span
                  key={c.property.id}
                  className="flex max-w-48 min-w-0 shrink-0 text-xs text-gray-600"
                  title={c.property.name}
                >
                  <PropertyValueView
                    property={c.property}
                    value={value}
                    related={relatedRows(c.property, row)}
                  />
                </span>
              );
            })}
          </span>
        </>
      ) : (
        <>
          <Skeleton className={`h-3 ${barWidth(index)}`} />
          <Skeleton className={`ml-auto h-2.5 ${index % 2 ? "w-16" : "w-24"}`} />
        </>
      )}
    </div>
  );
});
