import { Fragment, useMemo } from "react";
import { Menu as AriaMenu, Popover as AriaPopover, SubmenuTrigger } from "react-aria-components";

import { Menu, MenuItem, MenuSeparator } from "../components/Menu";
import {
  ArrowUpRegular,
  CheckRegular,
  Copy2Regular,
  DeleteRegular,
  Refresh2Regular,
} from "../icons/mingcute";

// The shape @lydie/editor's block menu hands to its renderer (kept structural, so this package
// does not import the editor). Shortcuts come formatted for the platform ("⌘D").
export type BlockHandleMenuItem = {
  id: string;
  label: string;
  isSelected?: boolean;
  onAction: () => void;
};

export type BlockHandleMenuAction = BlockHandleMenuItem & {
  icon: "duplicate" | "delete" | "move-up" | "move-down";
  shortcut?: string;
  isDisabled?: boolean;
  destructive?: boolean;
};

type Props = {
  trigger: HTMLElement;
  label: string;
  turnInto: BlockHandleMenuItem[];
  actions: BlockHandleMenuAction[];
  onClose: () => void;
};

function ActionIcon({ icon }: { icon: BlockHandleMenuAction["icon"] }) {
  switch (icon) {
    case "duplicate":
      return <Copy2Regular />;
    case "delete":
      return <DeleteRegular />;
    case "move-up":
      return <ArrowUpRegular />;
    case "move-down":
      return <ArrowUpRegular className="rotate-180" />;
  }
}

// The block handle's menu (Notion's ⋮⋮): "Turn into" as a submenu, then what the block can do.
export function BlockHandleMenu({ trigger, label, turnInto, actions, onClose }: Props) {
  const triggerRef = useMemo(() => ({ current: trigger }), [trigger]);
  const destructive = actions.filter((a) => a.destructive);
  const rest = actions.filter((a) => !a.destructive);
  const item = (action: BlockHandleMenuAction) => (
    <MenuItem
      key={action.id}
      id={action.id}
      textValue={action.label}
      isDisabled={action.isDisabled}
      danger={action.destructive}
      icon={<ActionIcon icon={action.icon} />}
      onAction={action.onAction}
    >
      <span className="flex-1">{action.label}</span>
      {action.shortcut && (
        <span className="ml-6 text-xs text-gray-400 tabular-nums">{action.shortcut}</span>
      )}
    </MenuItem>
  );
  return (
    <AriaPopover
      triggerRef={triggerRef}
      isOpen
      onOpenChange={(open) => !open && onClose()}
      placement="bottom start"
      offset={4}
      className="min-w-[220px] rounded-lg bg-elevated shadow-popover outline-none"
    >
      <AriaMenu
        aria-label={`${label} options`}
        autoFocus="first"
        className="max-h-[inherit] scroll-fade-b overflow-auto p-1 outline-none"
      >
        {turnInto.length > 0 && (
          <SubmenuTrigger>
            <MenuItem id="turn-into" textValue="Turn into" icon={<Refresh2Regular />}>
              Turn into
            </MenuItem>
            <Menu placement="right top" popoverClassName="min-w-[200px]" aria-label="Turn into">
              {turnInto.map((option) => (
                <MenuItem
                  key={option.id}
                  id={option.id}
                  textValue={option.label}
                  onAction={option.onAction}
                >
                  <span className="flex-1">{option.label}</span>
                  {option.isSelected && (
                    <CheckRegular aria-label="Current" className="ml-4 size-4 text-gray-700" />
                  )}
                </MenuItem>
              ))}
            </Menu>
          </SubmenuTrigger>
        )}
        {rest.map(item)}
        {destructive.length > 0 && (
          <Fragment>
            <MenuSeparator />
            {destructive.map(item)}
          </Fragment>
        )}
      </AriaMenu>
    </AriaPopover>
  );
}
