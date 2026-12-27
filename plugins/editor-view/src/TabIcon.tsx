import { DocIcon, useContributions } from "@lydie/plugin-api";
import type { DocumentRef } from "@lydie/plugin-api";
import { AriaDialog, Popover, WithTooltip } from "@lydie/plugin-api/ui";
import { useRef, useState } from "react";
import type { SyntheticEvent } from "react";

const stop = (event: SyntheticEvent) => event.stopPropagation();

// React events from the popover bubble to the tab it is rendered in, which would take Backspace
// in the search for "close tab" and a right-click for its own menu.
const apart = {
  onClick: stop,
  onMouseDown: stop,
  onAuxClick: stop,
  onContextMenu: stop,
  onKeyDown: stop,
  onDragStart: stop,
};

// The icon in a document's tab. On the selected tab it is a button that opens the page-decor
// plugin's icon picker (its document menu item's `submenu`); without that plugin, a picture.
export function TabIcon({ doc, icon }: { doc: DocumentRef | null; icon: string | null }) {
  const Picker = useContributions("documentMenu").find(
    (m) => m.pluginId === "page-decor" && m.id === "page-decor.setIcon",
  )?.submenu;
  const anchor = useRef<HTMLButtonElement>(null);
  const [open, setOpen] = useState(false);
  const picture = (
    <DocIcon id={doc?.id ?? null} properties={icon ? { icon } : null} className="size-4" />
  );
  if (!doc || !Picker) return picture;
  return (
    <>
      <WithTooltip label="Change icon">
        {/* A plain button, as the tab's close button is: react-aria's press handling would stop
            a drag of the tab starting on it. Only the selected tab's takes the pointer; on
            another the press selects the tab. */}
        <button
          ref={anchor}
          type="button"
          tabIndex={-1}
          aria-label="Change icon"
          onClick={(event) => {
            event.stopPropagation();
            setOpen(!open);
          }}
          className="pointer-events-none -m-0.5 flex shrink-0 rounded-md p-0.5 outline-none in-aria-selected:pointer-events-auto hover:bg-gray-950/8 active:bg-gray-950/12"
        >
          {picture}
        </button>
      </WithTooltip>
      <span className="hidden" {...apart}>
        <Popover triggerRef={anchor} isOpen={open} onOpenChange={setOpen} placement="bottom start">
          <AriaDialog
            aria-label="Choose an icon"
            className="max-h-[inherit] overflow-y-auto overscroll-contain p-2 outline-none"
          >
            <Picker doc={doc} close={() => setOpen(false)} />
          </AriaDialog>
        </Popover>
      </span>
    </>
  );
}
