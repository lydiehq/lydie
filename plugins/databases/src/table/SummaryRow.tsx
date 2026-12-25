// Per-column summaries in a footer that sticks to the bottom while the body is taller than the
// viewport. Values are over every page of the view, live: computed by the backend, or from every
// row for the columns it leaves out (formulas, rollups, an older backend).
import { useDatabaseView, useViewRows } from "@lydie/plugin-api/databases";
import type { ViewRow } from "@lydie/plugin-api/databases";
import { useStoreSelector } from "@lydie/plugin-api/grid";
import type { GridStore } from "@lydie/plugin-api/grid";
import { DownRegular } from "@lydie/plugin-api/ui";

import { useViewContext } from "../context.tsx";
import { MenuButtonItem, PopoverButton } from "../ui.tsx";
import { formatSummary, summariesFor, summarize, SUMMARY_LABELS } from "../view-model.ts";
import type { Column, SummaryName } from "../view-model.ts";
import { HEADER } from "./Header.tsx";
import { LEADING } from "./TableRow.tsx";

export const FOOTER = HEADER;

type Props = {
  store: GridStore;
  columns: readonly Column[];
  frozen: number;
  frozenLefts: readonly number[];
  spacerFor: (colStart: number) => number;
};

export function SummaryRow({ store, columns, frozen, frozenLefts, spacerFor }: Props) {
  const { view, updateView, params } = useViewContext();
  const colStart = useStoreSelector(store, (s) => s.viewport.colStart);
  const colEnd = useStoreSelector(store, (s) => s.viewport.colEnd);
  const summaries = view.config.summaries;
  const active = Object.keys(summaries).length > 0;
  const ungrouped = {
    ...params,
    view: {
      ...params.view,
      config: { ...params.view?.config, summaries, groupBy: null, subGroupBy: null },
    },
  };
  const computed = useDatabaseView(
    active ? { ...ungrouped, window: { offset: 0, limit: 0 }, aggregates: true } : null,
  );
  // While a changed summary loads, the result still answers the one before it.
  const answered = (id: string) =>
    computed.answers?.view?.config?.summaries?.[id] === summaries[id];
  const missing = columns.some(
    ({ property: { id } }) =>
      summaries[id] && answered(id) && computed.summaries?.[id] === undefined,
  );
  const all = useViewRows(missing ? ungrouped : null);
  // A row that moves between two windows while both re-read can show in both for a moment.
  const rows = all.isLoading ? null : uniqueRows(all.rows);
  const valueOf = (name: string, column: Column) => {
    if (!answered(column.property.id)) return "…";
    const value = computed.summaries?.[column.property.id];
    if (value !== undefined) return formatSummary(name, column.property, value);
    return rows ? summarize(name, column.property, rows) : "…";
  };

  const cell = (column: Column, col: number) => {
    const name = summaries[column.property.id];
    const sticky = col < frozen;
    return (
      <div
        key={column.property.id}
        className={`group/sum flex shrink-0 items-center justify-end border-t border-gray-100 bg-surface text-xs text-gray-500 ${sticky ? "sticky z-[31]" : ""}`}
        style={{
          width: `var(--c${col})`,
          ...(sticky ? { left: frozenLefts[col] ?? LEADING } : {}),
        }}
      >
        <PopoverButton
          label={`Summary of ${column.property.name}`}
          button={
            name ? (
              <span>
                <span className="text-gray-400">{SUMMARY_LABELS[name as SummaryName] ?? name}</span>{" "}
                <span
                  className="font-medium text-gray-700"
                  data-testid={`summary-${column.property.name}`}
                >
                  {valueOf(name, column)}
                </span>
              </span>
            ) : (
              <span className="flex items-center gap-1 opacity-0 group-hover/sum:opacity-100 pointer-coarse:opacity-100">
                Summary
                <DownRegular aria-hidden className="size-3.5" />
              </span>
            )
          }
          placement="top start"
          className="!font-normal"
        >
          {(close) => (
            <div className="flex w-48 flex-col p-1">
              <MenuButtonItem
                selected={!name}
                onPress={() => {
                  close();
                  const next = { ...summaries };
                  delete next[column.property.id];
                  updateView({ summaries: next }, { label: "Summary" });
                }}
              >
                None
              </MenuButtonItem>
              {summariesFor(column.property).map((s) => (
                <MenuButtonItem
                  key={s}
                  selected={name === s}
                  onPress={() => {
                    close();
                    updateView(
                      { summaries: { ...summaries, [column.property.id]: s } },
                      { label: "Summary" },
                    );
                  }}
                >
                  {SUMMARY_LABELS[s]}
                </MenuButtonItem>
              ))}
            </div>
          )}
        </PopoverButton>
      </div>
    );
  };
  const cells = [];
  for (let col = 0; col < frozen && col < columns.length; col++)
    cells.push(cell(columns[col]!, col));
  const spacer = spacerFor(colStart);
  for (let col = Math.max(colStart, frozen); col < colEnd; col++) {
    const column = columns[col];
    if (column) cells.push(cell(column, col));
  }
  return (
    <div
      className="sticky bottom-0 z-[30] flex bg-surface"
      style={{ height: FOOTER, width: "var(--grid-w)" }}
    >
      <div aria-hidden className="shrink-0" style={{ width: "var(--inset)" }} />
      <div
        className="sticky left-0 z-[32] shrink-0 border-t border-gray-100 bg-surface"
        style={{ width: LEADING }}
      />
      {cells.slice(0, frozen)}
      {spacer > 0 && (
        <div aria-hidden className="shrink-0 border-t border-gray-100" style={{ width: spacer }} />
      )}
      {cells.slice(frozen)}
    </div>
  );
}

function uniqueRows(rows: readonly ViewRow[]): ViewRow[] {
  const seen = new Set<string>();
  const out: ViewRow[] = [];
  for (const row of rows) {
    if (seen.has(row.id)) continue;
    seen.add(row.id);
    out.push(row);
  }
  return out;
}
