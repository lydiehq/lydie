// The columns of a table on the phone: the title stands still at the left, the rest scrolls under it.
import { isStoredType } from "@lydie/contract";
import type { DatabaseDefinition, DatabaseProperty, DatabaseView } from "@lydie/contract";
import { DEFAULT_WIDTH, prefixSums, visibleColumns } from "@lydie/contract/collection";

export type TableColumn = { property: DatabaseProperty; width: number };

export type TableColumns = {
  titleWidth: number;
  columns: TableColumn[];
  // offsets[i]: where column i starts, right of the title; the last one is where they end.
  offsets: number[];
};

const NARROW: Partial<Record<DatabaseProperty["type"], number>> = {
  checkbox: 88,
  number: 108,
  uniqueId: 96,
  date: 136,
  select: 136,
  status: 136,
};
const LEAST = 80;
const TITLE_LEAST = 150;
// Enough room is left beside the title to see that there is more.
const TITLE_SHARE = 0.52;
const COLUMN_SHARE = 0.7;
// Wider columns than this at large text sizes would leave one on the screen.
const MOST_SCALE = 1.5;

export function tableColumns(
  definition: DatabaseDefinition,
  view: DatabaseView,
  screen: number,
  fontScale: number,
): TableColumns {
  const scale = Math.min(Math.max(1, fontScale), MOST_SCALE);
  const [title, ...rest] = visibleColumns(definition, view);
  const most = screen * COLUMN_SHARE;
  const columns = rest.map(({ property, width }) => {
    // A width nobody set is the desktop's, which is wide for a phone.
    const wanted = width === DEFAULT_WIDTH ? (NARROW[property.type] ?? 160) : width;
    return { property, width: Math.round(Math.min(most, Math.max(LEAST, wanted) * scale)) };
  });
  return {
    titleWidth: Math.round(
      columns.length === 0
        ? screen
        : Math.max(TITLE_LEAST, Math.min(title?.width ?? 0, screen * TITLE_SHARE)),
    ),
    columns,
    offsets: prefixSums(columns.map((column) => column.width)),
  };
}

export type CellPress = "toggle" | "edit" | "run" | "open";

// What a tap on a cell does. One that cannot be edited here opens its page.
export function cellPress({ type }: DatabaseProperty, readOnly: boolean): CellPress {
  if (readOnly) return "open";
  if (type === "button") return "run";
  if (type === "checkbox") return "toggle";
  return isStoredType(type) && type !== "files" && type !== "uniqueId" ? "edit" : "open";
}
