// The page cut into sheets for the dialog's preview, the way the print rules of stylesheet.ts
// cut it: a block moves to the next sheet whole, a heading goes with what follows it, and a
// table is cut between rows with its header on every sheet. It measures a laid-out copy, so it
// needs a browser; the PDF and the printer do their own cutting by the same rules.
export const PAPER_MM = {
  a4: { width: 210, height: 297 },
  letter: { width: 215.9, height: 279.4 },
} as const;

export const mmToPx = (mm: number) => (mm * 96) / 25.4;

type Sheet = { nodes: Node[]; used: number };

const isHeading = (el: Element) => /^H[1-6]$/.test(el.tagName);

// The rows of a block that is one table, with what repeats on every sheet.
function tableOf(el: Element): { table: HTMLTableElement; rows: HTMLTableRowElement[] } | null {
  if (!el.matches(".tableWrapper, .collection")) return null;
  const table = el.querySelector("table");
  const body = table?.tBodies[0];
  if (!table || !body || body.rows.length < 2) return null;
  return { table, rows: [...body.rows] };
}

// A copy of the table's block holding only these rows; the footer (a view's sums) on the last.
function tablePart(
  el: Element,
  rows: readonly HTMLTableRowElement[],
  first: boolean,
  last: boolean,
) {
  const copy = el.cloneNode(true) as Element;
  const body = copy.querySelector("table")!.tBodies[0]!;
  const keep = new Set(rows.map((row) => row.sectionRowIndex));
  // By their place before any is removed: removing one renumbers the rest.
  [...body.rows].forEach((row, i) => {
    if (!keep.has(i)) row.remove();
  });
  // Each part would size its columns to its own rows: they keep the whole table's.
  const widths = [...(el.querySelector("thead tr")?.children ?? [])].map(
    (cell) => cell.getBoundingClientRect().width,
  );
  [...(copy.querySelector("thead tr")?.children ?? [])].forEach((cell, i) => {
    (cell as HTMLElement).style.width = `${widths[i]}px`;
  });
  if (!last) copy.querySelector("tfoot")?.remove();
  if (!first) copy.querySelector(".collection-title")?.remove();
  return copy;
}

// `root`: the laid-out page (`.lydie-export`, as wide as a sheet's text). Returns each sheet's HTML.
export function paginate(root: HTMLElement, sheetHeight: number): string[] {
  const sheets: Sheet[] = [{ nodes: [], used: 0 }];
  const current = () => sheets.at(-1)!;
  const blocks = [...root.children] as HTMLElement[];
  const origin = root.getBoundingClientRect().top;
  // Where a block ends, measured from where the one before ended: its margins come along.
  let previousBottom = 0;
  const next = () => sheets.push({ nodes: [], used: 0 });

  for (const block of blocks) {
    const rect = block.getBoundingClientRect();
    const height = rect.bottom - origin - previousBottom;
    previousBottom = rect.bottom - origin;
    const sheet = current();
    if (sheet.used + height <= sheetHeight) {
      sheet.nodes.push(block.cloneNode(true));
      sheet.used += height;
      continue;
    }
    const table = tableOf(block);
    if (!table) {
      if (sheet.nodes.length > 0) {
        // A heading is not left alone at the foot of a sheet.
        const before = blocks[blocks.indexOf(block) - 1];
        const carried =
          before && isHeading(before) && sheet.nodes.length > 1 ? sheet.nodes.pop() : undefined;
        next();
        if (carried) {
          current().nodes.push(carried);
          current().used += before!.getBoundingClientRect().height;
        }
      }
      current().nodes.push(block.cloneNode(true));
      current().used += rect.height;
      continue;
    }
    // What sits above the rows (the view's name, the header) is on every part.
    const head = table.rows[0]!.getBoundingClientRect().top - rect.top;
    let part: HTMLTableRowElement[] = [];
    // The gap above the block, then its head.
    let used = current().used + (height - rect.height) + head;
    let first = true;
    const flush = (last: boolean) => {
      if (part.length === 0 && !last) return;
      current().nodes.push(tablePart(block, part, first, last));
      current().used = used;
      first = false;
      part = [];
    };
    for (const row of table.rows) {
      const rowHeight = row.getBoundingClientRect().height;
      if (used + rowHeight > sheetHeight && (part.length > 0 || current().nodes.length > 0)) {
        flush(false);
        next();
        used = head;
      }
      part.push(row);
      used += rowHeight;
    }
    used += rect.bottom - table.rows.at(-1)!.getBoundingClientRect().bottom;
    flush(true);
  }
  return sheets.map((sheet) => {
    const holder = document.createElement("div");
    holder.append(...sheet.nodes);
    return holder.innerHTML;
  });
}
