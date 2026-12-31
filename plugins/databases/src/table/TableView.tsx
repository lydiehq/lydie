/* oxlint-disable jsx-a11y/prefer-tag-over-role, jsx-a11y/interactive-supports-focus, jsx-a11y/no-static-element-interactions, jsx-a11y/no-noninteractive-element-interactions -- virtualised ARIA grid: rows and cells are positioned divs, focus stays on the grid (aria-activedescendant) */
// The table, on the grid engine (`@lydie/plugin-api/grid`). Interaction state (active cell, range,
// editing, picked rows, drags, resizes) lives in an external store that components read through
// selectors, so an arrow key re-renders the two cells it moves between and the overlay; scrolling
// re-renders rows only when the rendered window must move. Geometry comes from the model; the
// selection, fill handle and drop lines are one overlay; one editor floats over the active cell.
// Data comes in windows of the view (`useDatabaseView`, which paints edits optimistically), kept
// apart from the interaction store. Every multi-cell gesture (paste, fill, clear, bulk edit) is
// one operation or one transaction: one undo step.
import { Portal, useApp, useBackend, useOps, useTab } from "@lydie/plugin-api";
import {
  activeSorts,
  allColumns,
  allPagesView,
  dataWindow,
  EditorPopover,
  FIRST_WINDOW,
  groupsSpanYears,
  isEditableType,
  isEmptyValue,
  movedColumns,
  PENDING_SHAPE,
  placeholderItems,
  PropertyEditor,
  relatedRows,
  rowValue,
  shapeOf,
  tableItems,
  useDatabaseView,
  useMembers,
  visibleColumns,
  withColumn,
} from "@lydie/plugin-api/databases";
import type {
  Column,
  DatabaseProperty,
  EditorCloseReason,
  GroupKey,
  PropertyValue,
  TableItem,
  ViewRow,
  ViewShape,
} from "@lydie/plugin-api/databases";
import {
  clipboardMatrix,
  columnsSelection,
  createGeometry,
  createGridStore,
  hitTest,
  isEditing,
  isRange,
  keyCommand,
  nearestRow,
  pasteTargets,
  rectOf,
  rowsSelection,
  sameSelection,
  single,
  spacerBefore,
  tabSelection,
  toggledRows,
  toHtmlTable,
  toTsv,
  useStoreSelector,
} from "@lydie/plugin-api/grid";
import type {
  Cell,
  Edge,
  Geometry,
  GridMode,
  GridSelection,
  GridState,
  GridStore,
  Matrix,
  Rect,
  RowOrder,
  Scroll,
} from "@lydie/plugin-api/grid";
import { DotsVerticalRegular, ErrorState } from "@lydie/plugin-api/ui";
import { useEffect, useId, useLayoutEffect, useRef, useState } from "react";
import type {
  ClipboardEvent,
  CSSProperties,
  KeyboardEvent,
  MouseEvent,
  PointerEvent as ReactPointerEvent,
  RefObject,
} from "react";

import { useViewContext } from "../context.tsx";
import type { CreateRowOp } from "../context.tsx";
import { FILTER_MENU, useFilterUi } from "../filter-ui.tsx";
import { pinHeader, scrollParent, shownOf } from "../flow-scroll.ts";
import { useNextWindow } from "../next-window.ts";
import { notifyError } from "../notify.ts";
import { scrolledBehind, scrollerOf, usePageScroll } from "../page-scroll.tsx";
import { usePeek } from "../peek.ts";
import { inTextField, isMenuKey, pointBelow, useRowMenu } from "../row-menu.tsx";
import type { MenuRow } from "../row-menu.tsx";
import { PLACEHOLDERS } from "../skeleton.tsx";
import { tableFromRows } from "../table-import.ts";
import { writeTable } from "../table-write.ts";
import { BulkBar } from "./BulkBar.tsx";
import { cellText, fillLine, needsRelationLookup, parseCell } from "./cell-values.ts";
import type { Resolvers } from "./cell-values.ts";
import { ExtraItem } from "./GroupRows.tsx";
import { HEADER, HeaderRow, TRAILING } from "./Header.tsx";
import { Overlay } from "./Overlay.tsx";
import { FOOTER, SummaryRow } from "./SummaryRow.tsx";
import { cellId, LEADING, TableRow } from "./TableRow.tsx";

const HEIGHTS = { short: 34, medium: 56, tall: 88, extra: 120 } as const;
// The lines of text a row of each height holds. Rows do not grow with their text, so wrapped
// text is cut after these (one line: not wrapped at all).
const LINES = { short: 1, medium: 2, tall: 4, extra: 5 } as const;
// The title column stays in place while scrolling sideways. The view config has no setting for
// more frozen columns; the engine takes any number.
const FROZEN = 1;
// In a page, a drag this close to the page's top or bottom edge scrolls it.
const EDGE = 24;
const MIN_WIDTH = 60;
const MAX_WIDTH = 1200;

type RowItem = { itemIndex: number; position: number; group: GroupKey };
type Write = {
  renames: { id: string; title: string }[];
  updates: Map<string, { rowId: string; set: Record<string, PropertyValue> }>;
  // New pages (a paste longer than the pages below it).
  creates?: CreateRowOp[];
};

// The whole page shows the grabbing hand during a row drag. Returns what puts the cursor back.
function grabCursor(): () => void {
  const cursor = document.body.style.cursor;
  document.body.style.cursor = "grabbing";
  return () => {
    document.body.style.cursor = cursor;
  };
}

type DragEnd = {
  drop: (drag: Extract<GridMode, { kind: "rowDragging" }>, dragged: ViewRow) => void;
  fill: (source: Rect, target: Rect) => void;
};

type PendingEdit = { id: string; active: string | null; until: number };

// The active cell by its page, so it is the same one after the rows reorder.
const activeCell = ({ selection, ends }: GridState): string | null =>
  selection && JSON.stringify([ends.focus?.id, ends.focus?.group, selection.focus.col]);

const NEW_ROW_WAIT_MS = 3000;

// By content: over IPC an unchanged property arrives as a new object.
function sameColumns(a: readonly Column[], b: readonly Column[]) {
  return (
    a.length === b.length &&
    a.every((c, i) => {
      const before = b[i]!;
      return (
        c.width === before.width &&
        (c.property === before.property ||
          (c.property.id === before.property.id &&
            c.property.updatedAt === before.property.updatedAt))
      );
    })
  );
}

