// The right-click menu on a page in any view (table row, board card, list line, calendar item).
import {
  documentMenuItems,
  runDocumentMenuAction,
  useApp,
  useContributions,
  useOps,
} from "@lydie/plugin-api";
import type { DocumentRef } from "@lydie/plugin-api";
import {
  ContextMenu,
  Copy2Regular,
  Delete2Regular,
  ExternalLinkRegular,
  FullscreenRegular,
  LayoutRightRegular,
} from "@lydie/plugin-api/ui";
import type { ContextMenuItem } from "@lydie/plugin-api/ui";
import { useRef, useState } from "react";
import type { KeyboardEvent, MouseEvent } from "react";

import { useViewContext } from "./context.tsx";

export type MenuRow = { id: string; title: string };
type Point = { x: number; y: number };

// `database.duplicateRows` takes at most this many.
const DUPLICATE_LIMIT = 1000;

export const isMenuKey = (event: { key: string; shiftKey: boolean }) =>
  event.key === "ContextMenu" || (event.shiftKey && event.key === "F10");

// Inside a field the browser's own menu (spelling, paste) stays.
export const inTextField = (target: EventTarget | null) =>
  target instanceof Element &&
  target.closest("input, textarea, select, [contenteditable]:not([contenteditable=false])") !==
    null;

// Under the element, as a menu button would open it.
export const pointBelow = (el: Element): Point => {
  const box = el.getBoundingClientRect();
  return { x: box.left, y: box.bottom };
};

// `contributed`: what other plugins add to a document's menu, for a single page.
export function rowMenuItems(
  count: number,
  contributed: readonly ContextMenuItem[] = [],
): ContextMenuItem[] {
  if (count > 1) {
    return [
      { id: "open-tab", label: `Open ${count} in new tabs`, icon: <ExternalLinkRegular /> },
      { type: "separator", id: "s1" },
      {
        id: "duplicate",
        label: `Duplicate ${count} pages`,
        icon: <Copy2Regular />,
        disabled: count > DUPLICATE_LIMIT,
      },
      { type: "separator", id: "s2" },
      {
        id: "delete",
        label: `Move ${count} pages to trash`,
        icon: <Delete2Regular />,
        danger: true,
      },
    ];
  }
  return [
    { id: "peek", label: "Open", icon: <LayoutRightRegular /> },
    { id: "open", label: "Open as full page", icon: <FullscreenRegular /> },
    { id: "open-tab", label: "Open in new tab", icon: <ExternalLinkRegular /> },
    { type: "separator", id: "s1" },
    { id: "duplicate", label: "Duplicate", icon: <Copy2Regular /> },
    ...contributed,
    { type: "separator", id: "s2" },
    { id: "delete", label: "Move to trash", icon: <Delete2Regular />, danger: true },
  ];
}

// `onDone`: after a duplicate or delete went through (the table clears its picked rows).
export function useRowMenu({ onDone }: { onDone?: () => void } = {}) {
  const ctx = useViewContext();
  const { databaseId } = ctx;
  const app = useApp();
  const ops = useOps();
  const contributions = useContributions("documentMenu");
  const [menu, setMenu] = useState<{ rows: readonly MenuRow[]; at: Point } | null>(null);
  const returnFocus = useRef<HTMLElement | null>(null);

  const refOf = (row: MenuRow): DocumentRef => ({
    id: row.id,
    title: row.title,
    parentId: databaseId,
  });
  const single = menu?.rows.length === 1 ? menu.rows[0]! : null;
  const contributed = single
    ? documentMenuItems(refOf(single), contributions).filter(
        (item) => "label" in item && item.id.startsWith("plugin:"),
      )
    : [];

  const open = (rows: readonly MenuRow[], at: Point) => {
    if (rows.length === 0) return;
    returnFocus.current =
      document.activeElement instanceof HTMLElement ? document.activeElement : null;
    setMenu({ rows, at });
  };

  const failed = (what: string) => (error: unknown) =>
    app.notify({
      title: `Could not ${what}`,
      description: error instanceof Error ? error.message : String(error),
      kind: "error",
    });

  const run = (action: string, rows: readonly MenuRow[]) => {
    const [first] = rows;
    if (!first) return;
    const rowIds = rows.map((r) => r.id);
    const many = rows.length > 1;
    switch (action) {
      case "peek":
        ctx.peekRow(first.id);
        return;
      case "open":
        ctx.openRow(first.id);
        return;
      case "open-tab":
        // The first comes to the front, the rest open behind it.
        rows.forEach((r, i) => app.openDoc(r.id, { mode: i === 0 ? "tab" : "background" }));
        return;
      case "duplicate":
        void ops.database
          .duplicateRows(
            { databaseId, rowIds },
            { label: many ? "Duplicate pages" : "Duplicate page" },
          )
          .then(() => onDone?.())
          .catch(failed(many ? "duplicate the pages" : "duplicate the page"));
        return;
      case "delete":
        void ops.database
          .deleteRows(
            { databaseId, rowIds },
            { label: many ? `Delete ${rows.length} pages` : "Delete page" },
          )
          .then(() => onDone?.())
          .catch(failed(many ? "delete the pages" : "delete the page"));
        return;
      default:
        runDocumentMenuAction(action, refOf(first), contributions, app);
    }
  };

  const close = () => {
    setMenu(null);
    // The menu's anchor takes no focus, so it would fall to the body; an action that moved focus
    // (the page's panel) keeps it.
    const back = returnFocus.current;
    returnFocus.current = null;
    requestAnimationFrame(() => {
      const active = document.activeElement;
      if (back?.isConnected && (!active || active === document.body))
        back.focus({ preventScroll: true });
    });
  };

  const element = (
    <ContextMenu
      label={single ? `Actions for ${single.title || "Untitled"}` : "Actions for the pages"}
      position={menu?.at ?? null}
      items={menu ? rowMenuItems(menu.rows.length, contributed) : []}
      onAction={(action) => menu && run(action, menu.rows)}
      onClose={close}
    />
  );

  return { open, element, openId: single?.id ?? null };
}

// For views whose items carry `data-menu-row` (the page's id) and `data-menu-title`: one pair of
// handlers on the container instead of one per item.
export function rowMenuTarget(target: EventTarget | null): { row: MenuRow; el: Element } | null {
  if (!(target instanceof Element) || inTextField(target)) return null;
  const el = target.closest<HTMLElement>("[data-menu-row]");
  const id = el?.dataset.menuRow;
  if (!el || !id) return null;
  return { row: { id, title: el.dataset.menuTitle ?? "" }, el };
}

export function rowMenuHandlers(open: (rows: readonly MenuRow[], at: Point) => void) {
  return {
    onContextMenu: (event: MouseEvent<HTMLElement>) => {
      const hit = rowMenuTarget(event.target);
      if (!hit) return;
      event.preventDefault();
      open([hit.row], { x: event.clientX, y: event.clientY });
    },
    onKeyDown: (event: KeyboardEvent<HTMLElement>) => {
      if (!isMenuKey(event)) return;
      const hit = rowMenuTarget(event.target);
      if (!hit) return;
      event.preventDefault();
      open([hit.row], pointBelow(hit.el));
    },
  };
}
