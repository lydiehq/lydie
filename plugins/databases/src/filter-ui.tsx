// Which filter popover is open: the toolbar's "Filter" menu (also `F`) or one part of a chip
// (a new filter opens its value right away). Per collection screen.
import { createContext, use, useState } from "react";
import type { ReactNode } from "react";

// A chip's parts are its property, its condition and its value.
export type FilterPopover =
  { kind: "none" } | { kind: "menu" } | { kind: "chip"; part: string; index: number };

export const NO_POPOVER: FilterPopover = { kind: "none" };
export const FILTER_MENU: FilterPopover = { kind: "menu" };

export const samePopover = (a: FilterPopover, b: FilterPopover) =>
  a.kind === b.kind &&
  (a.kind !== "chip" || (b.kind === "chip" && a.part === b.part && a.index === b.index));

export type FilterUi = {
  open: FilterPopover;
  show: (popover: FilterPopover) => void;
  // Closes the popover if it is still the open one.
  hide: (popover: FilterPopover) => void;
};

const Context = createContext<FilterUi | null>(null);

export function FilterUiProvider({ children }: { children: ReactNode }) {
  const [open, setOpen] = useState<FilterPopover>(NO_POPOVER);
  const show = (popover: FilterPopover) => setOpen(popover);
  const hide = (popover: FilterPopover) =>
    setOpen((current) => (samePopover(current, popover) ? NO_POPOVER : current));
  return <Context value={{ open, show, hide }}>{children}</Context>;
}

const NONE: FilterUi = { open: NO_POPOVER, show: () => {}, hide: () => {} };

export function useFilterUi(): FilterUi {
  return use(Context) ?? NONE;
}

// `F` opens "add filter" unless the key is for something being typed in (fields, editable text,
// the table grid, which types into cells).
export function isFilterKey(event: {
  key: string;
  metaKey: boolean;
  ctrlKey: boolean;
  altKey: boolean;
  shiftKey: boolean;
  defaultPrevented: boolean;
  target: EventTarget | null;
}): boolean {
  if (event.key !== "f" && event.key !== "F") return false;
  if (event.metaKey || event.ctrlKey || event.altKey || event.shiftKey || event.defaultPrevented)
    return false;
  const el = event.target as HTMLElement | null;
  if (!el || typeof el.closest !== "function") return true;
  if (el.isContentEditable) return false;
  return !el.closest("input, textarea, select, [role=grid], [role=dialog]");
}
