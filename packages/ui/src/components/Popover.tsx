import React from "react";
import {
  composeRenderProps,
  Popover as AriaPopover,
  PopoverContext,
  type PopoverProps as AriaPopoverProps,
  useSlottedContext,
} from "react-aria-components";
import { tv } from "tailwind-variants";

export interface PopoverProps extends Omit<AriaPopoverProps, "children"> {
  children: React.ReactNode;
}

const styles = tv({
  // Popup motion: 150 ms both ways, fading and scaling from 97 % towards the trigger.
  base: "bg-elevated shadow-popover rounded-lg bg-clip-padding text-gray-700 origin-(--trigger-anchor-point)",
  variants: {
    isEntering: {
      true: "animate-in fade-in motion-safe:zoom-in-97 duration-150 ease-out-strong",
    },
    isExiting: {
      true: "animate-out fade-out motion-safe:zoom-out-97 duration-150 ease-out-strong",
    },
  },
});

export function Popover({ children, className, ...props }: PopoverProps) {
  let popoverContext = useSlottedContext(PopoverContext)!;
  let isSubmenu = popoverContext?.trigger === "SubmenuTrigger";
  return (
    <AriaPopover
      offset={isSubmenu ? 2 : 8}
      {...props}
      className={composeRenderProps(className, (className, renderProps) =>
        styles({ ...renderProps, className }),
      )}
    >
      {children}
    </AriaPopover>
  );
}