// `flow`: embedded in a page. The table is as tall as its pages and scrolls up and down with
// that page (only sideways inside itself); what it renders follows what the page shows of it.
export function TableView({ flow = false }: { flow?: boolean }) {
  const ctx = useViewContext();
  const { definition, view, params, databaseId } = ctx;
  const app = useApp();
  const ops = useOps();
  const backend = useBackend();
  const tab = useTab();
  const filterUi = useFilterUi();
  const peekedId = usePeek()?.docId ?? null;
  const members = useMembers();
  const [store] = useState(createGridStore);
  const gridId = `g${useId().replace(/[^a-zA-Z0-9]/g, "")}`;
  // The grid: what takes focus, and what scrolls where the table scrolls inside itself.
  const grid = useRef<HTMLDivElement>(null);
  // On a collection's own page the table scrolls with the page instead.
  const page = usePageScroll();
  // In a page (`flow`): what scrolls the table up and down.
  const outer = useRef<HTMLElement | null>(null);
  const pinned = useRef<ReturnType<typeof pinHeader> | null>(null);
  // A row drag's ghost and the pointer it follows.
  const ghost = useRef<HTMLDivElement>(null);
  const ghostAt = useRef({ x: 0, y: 0 });
  const content = useRef<HTMLDivElement>(null);
  const editorAnchor = useRef<HTMLDivElement>(null);
  // How a drag ends, over the rows shown then rather than those of the render it started in.
  const atDragEnd = useRef<DragEnd | null>(null);
  const viewportSize = useRef({ width: 1000, height: 600 });
  // Until when keys that reach the page body are the grid's (see `rescueKey`).
  const rescueUntil = useRef(0);
  const [pendingEdit, setPendingEdit] = useState<PendingEdit | null>(null);
  const editFrame = useRef(0);
  // The page margin the table starts at and bleeds into when scrolled sideways: a CSS length
  // (`--table-inset`, a function of the width) on the page, measured here in px.
  const insetProbe = useRef<HTMLDivElement>(null);
  const [inset, setInset] = useState(0);

  const rowHeight = HEIGHTS[view.config.layout.rowHeight ?? "short"];
  const lines = view.config.layout.wrapCells ? LINES[view.config.layout.rowHeight ?? "short"] : 1;
  // The same array while the columns are the same (a filter change emits a new definition and
  // view): rows memoised on it then skip re-rendering until their data changes.
  const shown = visibleColumns(definition, view);
  const [columns, setColumns] = useState(shown);
  if (shown !== columns && !sameColumns(shown, columns)) setColumns(shown);

  const columnIds = columns.map((c) => c.property.id);

  const grouped = view.config.groupBy !== null;
  const groupProperty = definition.properties.find((p) => p.id === view.config.groupBy?.propertyId);
  const manual = activeSorts(view.config, definition.properties).length === 0;

  // The shape (total and groups) drives the items; it changes only when they do.
  // Until the first result (`pending`) the table draws placeholder rows.
  const [shape, setShape] = useState<ViewShape>(PENDING_SHAPE);
  const items = shape.pending
    ? placeholderItems(PLACEHOLDERS)
    : tableItems(shape.total, shape.groups, grouped, view.config.groupBy?.collapsed ?? []);
  const spansYears = groupsSpanYears(
    groupProperty,
    shape.groups.map((g) => g.key),
  );
  const rowItems: RowItem[] = [];
  items.forEach((item, itemIndex) => {
    if (item.kind === "row")
      rowItems.push({ itemIndex, position: item.position, group: item.group });
  });
  // ARIA row index per item (the header is 1; "add" items are not rows).
  const ariaIndex = new Int32Array(items.length);
  let ariaCount = 1;
  for (let i = 0; i < items.length; i++) {
    if (items[i]!.kind !== "add") ariaIndex[i] = ++ariaCount;
  }

  const frozenLefts: number[] = [];
  for (let col = 0, x = LEADING; col < FROZEN && col < columns.length; col++) {
    frozenLefts.push(x);
    x += columns[col]!.width;
  }
  const geometry = createGeometry({
    columnWidths: columns.map((c) => c.width),
    frozen: FROZEN,
    rowHeight,
    header: HEADER,
    footer: FOOTER,
    inset,
    leading: LEADING,
    trailing: TRAILING,
    items: items.length,
    rowToItem: rowItems.map((r) => r.itemIndex),
  });

  // The data window follows the rendered rows (page-aligned, so it changes rarely).
  const [asked, setAsked] = useState(FIRST_WINDOW);
  const wanted = useStoreSelector(
    store,
    (s) => dataWindow(asked, items, s.viewport.rowStart, s.viewport.rowEnd),
    (a, b) => a.offset === b.offset && a.limit === b.limit,
  );
  useNextWindow(asked, wanted, setAsked);
  const result = useDatabaseView({ ...params, window: asked });
  const nextShape = shapeOf(shape, result);
  if (nextShape !== shape) setShape(nextShape);

  const rowAtPosition = (position: number): ViewRow | undefined =>
    result.rows[position - result.offset];
  const rowAt = (row: number): ViewRow | undefined => rowAtPosition(rowItems[row]?.position ?? -1);
  const rowById = (id: string): ViewRow | undefined => result.rows.find((row) => row.id === id);
  const order: RowOrder = rowItems.map(({ position, group }) => {
    const row = rowAtPosition(position);
    return row && { id: row.id, group };
  });
  // The rows of the page open in the panel (more than one when it shows in several groups).
  const peekedRows: number[] = [];
  if (peekedId !== null) {
    rowItems.forEach((r, row) => {
      if (result.rows[r.position - result.offset]?.id === peekedId) peekedRows.push(row);
    });
  }

  // ---- Viewport and geometry

  const scrollEl = (): HTMLElement | null => (page ? scrollerOf(page) : grid.current);

  // On the page, the table's viewport is what there is of it under the bar of views.
  const readScroll = (): Scroll => {
    const el = scrollEl();
    const { width, height } = viewportSize.current;
    const left = el?.scrollLeft ?? 0;
    if (page) return { ...scrolledBehind(page, content.current), left, width };
    if (flow && el) return { ...shownOf(el, outer.current), left, width };
    return { top: el?.scrollTop ?? 0, left, width, height };
  };

  // Where that viewport is in the window.
  const viewportBox = (): DOMRect => {
    const el = scrollEl()!;
    const box = el.getBoundingClientRect();
    if (!page || !content.current || !page.bar.current) return box;
    const top = Math.max(
      content.current.getBoundingClientRect().top,
      page.bar.current.getBoundingClientRect().bottom,
    );
    return new DOMRect(box.left, top, el.clientWidth, box.top + el.clientHeight - top);
  };

  function refocusGrid() {
    rescueUntil.current = performance.now() + 250;
    // Back to the grid, also after the popover's own focus restore (it has no focusable trigger).
    const refocus = () => grid.current?.focus({ preventScroll: true });
    refocus();
    const check = () => {
      const active = document.activeElement;
      if (!active || active === document.body) refocus();
    };
    requestAnimationFrame(() => requestAnimationFrame(check));
    setTimeout(check, 60);
  }

  useLayoutEffect(() => {
    const wasEditing = isEditing(store.getState());
    store.setLayout(geometry, order, columnIds, readScroll());
    if (wasEditing && !isEditing(store.getState())) refocusGrid();
    // oxlint-disable-next-line react-hooks/exhaustive-deps -- these read refs only
  }, [store, geometry, order, columnIds]);

  // At most one window update per frame, in the frame's animation callbacks (rendering inside
  // every scroll event measured slower: p95 frame 21 ms against 17 ms).
  const scrollFrame = useRef(0);
  const onScroll = () => {
    if (scrollFrame.current) return;
    scrollFrame.current = requestAnimationFrame(() => {
      scrollFrame.current = 0;
      pinned.current?.update();
      store.scrolled(readScroll());
    });
  };

  useLayoutEffect(() => {
    const el = scrollEl();
    if (!el) return;
    const measure = () => {
      viewportSize.current = { width: el.clientWidth, height: el.clientHeight };
      pinned.current?.update();
      store.scrolled(readScroll());
    };
    outer.current = flow ? scrollParent(el) : null;
    const table = content.current;
    const header = table?.querySelector<HTMLElement>("[aria-rowindex='1']");
    pinned.current =
      outer.current && table && header ? pinHeader(header, table, outer.current) : null;
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(el);
    if (outer.current) observer.observe(outer.current);
    // In a page the grid scrolls only sideways, the page around it up and down.
    const scrolling = outer.current ? [el, outer.current] : [el];
    for (const target of scrolling) target.addEventListener("scroll", onScroll, { passive: true });
    return () => {
      observer.disconnect();
      for (const target of scrolling) target.removeEventListener("scroll", onScroll);
      pinned.current?.stop();
      cancelAnimationFrame(scrollFrame.current);
      scrollFrame.current = 0;
    };
    // oxlint-disable-next-line react-hooks/exhaustive-deps -- these read refs only
  }, [store, page, flow]);

  useLayoutEffect(() => {
    const el = insetProbe.current;
    if (!el) return;
    const measure = () => setInset(Math.max(0, Math.round(el.getBoundingClientRect().width)));
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(el);
    return () => observer.disconnect();
  }, []);

  // The grid keeps focus; assistive technology follows the active cell.
  useEffect(() => {
    const update = () => {
      const el = grid.current;
      const s = store.getState();
      if (!el) return;
      if (s.selection)
        el.setAttribute(
          "aria-activedescendant",
          cellId(gridId, s.selection.focus.row, s.selection.focus.col),
        );
      else el.removeAttribute("aria-activedescendant");
    };
    update();
    return store.subscribe(update);
  }, [store, gridId]);

  function reveal(cell: Cell) {
    const el = scrollEl();
    const scroll = readScroll();
    // What the page's title leaves of the viewport.
    if (page) scroll.height = viewportBox().height;
    const target = store.revealTarget(cell, scroll);
    if (!el || !target) return;
    if (flow) outer.current?.scrollBy({ top: target.top - scroll.top });
    else el.scrollTop += target.top - scroll.top;
    el.scrollLeft = target.left;
    // Render the new window now, not at the next scroll event.
    store.scrolled(readScroll());
  }

  function select(selection: GridSelection) {
    store.dispatch({ type: "select", selection });
    reveal(selection.focus);
  }

  // ---- Writes

  const failed = notifyError(app, "Could not save");
  const scope = () => tab?.id ?? app.historyScope();

  // One cell; with several pages picked and this one among them, every picked page.
  const writeValue = (row: ViewRow, property: DatabaseProperty, value: PropertyValue) => {
    if (property.type === "title") {
      const title = typeof value === "string" ? value.trim() : "";
      if (title && title !== row.title)
        void ops.doc.rename({ id: row.id, title }, { label: "Rename page" }).catch(failed);
      return;
    }
    const picked = store.getState().rows.ids;
    const many = picked.size > 1 && picked.has(row.id);
    void ops.database
      .setValues(
        { databaseId, rowIds: many ? [...picked] : [row.id], set: { [property.id]: value } },
        many ? { label: "Edit pages" } : undefined,
      )
      .catch(failed);
  };

  const write = (label: string, { renames, updates, creates = [] }: Write) => {
    if (renames.length === 0 && updates.size === 0 && creates.length === 0)
      return Promise.resolve();
    if (updates.size + creates.length > 10_000) {
      app.notify({
        title: "Too many pages at once",
        description: "Change at most 10,000 pages in one step.",
      });
      return Promise.resolve();
    }
    if (renames.length === 0 && creates.length === 0)
      return ops.database
        .setValues({ databaseId, updates: [...updates.values()] }, { label })
        .then(() => {});
    return backend
      .transaction(
        label,
        async (tx) => {
          for (const r of renames) await tx.doc.rename(r);
          if (updates.size)
            await tx.database.setValues({ databaseId, updates: [...updates.values()] });
          for (const input of creates) await tx.database.createRow(input);
        },
        { scope: scope() },
      )
      .then(() => {});
  };

  const setIn = (w: Write, row: ViewRow, property: DatabaseProperty, value: PropertyValue) => {
    const update = w.updates.get(row.id) ?? { rowId: row.id, set: {} };
    update.set[property.id] = value;
    w.updates.set(row.id, update);
  };

  // Rows [top, bottom] (navigable indexes): from the loaded window, else read in pages. Refuses when
  // the view changed since the window was loaded: other pages would stand where these are shown.
  async function rowsBetween(top: number, bottom: number): Promise<(ViewRow | undefined)[]> {
    const out: (ViewRow | undefined)[] = [];
    const missing: number[] = [];
    for (let r = top; r <= bottom; r++) {
      const position = rowItems[r]?.position;
      const row = position === undefined ? undefined : rowAtPosition(position);
      out.push(row);
      if (!row && position !== undefined) missing.push(position);
    }
    if (missing.length === 0) return out;
    const fetched = new Map<number, ViewRow>();
    // With the loaded rows next to them, to see that nothing moved.
    const from = Math.max(0, Math.min(...missing) - 1);
    const to = Math.max(...missing) + 2;
    for (let offset = from; offset < to; offset += 1000) {
      const page = await backend.query("database.view", {
        ...params,
        window: { offset, limit: Math.min(1000, to - offset) },
      });
      let i = 0;
      for (const item of page) if (item.kind === "row") fetched.set(offset + i++, item.row);
    }
    const moved = [...fetched].some(([position, row]) => {
      const known = rowAtPosition(position);
      return known !== undefined && known.id !== row.id;
    });
    // A page read twice moved between two reads; in groups it can be in the view more than once.
    const twice =
      !grouped && new Set([...fetched.values()].map((row) => row.id)).size < fetched.size;
    if (moved || twice) throw new Error("The pages moved meanwhile. Nothing was changed.");
    return out.map((row, i) => row ?? fetched.get(rowItems[top + i]?.position ?? -1));
  }

  // Titles in relation targets and people by name, for pasted and filled text.
  async function resolversFor(properties: readonly DatabaseProperty[]): Promise<Resolvers> {
    const titles = new Map<string, Map<string, string>>();
    for (const property of properties) {
      const target = property.config.relation?.databaseId;
      if (!target || titles.has(target)) continue;
      const byTitle = new Map<string, string>();
      for (let offset = 0; offset < 20_000; offset += 1000) {
        const page = await backend.query("database.view", {
          databaseId: target,
          view: allPagesView(),
          window: { offset, limit: 1000 },
        });
        const rows = page.filter((i) => i.kind === "row");
        for (const item of rows)
          if (item.kind === "row")
            byTitle.set((item.row.title || "Untitled").toLowerCase(), item.row.id);
        if (rows.length < 1000) break;
      }
      titles.set(target, byTitle);
    }
    const people = new Map<string, string>();
    for (const member of members.values()) {
      people.set(member.userId.toLowerCase(), member.userId);
      if (member.userName) people.set(member.userName.toLowerCase(), member.userId);
      if (member.userEmail) people.set(member.userEmail.toLowerCase(), member.userId);
    }
    return {
      relation: (property, title) =>
        titles.get(property.config.relation?.databaseId ?? "")?.get(title.trim().toLowerCase()) ??
        null,
      person: (text) => people.get(text.trim().toLowerCase()) ?? null,
    };
  }

  function toggleCheckbox(cell: Cell) {
    const column = columns[cell.col];
    const row = rowAt(cell.row);
    if (!column || !row || column.property.type !== "checkbox") return;
    writeValue(row, column.property, rowValue(column.property, row) !== true);
  }

  // Space/Enter on a range: its checkbox cells all checked, or all unchecked when they already
  // are (as in Sheets and Airtable). One undo step.
  async function toggleRange(selection: GridSelection) {
    if (!isRange(selection)) {
      toggleCheckbox(selection.focus);
      return;
    }
    const rect = rectOf(selection);
    const properties = columns
      .slice(rect.left, rect.right + 1)
      .map((c) => c.property)
      .filter((p) => p.type === "checkbox");
    const rows = (await rowsBetween(rect.top, rect.bottom)).filter((r) => r !== undefined);
    const value = rows.some((row) => properties.some((p) => rowValue(p, row) !== true));
    const w: Write = { renames: [], updates: new Map() };
    for (const row of rows) for (const p of properties) setIn(w, row, p, value);
    await write(value ? "Check" : "Uncheck", w);
  }

  function startEdit(cell: Cell, initialText?: string) {
    const column = columns[cell.col];
    if (!column || !rowAt(cell.row)) return;
    if (column.property.type === "checkbox") {
      toggleCheckbox(cell);
      return;
    }
    store.dispatch({
      type: "startEdit",
      cell,
      ...(initialText !== undefined ? { initialText } : {}),
    });
  }

  // A new row from "+ New": edit its title once it shows, unless the person has moved on (another
  // cell selected) or it has not shown in time (hidden by the search or a filter).
  useEffect(() => {
    if (!pendingEdit) return;
    const moved = activeCell(store.getState()) !== pendingEdit.active;
    if (moved || performance.now() > pendingEdit.until) {
      setPendingEdit(null);
      return;
    }
    const index = rowItems.findIndex((r) => rowAtPosition(r.position)?.id === pendingEdit.id);
    if (index === -1) return;
    setPendingEdit(null);
    const cell = { row: index, col: 0 };
    select(single(cell));
    cancelAnimationFrame(editFrame.current);
    editFrame.current = requestAnimationFrame(() => {
      if (sameSelection(store.getState().selection, single(cell))) startEdit(cell);
    });
    // oxlint-disable-next-line react-hooks/exhaustive-deps -- runs when the new row may have arrived
  }, [pendingEdit, rowItems, result]);
  useEffect(() => () => cancelAnimationFrame(editFrame.current), []);

  // Delete/Backspace: the range's editable cells (or the active column of every picked page).
  // `read`: the range's rows, when a cut has them: read again, other pages could stand there.
  async function clearRange(selection: GridSelection, read?: readonly (ViewRow | undefined)[]) {
    const rect = rectOf(selection);
    const unset = columns
      .slice(rect.left, rect.right + 1)
      .map((c) => c.property)
      .filter((p) => p.type !== "title" && isEditableType(p.type))
      .map((p) => p.id);
    if (unset.length === 0) return;
    const picked = store.getState().rows.ids;
    const active = rowAt(selection.focus.row);
    if (!isRange(selection) && active && picked.size > 1 && picked.has(active.id)) {
      await ops.database.setValues(
        { databaseId, rowIds: [...picked], unset },
        { label: "Clear cells" },
      );
      return;
    }
    const rows = read ?? (await rowsBetween(rect.top, rect.bottom));
    const updates = rows.flatMap((row) => (row ? [{ rowId: row.id, unset }] : []));
    if (updates.length)
      await ops.database.setValues({ databaseId, updates }, { label: "Clear cells" });
  }

  const matrixOf = (rect: Rect, rows: readonly (ViewRow | undefined)[]): string[][] =>
    rows.map((row) =>
      columns.slice(rect.left, rect.right + 1).map((c) => (row ? cellText(c.property, row) : "")),
    );

  async function paste(selection: GridSelection, matrix: Matrix) {
    if (await buildFromPaste(matrix)) return;
    const size = store.getState().size;
    const targets = pasteTargets(selection, matrix, size);
    // Lines past the last page become new pages, as a spreadsheet grows. Not in a grouped view,
    // where it is not clear which group they would join.
    const rect = rectOf(selection);
    const extra = grouped ? [] : matrix.slice(Math.max(0, size.rows - rect.top));
    if (targets.length === 0 && extra.length === 0) return;
    const pasted = targets.map((t) => ({ col: t.col, text: t.text }));
    for (const line of extra) line.forEach((text, c) => pasted.push({ col: rect.left + c, text }));
    const lookups = [
      ...new Set(
        pasted.flatMap((t) => {
          const p = columns[t.col]?.property;
          return p && needsRelationLookup(p, t.text) ? [p] : [];
        }),
      ),
    ];
    const top = targets[0]?.row ?? 0;
    // Together: the pages to write to are those shown now, not after the lookups.
    const [rows, resolvers] = await Promise.all([
      targets.length > 0 ? rowsBetween(top, targets.at(-1)!.row) : [],
      resolversFor(lookups),
    ]);
    const w: Write = { renames: [], updates: new Map(), creates: [] };
    if (targets.length > 0) {
      for (const target of targets) {
        const row = rows[target.row - top];
        const property = columns[target.col]?.property;
        if (!row || !property) continue;
        if (property.type === "title") {
          const title = target.text.replace(/\s+/g, " ").trim();
          if (title && title !== row.title) w.renames.push({ id: row.id, title });
          continue;
        }
        const parsed = parseCell(property, target.text, resolvers);
        if (parsed) setIn(w, row, property, parsed.value);
      }
    }
    for (const line of extra) {
      let title: string | undefined;
      const values: Record<string, PropertyValue> = {};
      line.forEach((text, c) => {
        const property = columns[rect.left + c]?.property;
        if (!property) return;
        if (property.type === "title") {
          title = text.replace(/\s+/g, " ").trim() || undefined;
          return;
        }
        const parsed = parseCell(property, text, resolvers);
        if (parsed && parsed.value !== null) values[property.id] = parsed.value;
      });
      if (title === undefined && Object.keys(values).length === 0) continue;
      w.creates!.push(ctx.rowInput({ ...(title ? { title } : {}), values }));
    }
    await write("Paste", w);
  }

  // A table pasted into a collection with no pages and no properties but its title builds it:
  // the first line names the properties (typed from their values), the rest are pages.
  async function buildFromPaste(matrix: Matrix): Promise<boolean> {
    if (matrix.length < 2 || Math.max(...matrix.map((r) => r.length)) < 2) return false;
    if (definition.properties.some((p) => p.type !== "title")) return false;
    const any = await backend.query("database.view", {
      databaseId,
      view: allPagesView(),
      window: { offset: 0, limit: 1 },
    });
    if (any.some((item) => item.kind === "row")) return false;
    const table = tableFromRows(matrix);
    await backend.transaction("Paste table", (tx) => writeTable(tx, definition, table), {
      scope: scope(),
    });
    return true;
  }

  async function fill(source: Rect, target: Rect, label = "Fill") {
    const vertical = target.left === source.left && target.right === source.right;
    const backward = vertical ? target.bottom < source.top : target.right < source.left;
    const top = Math.min(source.top, target.top);
    const rows = await rowsBetween(top, Math.max(source.bottom, target.bottom));
    const rowOf = (r: number) => rows[r - top];
    const order = (from: number, to: number) => {
      const out: number[] = [];
      for (let i = from; i <= to; i++) out.push(i);
      return backward ? out.reverse() : out;
    };
    // Down a column the values are copied; only text filled across into a relation is looked up.
    const resolvers = await resolversFor(
      vertical
        ? []
        : columns
            .slice(target.left, target.right + 1)
            .map((c) => c.property)
            .filter((p) => p.type === "relation"),
    );
    const w: Write = { renames: [], updates: new Map() };
    const apply = (
      row: ViewRow | undefined,
      property: DatabaseProperty,
      result: ReturnType<typeof fillLine>[number],
    ) => {
      if (!row) return;
      if (result.kind === "title" && result.title !== row.title)
        w.renames.push({ id: row.id, title: result.title });
      if (result.kind === "value") setIn(w, row, property, result.value);
    };
    if (vertical) {
      for (let col = source.left; col <= source.right; col++) {
        const property = columns[col]?.property;
        if (!property) continue;
        const cells = order(source.top, source.bottom).map((r) => rowOf(r));
        if (cells.some((row) => !row)) continue;
        const sourceCells = (backward ? cells.reverse() : cells).map((row) => ({
          property,
          row: row!,
        }));
        const targetRows = order(target.top, target.bottom);
        fillLine(
          sourceCells,
          targetRows.map(() => property),
          backward,
          resolvers,
        ).forEach((result, i) => apply(rowOf(targetRows[i]!), property, result));
      }
    } else {
      for (let r = source.top; r <= source.bottom; r++) {
        const row = rowOf(r);
        if (!row) continue;
        const sourceCells = [];
        for (let col = source.left; col <= source.right; col++)
          sourceCells.push({ property: columns[col]!.property, row });
        const targetCols = order(target.left, target.right);
        fillLine(
          sourceCells,
          targetCols.map((c) => columns[c]!.property),
          backward,
          resolvers,
        ).forEach((result, i) => apply(row, columns[targetCols[i]!]!.property, result));
      }
    }
    await write(label, w);
  }

  async function allRowIds(): Promise<string[]> {
    const ids = new Set<string>();
    for (let offset = 0; offset < Math.max(shape.total, 1); offset += 1000) {
      const page = await backend.query("database.view", {
        ...params,
        window: { offset, limit: 1000 },
      });
      for (const item of page) if (item.kind === "row") ids.add(item.row.id);
    }
    return [...ids];
  }

  async function pickRows(row: number, extend: boolean) {
    const anchor = store.getState().rows.anchor?.row ?? null;
    let ids: string[];
    if (extend && anchor !== null) {
      const rows = await rowsBetween(Math.min(anchor, row), Math.max(anchor, row));
      ids = rows.flatMap((r) => (r ? [r.id] : []));
    } else {
      const r = rowAt(row);
      ids = r ? [r.id] : [];
    }
    if (ids.length === 0) return;
    store.dispatch({
      type: "setRows",
      ids: toggledRows(store.getState().rows.ids, ids, extend),
      // Extending keeps the anchor, wherever it is by now.
      ...(extend && anchor !== null ? {} : { anchor: row }),
    });
  }

  const pickAll = async (all: boolean) =>
    store.dispatch({ type: "setRows", ids: new Set(all ? await allRowIds() : []), anchor: null });

  // ---- Row menu

  const rowMenu = useRowMenu({
    onDone: () => store.dispatch({ type: "setRows", ids: new Set(), anchor: null }),
  });

  // A picked row's menu is about every picked row; any other row's about that row alone, so the
  // picks go.
  const menuRows = (index: number): MenuRow[] => {
    const row = rowAt(index);
    if (!row) return [];
    const picked = store.getState().rows.ids;
    if (picked.has(row.id) && picked.size > 1)
      return [...picked].map((id) => ({ id, title: id === row.id ? row.title : "" }));
    if (picked.size > 0 && !picked.has(row.id))
      store.dispatch({ type: "setRows", ids: new Set(), anchor: null });
    return [{ id: row.id, title: row.title }];
  };

  const onContextMenu = (event: MouseEvent<HTMLDivElement>) => {
    const el = event.target as HTMLElement;
    if (inTextField(el) || el.closest("[role=columnheader]")) return;
    const rowEl = el.closest<HTMLElement>("[data-r]");
    if (!rowEl) return;
    const index = Number(rowEl.dataset.r);
    const rows = menuRows(index);
    if (rows.length === 0) return;
    event.preventDefault();
    const cell = el.closest<HTMLElement>("[data-cell]");
    if (rows.length === 1 && store.getState().mode.kind !== "editing")
      select(single({ row: index, col: cell ? Number(cell.dataset.c) : 0 }));
    rowMenu.open(rows, { x: event.clientX, y: event.clientY });
  };

  // ---- Editor

  const closeEditor = (reason: EditorCloseReason) => {
    const mode = store.getState().mode;
    store.dispatch({ type: "endEdit" });
    refocusGrid();
    if (mode.kind === "editing" && (reason === "tab" || reason === "shiftTab"))
      select(tabSelection(single(mode.cell), store.getState().size, reason === "shiftTab"));
  };

  // ---- Keyboard

  // `rescued`: a key that reached the page body in the frame after an editor closed (LYD-257).
  const onKeyDown = (
    event: KeyboardEvent<HTMLDivElement> | globalThis.KeyboardEvent,
    rescued = false,
  ) => {
    const state = store.getState();
    if (state.mode.kind === "editing" || (!rescued && event.target !== grid.current)) return;
    if (isMenuKey(event)) {
      const focus = state.selection?.focus;
      const rows = focus ? menuRows(focus.row) : [];
      if (!focus || rows.length === 0) return;
      event.preventDefault();
      const cell = document.getElementById(cellId(gridId, focus.row, focus.col));
      rowMenu.open(rows, pointBelow(cell ?? grid.current!));
      return;
    }
    const command = keyCommand(event, state, {
      page: Math.max(1, Math.floor((readScroll().height - HEADER - FOOTER) / rowHeight) - 1),
      editable: (col) => {
        const type = columns[col]?.property.type;
        return type !== undefined && isEditableType(type);
      },
      checkbox: (col) => columns[col]?.property.type === "checkbox",
      isBlank: (cell) => {
        const row = rowAt(cell.row);
        const column = columns[cell.col];
        return row && column ? isEmptyValue(rowValue(column.property, row)) : undefined;
      },
    });
    if (!command) return;
    event.preventDefault();
    const focus = state.selection?.focus;
    const activeRow = focus ? rowAt(focus.row) : undefined;
    switch (command.type) {
      case "select":
        select(command.selection);
        break;
      case "edit":
        if (focus) startEdit(focus, command.initialText);
        break;
      case "toggle":
        if (state.selection) void toggleRange(state.selection).catch(failed);
        break;
      case "open":
        if (activeRow) ctx.openRow(activeRow.id, event);
        break;
      case "peek":
        if (activeRow) ctx.peekRow(activeRow.id);
        break;
      case "clear":
        if (state.selection) void clearRange(state.selection).catch(failed);
        break;
      case "toggleRow":
        if (focus) void pickRows(focus.row, command.extend);
        break;
      case "selectAllRows":
        void pickAll(true);
        break;
      case "escape":
        // The open page is the topmost thing to dismiss; the selection unwinds after it.
        if (peekedId) ctx.closePeek();
        else store.dispatch({ type: "escape" });
        break;
      case "filter":
        filterUi.show(FILTER_MENU);
        break;
      case "fill": {
        const down = command.target.left === command.source.left;
        void fill(command.source, command.target, down ? "Fill down" : "Fill right").catch(failed);
        break;
      }
      case "ignore":
        break;
    }
  };

  // Keys typed right after an editor closes can arrive before focus is back on the grid (the
  // popover restores focus a frame later, to the body): handle them as the grid's.
  const rescueKey = useRef(onKeyDown);
  useLayoutEffect(() => {
    rescueKey.current = onKeyDown;
  });
  useEffect(() => {
    const listener = (event: globalThis.KeyboardEvent) => {
      if (performance.now() > rescueUntil.current || event.defaultPrevented) return;
      const active = document.activeElement;
      if (active && active !== document.body) return;
      grid.current?.focus({ preventScroll: true });
      rescueKey.current(event, true);
    };
    document.addEventListener("keydown", listener, true);
    return () => document.removeEventListener("keydown", listener, true);
  }, []);

  // ---- Clipboard (TSV and an HTML table; rows outside the loaded window are read first)

  const onCopy = (event: ClipboardEvent<HTMLDivElement>, cut = false) => {
    const state = store.getState();
    if (state.mode.kind === "editing" || !state.selection || event.target !== grid.current) return;
    event.preventDefault();
    const selection = state.selection;
    const rect = rectOf(selection);
    const loaded: (ViewRow | undefined)[] = [];
    for (let r = rect.top; r <= rect.bottom; r++) loaded.push(rowAt(r));
    const clear = (rows: readonly (ViewRow | undefined)[]) =>
      cut ? clearRange(selection, rows) : undefined;
    if (loaded.every(Boolean)) {
      const matrix = matrixOf(rect, loaded);
      event.clipboardData.setData("text/plain", toTsv(matrix));
      event.clipboardData.setData("text/html", toHtmlTable(matrix));
      void clear(loaded)?.catch(failed);
    } else {
      void rowsBetween(rect.top, rect.bottom)
        .then(async (rows) => {
          const matrix = matrixOf(rect, rows);
          await navigator.clipboard.write([
            new ClipboardItem({
              "text/plain": new Blob([toTsv(matrix)], { type: "text/plain" }),
              "text/html": new Blob([toHtmlTable(matrix)], { type: "text/html" }),
            }),
          ]);
          // Not before: the browser can refuse the clipboard, and the cells would be nowhere.
          return clear(rows);
        })
        .catch(failed);
    }
  };

  const onPaste = (event: ClipboardEvent<HTMLDivElement>) => {
    const state = store.getState();
    // A view without pages has no cell to select: a paste there starts at its first cell.
    const selection =
      state.selection ?? (!shape.pending && shape.total === 0 ? single({ row: 0, col: 0 }) : null);
    if (state.mode.kind === "editing" || !selection || event.target !== grid.current) return;
    event.preventDefault();
    const matrix = clipboardMatrix({
      html: event.clipboardData.getData("text/html"),
      text: event.clipboardData.getData("text/plain"),
    });
    void paste(selection, matrix).catch(failed);
  };

  // ---- Pointer gestures (positions from the geometry, not from the cells)

  // Embedded in a page (`flow`) the grid's box is the whole table and moves with the page: read
  // where it is now. Its header is at the top of what shows (`pinHeader`), as in a scrolled table.
  const hitAt = (clientX: number, clientY: number, box: DOMRect) => {
    // The store's: a drag's handlers are from the render it started in.
    const shown = store.getState().geometry ?? geometry;
    if (!flow) return hitTest(shown, clientX - box.left, clientY - box.top, readScroll());
    const at = grid.current?.getBoundingClientRect() ?? box;
    const scroll = readScroll();
    return hitTest(shown, clientX - at.left, clientY - at.top - scroll.top, scroll);
  };

  // Window listeners for one drag; scrolls when the pointer leaves the body.
  function track(
    onMove: (event: PointerEvent, box: DOMRect) => void,
    onUp: (event: PointerEvent) => void,
  ) {
    const el = scrollEl();
    if (!el) return;
    const move = (event: PointerEvent) => {
      // Read each time: the page may scroll its title away under the drag.
      const box = viewportBox();
      if (flow) {
        const around = outer.current;
        const edge = around?.getBoundingClientRect();
        if (around && edge && event.clientY < edge.top + EDGE) around.scrollTop -= rowHeight;
        else if (around && edge && event.clientY > edge.bottom - EDGE)
          around.scrollTop += rowHeight;
      } else if (event.clientY < box.top + HEADER)
        el.scrollTop -= Math.min(rowHeight, readScroll().top);
      else if (event.clientY > box.bottom - FOOTER) el.scrollTop += rowHeight;
      onMove(event, box);
    };
    const up = (event: PointerEvent) => {
      window.removeEventListener("pointermove", move);
      window.removeEventListener("pointerup", up);
      window.removeEventListener("pointercancel", up);
      onUp(event);
    };
    window.addEventListener("pointermove", move);
    window.addEventListener("pointerup", up);
    window.addEventListener("pointercancel", up);
  }

  const cellUnder = (event: PointerEvent, box: DOMRect): Cell | null => {
    const hit = hitAt(event.clientX, event.clientY, box);
    const size = store.getState().size;
    if (size.rows === 0) return null;
    const row =
      hit.row >= 0
        ? hit.row
        : hit.item === -2
          ? size.rows - 1
          : hit.item === -1
            ? 0
            : nearestRow(store.getState().geometry ?? geometry, hit.item);
    const col = hit.col === -1 ? 0 : hit.col === -2 ? size.cols - 1 : hit.col;
    return { row, col };
  };

  const onPointerDown = (event: ReactPointerEvent<HTMLDivElement>) => {
    if (event.button !== 0) return;
    const el = event.target as HTMLElement;
    if (el.closest("[role=columnheader], [data-fill-handle], [data-resize-handle]")) return;
    const box = viewportBox();
    const hit = hitAt(event.clientX, event.clientY, box);
    if (el.closest("[data-drag-handle]") && hit.row >= 0) {
      event.preventDefault();
      ghostAt.current = { x: event.clientX, y: event.clientY };
      startRowDrag(hit.row);
      return;
    }
    if (el.closest("[data-row-select]") && hit.row >= 0) {
      event.preventDefault();
      void pickRows(hit.row, event.shiftKey);
      return;
    }
    if (el.closest("a,button,input") || hit.row < 0) return;
    event.preventDefault();
    grid.current?.focus({ preventScroll: true });
    const state = store.getState();
    if (hit.col === -1) {
      // The gutter: whole rows.
      const anchor = event.shiftKey && state.selection ? state.selection.anchor.row : hit.row;
      store.dispatch({
        type: "select",
        selection: rowsSelection(anchor, hit.row, state.size),
      });
      return;
    }
    if (hit.col < 0) return;
    store.dispatch({
      type: "pointerDown",
      cell: { row: hit.row, col: hit.col },
      shift: event.shiftKey,
    });
    track(
      (move, b) => {
        const cell = cellUnder(move, b);
        if (cell) store.dispatch({ type: "pointerOver", cell });
      },
      () => store.dispatch({ type: "pointerUp" }),
    );
  };

  function startRowDrag(row: number) {
    const dragged = rowAt(row);
    if (!dragged) return;
    store.dispatch({ type: "startRowDrag", row });
    if (store.getState().mode.kind !== "rowDragging") return;
    const restoreCursor = grabCursor();
    track(
      (move, box) => {
        ghostAt.current = { x: move.clientX, y: move.clientY };
        // Moved here, not through React: the ghost follows every pointer event.
        if (ghost.current) ghost.current.style.transform = ghostTransform(ghostAt.current);
        const hit = hitAt(move.clientX, move.clientY, box);
        if (hit.item >= 0) store.dispatch({ type: "rowDragOver", item: hit.item, edge: hit.edge });
      },
      () => {
        restoreCursor();
        const mode = store.getState().mode;
        store.dispatch({ type: "endDrag" });
        if (mode.kind === "rowDragging") atDragEnd.current?.drop(mode, dragged);
      },
    );
  }

  async function dropRow(
    row: ViewRow,
    fromGroup: GroupKey,
    { item, edge }: { item: number; edge: Edge },
  ) {
    const over = items[item];
    if (!over) return;
    let input: Parameters<typeof ctx.moveRow>[0];
    if (over.kind === "row") {
      const overRow = rowAtPosition(over.position);
      if (!overRow || overRow.id === row.id) return;
      const changesGroup = grouped && over.group !== fromGroup;
      if (!manual && !changesGroup) {
        app.notify({
          title: "Sorted views keep their order",
          description: "Remove the sorts to reorder by hand.",
        });
        return;
      }
      input = {
        row,
        ...(manual ? (edge === "before" ? { beforeId: overRow.id } : { afterId: overRow.id }) : {}),
        ...(changesGroup ? { group: over.group, fromGroup } : {}),
      };
    } else {
      const group = over.kind === "group" ? over.group.key : over.group;
      if (!grouped || group === undefined || group === fromGroup) return;
      input = { row, group, fromGroup };
    }
    await ctx.moveRow(input, { label: "Move page" }).catch(failed);
  }

  const onHeaderPointerDown = (col: number, event: ReactPointerEvent<HTMLDivElement>) => {
    if (event.button !== 0 || (event.target as HTMLElement).closest("[data-resize-handle]")) return;
    // Presses in the property's menu come here too (React events follow the tree, not the DOM).
    if (!event.currentTarget.contains(event.target as Node)) return;
    const state = store.getState();
    if (event.shiftKey || event.metaKey || event.ctrlKey) {
      // Whole columns; the property menu stays closed.
      event.preventDefault();
      event.stopPropagation();
      grid.current?.focus({ preventScroll: true });
      const anchor = event.shiftKey && state.selection ? state.selection.anchor.col : col;
      store.dispatch({ type: "select", selection: columnsSelection(anchor, col, state.size) });
      return;
    }
    if (col < FROZEN) return;
    const startX = event.clientX;
    let started = false;
    track(
      (move, box) => {
        if (!started && Math.abs(move.clientX - startX) < 5) return;
        if (!started) {
          started = true;
          store.dispatch({ type: "startColumnDrag", col });
        }
        const hit = hitAt(move.clientX, box.top + HEADER / 2, box);
        const over = hit.col === -2 ? columns.length - 1 : hit.col;
        if (over >= FROZEN) store.dispatch({ type: "columnDragOver", col: over });
      },
      () => {
        if (!started) return;
        const mode = store.getState().mode;
        store.dispatch({ type: "endDrag" });
        if (mode.kind !== "columnDragging" || mode.over === null || mode.over === col) return;
        const moving = columns[col]!.property.id;
        const beforeId =
          mode.over > col
            ? (columns[mode.over + 1]?.property.id ?? null)
            : columns[mode.over]!.property.id;
        // Every column, so hidden ones keep their place.
        ctx.updateView(
          { columns: movedColumns(allColumns(definition, view), moving, beforeId) },
          { label: "Move column" },
        );
      },
    );
  };

  const onResizeStart = (col: number, event: ReactPointerEvent<HTMLDivElement>) => {
    event.preventDefault();
    event.stopPropagation();
    const column = columns[col];
    const el = content.current;
    if (!column || !el) return;
    const startX = event.clientX;
    const startWidth = column.width;
    let width = startWidth;
    store.dispatch({ type: "startResize", col, width });
    // Paint through CSS variables while the pointer moves; save once on release.
    const paint = (w: number) => {
      el.style.setProperty(`--c${col}`, `${w}px`);
      el.style.setProperty("--grid-w", `${geometry.totalWidth + w - startWidth}px`);
    };
    track(
      (move) => {
        width = Math.max(
          MIN_WIDTH,
          Math.min(MAX_WIDTH, Math.round(startWidth + move.clientX - startX)),
        );
        paint(width);
        store.dispatch({ type: "resize", width });
      },
      () => {
        store.dispatch({ type: "endResize" });
        if (width === startWidth) {
          paint(startWidth);
          return;
        }
        ctx.updateView(
          { columns: withColumn(allColumns(definition, view), column.property.id, { width }) },
          { label: "Resize column" },
        );
      },
    );
  };

  const onFillStart = (event: ReactPointerEvent<HTMLDivElement>) => {
    if (event.button !== 0) return;
    event.preventDefault();
    event.stopPropagation();
    store.dispatch({ type: "startFill" });
    track(
      (move, box) => {
        const cell = cellUnder(move, box);
        if (cell) store.dispatch({ type: "fillOver", cell });
      },
      () => {
        const mode = store.getState().mode;
        store.dispatch({ type: "endFill" });
        if (mode.kind === "filling" && mode.target)
          atDragEnd.current?.fill(mode.source, mode.target);
      },
    );
  };

  useLayoutEffect(() => {
    atDragEnd.current = {
      drop: ({ ref, over }, dragged) => {
        // Scrolled far, the page is no longer loaded.
        if (over) void dropRow(rowById(ref.id) ?? dragged, ref.group, over);
      },
      fill: (source, target) => void fill(source, target).catch(failed),
    };
  });

  const onClick = (event: MouseEvent<HTMLDivElement>) => {
    const el = event.target as HTMLElement;
    const peek = el.closest<HTMLElement>("[data-peek-row]");
    if (peek) {
      event.preventDefault();
      ctx.peekRow(peek.dataset.peekRow!);
      return;
    }
    if (event.shiftKey || event.metaKey || event.ctrlKey) return;
    if (el.closest("a,button,input,[role=columnheader]")) return;
    const cell = el.closest<HTMLElement>("[data-cell]");
    const rowEl = el.closest<HTMLElement>("[data-r]");
    if (!cell || !rowEl) return;
    const at = { row: Number(rowEl.dataset.r), col: Number(cell.dataset.c) };
    const type = columns[at.col]?.property.type;
    // A plain click edits the cell (a checkbox flips). Not the end of a drag over several cells,
    // and not a computed value: those are only selected.
    const selection = store.getState().selection;
    if (!type || !isEditableType(type) || !selection) return;
    const rect = rectOf(selection);
    if (rect.top !== at.row || rect.bottom !== at.row) return;
    if (rect.left !== at.col || rect.right !== at.col) return;
    startEdit(at);
  };

  // ---- Render

  if (result.error && result.rows.length === 0) {
    return (
      <div className="w-[var(--page-width)]">
        <ErrorState title="Could not load this view" error={result.error} />
      </div>
    );
  }

  const widths: Record<string, string> = {
    "--grid-w": `${geometry.totalWidth}px`,
    "--inset": `${inset}px`,
  };
  columns.forEach((c, i) => (widths[`--c${i}`] = `${c.width}px`));
  const spacerFor = (colStart: number) => spacerBefore(geometry, Math.max(colStart, FROZEN));

  return (
    <div
      className={`relative flex grow flex-col ${page ? "" : "min-h-0"}`}
      data-testid="table-view"
    >
      <div
        ref={insetProbe}
        aria-hidden
        className="h-0 shrink-0"
        style={{ width: "var(--table-inset, 0px)" }}
      />
      <PickedBar store={store} onSelectAll={() => void pickAll(true)} />
      <RowGhost store={store} rowById={rowById} at={ghostAt} ghost={ghost} />
      {/* oxlint-disable-next-line jsx-a11y/no-noninteractive-tabindex -- a grid takes focus to navigate its cells */}
      <div
        ref={grid}
        role="grid"
        aria-label="Table"
        aria-rowcount={ariaCount}
        aria-colcount={columns.length + 1}
        aria-multiselectable
        aria-busy={shape.pending}
        tabIndex={0}
        // A popover that closes gives focus back to where it opened from: keep it on the grid.
        onFocus={(event) => {
          if (
            event.target !== grid.current &&
            (event.target as HTMLElement).hasAttribute("data-cell")
          )
            grid.current?.focus({ preventScroll: true });
        }}
        onKeyDown={onKeyDown}
        onCopy={onCopy}
        onCut={(event) => onCopy(event, true)}
        onPaste={onPaste}
        onPointerDown={onPointerDown}
        onClick={onClick}
        onContextMenu={onContextMenu}
        className={`relative outline-none ${flow ? "overflow-x-auto overflow-y-hidden" : page ? "grow" : "min-h-0 grow overflow-auto"}`}
      >
        <div
          ref={content}
          className="relative"
          style={{
            ...(widths as CSSProperties),
            height: geometry.totalHeight,
            width: "var(--grid-w)",
          }}
        >
          <PickAllHeader
            store={store}
            total={shape.total}
            columns={columns}
            frozenLefts={frozenLefts}
            spacerFor={spacerFor}
            onPickAll={(all) => void pickAll(all)}
            onResizeStart={onResizeStart}
            onHeaderPointerDown={onHeaderPointerDown}
          />
          <Body
            store={store}
            gridId={gridId}
            items={items}
            rowItems={rowItems}
            ariaIndex={ariaIndex}
            rows={result.rows}
            offset={result.offset}
            columns={columns}
            frozenLefts={frozenLefts}
            geometry={geometry}
            lines={lines}
            manual={manual || grouped}
            peekedId={peekedId}
            groupProperty={groupProperty}
            spansYears={spansYears}
            onAdd={async (group) => {
              const id = await ctx.createRow(group === undefined ? {} : { group });
              setPendingEdit({
                id,
                active: activeCell(store.getState()),
                until: performance.now() + NEW_ROW_WAIT_MS,
              });
            }}
          />
          {/* Keeps the footer's place after the body, so it sticks to the bottom only while the
              body is taller than the viewport. */}
          <div aria-hidden style={{ height: geometry.bodyHeight }} />
          <SummaryRow
            store={store}
            columns={columns}
            frozen={FROZEN}
            frozenLefts={frozenLefts}
            spacerFor={spacerFor}
          />
          <Overlay
            store={store}
            editorAnchor={editorAnchor}
            onFillStart={onFillStart}
            canFill={columns.some((c) => isEditableType(c.property.type))}
            peekedRows={peekedRows}
          />
        </div>
      </div>
      <CellEditor
        store={store}
        anchor={editorAnchor}
        height={rowHeight}
        columns={columns}
        rowById={rowById}
        onChange={writeValue}
        onClose={closeEditor}
      />
      {rowMenu.element}
    </div>
  );
}

