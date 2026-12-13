/* oxlint-disable jsx-a11y/no-static-element-interactions, jsx-a11y/no-noninteractive-tabindex -- the screen takes focus so `F` (add filter) works anywhere in it */
// A collection's views: tabs, toolbar, the chips of what filters the pages, and the
// active view. Used on the collection's page and inline (an embed in another page, `compact`).
// The view shown is the saved view with this device's personal changes on top (`overlay.ts`).
import {
  PAGE_WIDTH_TRANSITION,
  pageColumnClass,
  useApp,
  useTab,
  useTabState,
} from "@lydie/plugin-api";
import type {
  DatabaseDefinition,
  DatabaseView,
  DatabaseViewParams,
} from "@lydie/plugin-api/databases";
import { isSheet } from "@lydie/plugin-api/databases";
import { EmptyState, StatusBanner } from "@lydie/plugin-api/ui";
import { useEffect, useMemo, useState } from "react";
import type { ReactNode, RefObject } from "react";

import { BoardView } from "./board/BoardView.tsx";
import { CalendarView } from "./calendar/CalendarView.tsx";
import { ChartView } from "./chart/ChartView.tsx";
import { useViewContext, useViewOverlay, ViewProvider } from "./context.tsx";
import { setExportTarget } from "./export-target.ts";
import { withSearch } from "./filter-model.ts";
import { FilterUiProvider, isFilterKey, useFilterUi } from "./filter-ui.tsx";
import { FoldedTitle } from "./FoldedTitle.tsx";
import { ListView } from "./ListView.tsx";
import { overlayStorageKey, pruneOverlay } from "./overlay.ts";
import { PageScrollProvider, usePageBar } from "./page-scroll.tsx";
import { PageSheetHost } from "./PageSheet.tsx";
import { SheetTitle } from "./SheetTitle.tsx";
import { saveViewCsv } from "./table-export.ts";
import { TableView } from "./table/TableView.tsx";
import { Toolbar } from "./Toolbar.tsx";
import { titleProperty } from "./view-model.ts";
import { ViewChips } from "./ViewChips.tsx";
import { ViewTabs } from "./ViewTabs.tsx";

export function DatabaseScreen({
  definition,
  compact = false,
  initialViewName,
  stateKey,
  embedKey = null,
  fullWidth = false,
  card,
  scroller = null,
}: {
  definition: DatabaseDefinition;
  // On a collection's own page: what scrolls the page, and the views with it (page-scroll.tsx).
  // Null: the views scroll inside themselves.
  scroller?: RefObject<HTMLElement | null> | null;
  compact?: boolean;
  // Inline, a chart named by the embed shows as a dashboard card: this header, then the chart,
  // without tabs, toolbar or chips (its settings are on the collection's page).
  card?: ((view: DatabaseView) => ReactNode) | undefined;
  // The page it is on (its own, or the one it is embedded in) is full width (`full-width: true`),
  // so the views and the bar of picked pages line up with its text.
  fullWidth?: boolean;
  // Inline embeds name a view (`![[Tasks.base#Board]]`).
  initialViewName?: string | null;
  // Where the chosen view and search are kept (per tab for a page, per embed inline).
  stateKey: string;
  // Inline: which embed this is, so its personal view changes are its own.
  embedKey?: string | null;
}) {
  const app = useApp();
  const views = definition.views;
  const named = initialViewName
    ? views.find((v) => v.name.toLowerCase() === initialViewName.toLowerCase())
    : undefined;
  // A page remembers its view and search in the tab; an embed starts at its named view.
  const [tabView, setTabView] = useTabState<string | null>(`${stateKey}:view`, null);
  const [localView, setLocalView] = useState<string | null>(null);
  const chosen = compact ? localView : tabView;
  const setChosen = compact ? setLocalView : setTabView;
  const saved = views.find((v) => v.id === chosen) ?? named ?? views[0];
  const { key, overlay, view } = useViewOverlay(saved, embedKey);
  const [search, setSearch] = useState("");
  const title = titleProperty(definition);
  // A sheet's own page: one bar (its name, the views, the toolbar) and the view from edge to edge.
  const sheet = !compact && isSheet(definition.database.config);
  const params = useMemo<DatabaseViewParams>(() => {
    const base: DatabaseViewParams = { databaseId: definition.database.id, me: "local" };
    if (!view) return base;
    // The query takes the saved view by id and the personal changes (and search) over it.
    const uniqueIds = definition.properties.filter((p) => p.type === "uniqueId");
    const filter = withSearch(view.config.filter, title?.id ?? null, search, uniqueIds);
    const config: NonNullable<DatabaseViewParams["view"]>["config"] = { ...overlay };
    if (filter !== view.config.filter) config.filter = filter;
    return {
      ...base,
      viewId: view.id,
      ...(Object.keys(config).length > 0 ? { view: { config } } : {}),
    };
  }, [definition.database.id, definition.properties, view, overlay, title?.id, search]);

  // Any view as this device shows it (its personal changes, not the search).
  const exportView = (target: DatabaseView) =>
    saveViewCsv(
      app,
      definition,
      target,
      pruneOverlay(target.config, app.storage.get(overlayStorageKey(target.id, embedKey))),
    );
  const tabId = useTab()?.id ?? null;
  useEffect(() => {
    if (compact || !tabId || !saved) return;
    return setExportTarget(tabId, () => exportView(saved));
  });

  if (!saved || !view) {
    return <EmptyState title="This collection has no views" />;
  }

  return (
    <PageSheetHost {...(compact ? {} : { stateKey })}>
      <ViewProvider
        definition={definition}
        savedView={saved}
        view={view}
        overlay={overlay}
        overlayKey={key}
        params={params}
        compact={compact}
        fullWidth={fullWidth}
      >
        {card ? (
          <div
            className="flex flex-col gap-3"
            data-testid="database"
            data-database-id={definition.database.id}
          >
            {card(view)}
            <ActiveView compact />
          </div>
        ) : (
          <FilterUiProvider>
            <Screen
              compact={compact}
              sheet={sheet}
              fullWidth={fullWidth}
              scroller={compact || sheet ? null : scroller}
              search={search}
              onSearch={setSearch}
              onSelect={setChosen}
              onExport={exportView}
            >
              {app.workspace.persistent === false && !compact && (
                <div className="sticky left-0 w-[var(--page-width)]">
                  <div className={`${sheet ? SHEET_COLUMN : pageColumnClass(fullWidth)} py-2`}>
                    <StatusBanner kind="warning" variant="card">
                      This workspace lives in memory only: changes are lost when the tab closes.
                    </StatusBanner>
                  </div>
                </div>
              )}
            </Screen>
          </FilterUiProvider>
        )}
      </ViewProvider>
    </PageSheetHost>
  );
}

