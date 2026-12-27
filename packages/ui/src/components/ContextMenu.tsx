import { useRef } from "react";
import type { ReactNode } from "react";
import {
  Dialog as AriaDialog,
  Menu as AriaMenu,
  Popover as AriaPopover,
  SubmenuTrigger,
} from "react-aria-components";
import { createPortal } from "react-dom";

import { Separator } from "../layout/Separator";
import { MenuItem } from "./Menu";
import { Popover } from "./Popover";

export type ContextMenuItem =
  | { type: "separator"; id: string }
  | {
      id: string;
      label: string;
      // Before the label, muted (red with `danger`), as on MenuItem.
      icon?: ReactNode;
      danger?: boolean;
      disabled?: boolean;
      shortcut?: ReactNode;
      // The item opens this beside the menu instead of acting (a picker, say). `close` closes
      // the whole menu.
      submenu?: (close: () => void) => ReactNode;
    };

type Props = {
  // Where the menu opens (viewport coordinates); null closes it.
  position: { x: number; y: number } | null;
  items: readonly ContextMenuItem[];
  onAction: (id: string) => void;
  onClose: () => void;
  label?: string;
};

// A menu at a point (right-click, or a keyboard "menu" key with the element's position).
export function ContextMenu({ position, items, onAction, onClose, label = "Actions" }: Props) {
  const anchor = useRef<HTMLDivElement>(null);
  return (
    <>
      {/* In the body: an ancestor with containment or a transform would place it from its own
          corner, not the viewport's. */}
      {position &&
        createPortal(
          <div
            ref={anchor}
            aria-hidden
            style={{
              position: "fixed",
              left: position.x,
              top: position.y,
              width: 1,
              height: 1,
              pointerEvents: "none",
            }}
          />,
          document.body,
        )}
      <AriaPopover
        triggerRef={anchor}
        isOpen={position !== null}
        onOpenChange={(open) => {
          if (!open) onClose();
        }}
        placement="bottom start"
        offset={2}
        className="min-w-[180px] rounded-lg bg-elevated shadow-popover outline-none"
      >
        <AriaMenu
          aria-label={label}
          autoFocus="first"
          onAction={(key) => {
            onAction(String(key));
            onClose();
          }}
          disabledKeys={items.filter((i) => "label" in i && i.disabled).map((i) => i.id)}
          className="max-h-[inherit] scroll-fade-b overflow-auto p-1 outline-none"
        >
          {items.map((item) => {
            if (!("label" in item)) return <Separator key={item.id} className="mx-1 my-1" />;
            const row = (
              <MenuItem
                key={item.id}
                id={item.id}
                textValue={item.label}
                icon={item.icon}
                danger={item.danger}
              >
                <span className="grow">{item.label}</span>
                {item.shortcut && (
                  <span className="ml-4 text-xs text-gray-400">{item.shortcut}</span>
                )}
              </MenuItem>
            );
            if (!item.submenu) return row;
            return (
              <SubmenuTrigger key={item.id}>
                {row}
                <Popover placement="right top">
                  <AriaDialog
                    aria-label={item.label}
                    className="max-h-[inherit] overflow-y-auto overscroll-contain p-2 outline-none"
                  >
                    {item.submenu(onClose)}
                  </AriaDialog>
                </Popover>
              </SubmenuTrigger>
            );
          })}
        </AriaMenu>
      </AriaPopover>
    </>
  );
}