// ---- Parts that subscribe to one slice of the store

// The grip sits under the pointer, at the card's left.
const ghostTransform = (at: { x: number; y: number }) =>
  `translate(${at.x - 14}px, ${at.y - 16}px)`;

// The page being dragged, as a card under the pointer. On the body: an embed's editor or a
// scrolled table would clip it. Positioned by the drag itself (`ghost.style.transform`).
function RowGhost({
  store,
  rowById,
  at,
  ghost,
}: {
  store: GridStore;
  rowById: (id: string) => ViewRow | undefined;
  at: RefObject<{ x: number; y: number }>;
  ghost: RefObject<HTMLDivElement | null>;
}) {
  const id = useStoreSelector(store, (s) => (s.mode.kind === "rowDragging" ? s.mode.ref.id : null));
  if (id === null) return null;
  const title = rowById(id)?.title;
  return (
    <Portal container={document.body}>
      <div
        ref={ghost}
        aria-hidden
        className="pointer-events-none fixed top-0 left-0 z-[100] flex h-8 max-w-72 items-center gap-1.5 rounded-lg bg-elevated pr-3 pl-1.5 text-sm font-medium text-gray-900 opacity-95 shadow-popover"
        style={{ transform: ghostTransform(at.current) }}
      >
        <DotsVerticalRegular aria-hidden className="size-3 shrink-0 rotate-90 text-gray-400" />
        <span className="truncate">{title || <span className="text-gray-400">Untitled</span>}</span>
      </div>
    </Portal>
  );
}