// Views keep a small gutter of their own left of the page's edge (0.5rem); the table's
// is wider (its selection column, 3rem), so the names in it line up with the title.
// `--page-width` is the room the page shows (the page itself is as wide as its table).
const VIEW_INSET =
  "pr-2 pl-[max(0.5rem,calc(var(--page-width,100%)*0.5-var(--page-text-width,688px)/2-0.5rem))]";
const VIEW_INSET_FULL = "pr-2 pl-18";
// The table and the board span the whole width and take this as a margin inside what
// scrolls them (they bleed left into it when scrolled sideways); the table measures the length itself.
const TABLE_INSET =
  "[--table-inset:max(0.5rem,calc(var(--page-width,100%)*0.5-var(--page-text-width,688px)/2-3rem))]";
// The page's padding less the table's leading gutter (and the board's own), so the first column
// lines up with the title.
const TABLE_INSET_FULL = "[--table-inset:calc(var(--page-pad,5rem)-3rem)]";
// In a page the table spans the editor's whole width, as on its own page: `--embed-start` is where
// the page's text starts (editor-content.css; unset where the embed has only its own column, as
// in a row of columns), and the other views start there (`data-embed-inset`).
const EMBED_TABLE_INSET = "[--table-inset:max(0px,calc(var(--embed-start,3rem)-3rem))]";
const BOARD_INSET =
  "[--view-inset:max(0.5rem,calc(var(--page-width,100%)*0.5-var(--page-text-width,688px)/2-0.5rem))]";
const BOARD_INSET_FULL = "[--view-inset:calc(var(--page-pad,5rem)-0.5rem)]";

// A sheet keeps no column: its bar and its views start at the tab's left edge.
const SHEET_COLUMN = "w-full px-3";
const SHEET_TABLE_INSET = "[--table-inset:0px]";
const SHEET_BOARD_INSET = "[--view-inset:0.25rem]";

function viewInset(type: string, fullWidth: boolean, sheet: boolean): string {
  if (sheet) {
    if (type === "table") return SHEET_TABLE_INSET;
    if (type === "board") return SHEET_BOARD_INSET;
    return "px-3";
  }
  if (type === "table") return fullWidth ? TABLE_INSET_FULL : TABLE_INSET;
  if (type === "board") return fullWidth ? BOARD_INSET_FULL : BOARD_INSET;
  return `${fullWidth ? VIEW_INSET_FULL : VIEW_INSET} ${PAGE_WIDTH_TRANSITION}`;
}

