// A table's column widths, which GFM cannot say: the table is wrapped in a container directive,
// `:::table{widths="160 auto 240"}`, as a column layout is in `::::columns`, so the table inside
// stays one any Markdown reader shows. Widths are CSS pixels; `auto` is a column without one.
// A table without widths is written bare, as before.

type CellLike = { attrs: Record<string, unknown> };
type RowLike = { childCount: number; child(index: number): CellLike };
type TableLike = { childCount: number; child(index: number): RowLike };

export const MAX_TABLE_COLUMN_WIDTH = 9999;

const WIDTH = /^(?:[1-9]\d{0,3}|auto)$/;

// A cell's `colwidth` (prosemirror-tables' `[px]` per spanned column) as one whole width.
export function cellWidth(colwidth: unknown): number | null {
  const value = Array.isArray(colwidth) ? (colwidth[0] as unknown) : null;
  if (typeof value !== "number" || !Number.isFinite(value)) return null;
  const px = Math.round(value);
  return px >= 1 ? Math.min(px, MAX_TABLE_COLUMN_WIDTH) : null;
}

// Each column's width: the first cell in it that has one.
export function tableColumnWidths(table: TableLike): (number | null)[] {
  const widths: (number | null)[] = [];
  for (let r = 0; r < table.childCount; r++) {
    const row = table.child(r);
    for (let c = 0; c < row.childCount; c++) {
      widths[c] ??= cellWidth(row.child(c).attrs.colwidth);
    }
  }
  return Array.from(widths, (w) => w ?? null);
}

// The `widths` attribute for these widths, or null when no column has one (no directive).
export function formatTableWidths(widths: readonly (number | null)[]): string | null {
  if (!widths.some((w) => w !== null)) return null;
  return widths.map((w) => (w === null ? "auto" : String(w))).join(" ");
}

// Reads a `widths` attribute for a table of `columns` columns. Null for anything that would not be
// written back the same (a count that does not match, no width at all, other spacing): such a
// directive stays a plain directive, so nothing the file says is lost.
export function parseTableWidths(value: string, columns: number): (number | null)[] | null {
  const parts = value.split(" ");
  if (parts.length !== columns || !parts.every((p) => WIDTH.test(p))) return null;
  const widths = parts.map((p) => (p === "auto" ? null : Number(p)));
  return widths.some((w) => w !== null) ? widths : null;
}