function PickedBar({ store, onSelectAll }: { store: GridStore; onSelectAll: () => void }) {
  const picked = useStoreSelector(store, (s) => s.rows.ids);
  if (picked.size === 0) return null;
  return (
    <BulkBar
      ids={picked}
      onClear={() => store.dispatch({ type: "setRows", ids: new Set(), anchor: null })}
      onSelectAll={onSelectAll}
    />
  );
}

function PickAllHeader({
  store,
  total,
  ...props
}: Omit<Parameters<typeof HeaderRow>[0], "allPicked" | "somePicked" | "frozen"> & {
  total: number;
}) {
  const count = useStoreSelector(store, (s) => s.rows.ids.size);
  return (
    <HeaderRow
      store={store}
      frozen={FROZEN}
      allPicked={count > 0 && count >= total}
      somePicked={count > 0}
      {...props}
    />
  );
}

type BodyProps = {
  store: GridStore;
  gridId: string;
  items: readonly TableItem[];
  rowItems: readonly RowItem[];
  ariaIndex: Int32Array;
  rows: readonly ViewRow[];
  offset: number;
  columns: readonly Column[];
  frozenLefts: readonly number[];
  geometry: Geometry;
  lines: number;
  manual: boolean;
  peekedId: string | null;
  groupProperty: DatabaseProperty | undefined;
  spansYears: boolean;
  onAdd: (group: GroupKey | undefined) => void;
};