function Screen({
  compact,
  sheet,
  fullWidth,
  scroller,
  search,
  onSearch,
  onSelect,
  onExport,
  children,
}: {
  compact: boolean;
  sheet: boolean;
  fullWidth: boolean;
  scroller: RefObject<HTMLElement | null> | null;
  search: string;
  onSearch: (q: string) => void;
  onSelect: (id: string) => void;
  onExport: (view: DatabaseView) => Promise<void>;
  children: ReactNode;
}) {
  const ctx = useViewContext();
  const ui = useFilterUi();
  const { root, start, bar, pinned, toTop } = usePageBar(scroller, ctx.savedView.id);
  const page = useMemo(() => (scroller ? { scroller, bar } : null), [scroller, bar]);
  const type = ctx.view.type;
  // On its own page the bar and the chips keep to the title's column (as wide as the text, or
  // the full-width page's); the views below run on to the window's edge. Embedded, the editor
  // does the same through `data-embed-column` (editor-content.css).
  const inset = compact ? "" : sheet ? SHEET_COLUMN : pageColumnClass(fullWidth);
  const column = compact ? { "data-embed-column": "" } : {};
  return (
    <div
      ref={root}
      className={`flex flex-col outline-none ${compact ? "min-h-0" : page ? "grow [--page-width:100cqw]" : "min-h-0 grow"}`}
      data-testid="database"
      data-database-id={ctx.definition.database.id}
      tabIndex={-1}
      onKeyDown={(event) => {
        if (!isFilterKey(event)) return;
        event.preventDefault();
        ui.setMenuOpen(true);
      }}
    >
      <div ref={start} aria-hidden />
      {/* On its own page pinned while the view scrolls behind it. `contain`: the name growing into
          it lays out the bar, not the table. */}
      <div
        ref={bar}
        data-testid="views-bar"
        className={
          page
            ? "sticky top-[var(--page-bar-overlay,0px)] left-0 z-[35] w-[var(--page-width)] shrink-0 bg-surface contain-layout"
            : "contents"
        }
      >
        <div className={inset} {...column}>
          {/* The bar's line: the open view's tab is underlined on it. */}
          <div className="relative flex items-center justify-between gap-x-2 border-b border-gray-950/[0.07] pt-1">
            {sheet && (
              <div className="flex shrink-0 items-center gap-2 self-end pr-2 pb-2">
                <SheetTitle id={ctx.definition.database.id} />
                <span aria-hidden className="h-4 w-px bg-gray-950/10" />
              </div>
            )}
            {page && (
              <FoldedTitle id={ctx.definition.database.id} pinned={pinned} onPress={toTop} />
            )}
            <ViewTabs
              definition={ctx.definition}
              activeId={ctx.savedView.id}
              onSelect={onSelect}
              onExport={onExport}
            />
            <Toolbar
              search={search}
              onSearch={onSearch}
              onNew={(templateId) => {
                void ctx
                  .createRow(templateId === undefined ? {} : { templateId })
                  .then((id) => ctx.peekRow(id))
                  .catch(() => {});
              }}
            />
          </div>
        </div>
        <div className={inset} {...column}>
          <ViewChips />
        </div>
      </div>
      <div
        className={`flex flex-col ${compact ? `min-h-0 ${type === "table" ? EMBED_TABLE_INSET : ""}` : `grow ${viewInset(type, fullWidth, sheet)}`} ${
          // Only a table and a board are wider than the page.
          page
            ? `in-data-held:min-h-[calc(100cqh-var(--view-top))] ${type === "table" || type === "board" ? "" : "w-[var(--page-width)]"}`
            : "min-h-0"
        }`}
        {...(compact && type !== "table" ? { "data-embed-inset": "" } : {})}
      >
        <PageScrollProvider value={page}>
          <ActiveView compact={compact} />
        </PageScrollProvider>
      </div>
      {children}
    </div>
  );
}

function ActiveView({ compact }: { compact: boolean }) {
  const { view } = useViewContext();
  // In a page a table and a list are as tall as their pages and scroll with that page; a board's
  // columns scroll inside themselves, so it keeps a height.
  switch (view.type) {
    case "board":
      return <BoardView maxHeight={compact ? 420 : undefined} />;
    case "list":
      return <ListView flow={compact} />;
    case "calendar":
      return <CalendarView />;
    case "chart":
      return <ChartView size={compact ? "card" : "page"} />;
    default:
      return <TableView flow={compact} />;
  }
}