// The rendered window of body items. Re-renders when the window moves or the data changes.
function Body({
  store,
  gridId,
  items,
  ariaIndex,
  rows,
  offset,
  columns,
  frozenLefts,
  geometry,
  lines,
  manual,
  peekedId,
  groupProperty,
  spansYears,
  onAdd,
}: BodyProps) {
  const viewport = useStoreSelector(store, (s) => s.viewport);
  const spacer = spacerBefore(geometry, Math.max(viewport.colStart, FROZEN));
  const out = [];
  for (
    let itemIndex = viewport.rowStart;
    itemIndex < Math.min(viewport.rowEnd, items.length);
    itemIndex++
  ) {
    const item = items[itemIndex]!;
    const top = HEADER + itemIndex * geometry.rowHeight;
    if (item.kind !== "row") {
      out.push(
        <ExtraItem
          key={`${item.kind}:${item.kind === "group" ? JSON.stringify(item.group.key) : JSON.stringify(item.group ?? "all")}`}
          item={item}
          ariaIndex={ariaIndex[itemIndex]!}
          top={top}
          height={geometry.rowHeight}
          groupProperty={groupProperty}
          spansYears={spansYears}
          onAdd={onAdd}
        />,
      );
      continue;
    }
    const row = rows[item.position - offset];
    const index = geometry.itemToRow[itemIndex]!;
    out.push(
      <TableRow
        key={row ? `${row.id}:${JSON.stringify(item.group)}` : `p:${item.position}`}
        store={store}
        gridId={gridId}
        row={row}
        index={index}
        ariaIndex={ariaIndex[itemIndex]!}
        columns={columns}
        frozen={FROZEN}
        frozenLefts={frozenLefts}
        colStart={viewport.colStart}
        colEnd={viewport.colEnd}
        spacer={spacer}
        top={top}
        height={geometry.rowHeight}
        lines={lines}
        draggable={manual}
        peeked={row !== undefined && row.id === peekedId}
      />,
    );
  }
  return out;
}

const NOWHERE = { row: null, col: null };

// The one editor, over the active cell while editing (the shared PropertyEditor).
function CellEditor({
  store,
  anchor,
  height,
  columns,
  rowById,
  onChange,
  onClose,
}: {
  store: GridStore;
  anchor: RefObject<HTMLDivElement | null>;
  height: number;
  columns: readonly Column[];
  rowById: (id: string) => ViewRow | undefined;
  onChange: (row: ViewRow, property: DatabaseProperty, value: PropertyValue) => void;
  onClose: (reason: EditorCloseReason) => void;
}) {
  const mode = useStoreSelector(store, (s) => s.mode);
  const { row: atRow, col: atCol } = mode.kind === "editing" ? mode.cell : NOWHERE;
  // A popover follows its anchor on a window resize only, not when the anchor's cell moves.
  useLayoutEffect(() => {
    if (atRow !== null) window.dispatchEvent(new Event("resize"));
  }, [atRow, atCol]);
  if (mode.kind !== "editing") return null;
  const column = columns.find((c) => c.property.id === mode.column);
  const row = rowById(mode.ref.id);
  if (!column || !row) return null;
  return (
    // Opens over the cell at once and does not lock the page: the view behind still scrolls and
    // takes hover, and a click elsewhere (focus leaving) closes it.
    <EditorPopover
      anchor={anchor}
      label={`Edit ${column.property.name}`}
      onClose={() => onClose("commit")}
      cover={height}
      strong={column.property.type === "title"}
      nonModal
    >
      <PropertyEditor
        // A draft is one page's value of one property.
        key={`${row.id}:${column.property.id}`}
        property={column.property}
        value={rowValue(column.property, row)}
        related={relatedRows(column.property, row)}
        rowId={row.id}
        {...(mode.initialText !== undefined ? { initialText: mode.initialText } : {})}
        onChange={(value) => onChange(row, column.property, value)}
        onClose={onClose}
      />
    </EditorPopover>
  );
}
