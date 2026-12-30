import { use, useEffect, useState } from "react";
import {
  Modal as RACModal,
  ModalOverlay,
  type ModalOverlayProps,
  OverlayTriggerStateContext,
} from "react-aria-components";
import { tv, type VariantProps } from "tailwind-variants";

// Motion: the backdrop fades (150 ms) while the dialog pops in from 95 % (200 ms,
// ease-out-strong), and both reverse on close. CSS transitions driven by react-aria's
// isEntering/isExiting (its first frame is the starting state), and react-aria keeps the dialog
// mounted until the exit transition has finished. `starting:` (@starting-style) does not work
// here: react-aria reads the overlay's animations as it mounts, so the start is already past.
export const overlayStyles = tv({
  base: "fixed top-0 left-0 w-full h-(--visual-viewport-height) isolate z-40 bg-black/[15%] dark:bg-black/50 flex items-center justify-center p-4 text-center transition-opacity duration-150 ease-out",
  variants: {
    // Nearly as large as the window, so it starts below the window's buttons where they are drawn
    // over the page (the host sets the height; unset elsewhere).
    isScreen: { true: "pt-[max(1rem,var(--window-buttons-height,0px))]" },
    isEntering: { true: "opacity-0" },
    isExiting: { true: "opacity-0" },
  },
});

export const modalStyles = tv({
  base: "w-full max-h-full rounded-lg bg-elevated forced-colors:bg-[Canvas] text-left align-middle text-gray-700 shadow-dialog bg-clip-padding transition-[opacity,scale] duration-200 ease-out-strong",
  variants: {
    size: {
      sm: "max-w-sm",
      md: "max-w-md",
      lg: "max-w-lg",
      xl: "max-w-xl",
      // Two panes side by side (options and a preview).
      "4xl": "max-w-4xl",
      // Nearly the whole window (settings).
      screen: "max-w-[92.5rem] h-full sm:mx-8 overflow-hidden",
    },
    isEntering: { true: "scale-95 opacity-0" },
    isExiting: { true: "pointer-events-none scale-95 opacity-0" },
  },
  defaultVariants: {
    size: "md",
  },
});

// React Aria unmounts a closing modal once the exit transitions it saw start have finished. A
// transition cancelled midway never finishes, and React Aria then keeps the modal, whose invisible
// backdrop takes every click in the window. Well past the longest exit, the modal goes regardless.
const EXIT_LIMIT_MS = 1000;

export function Modal(props: ModalOverlayProps & VariantProps<typeof modalStyles>) {
  const { children, size, ...rest } = props;
  const trigger = use(OverlayTriggerStateContext);
  // null: opened and closed by React Aria alone (defaultOpen), so there is no close to see.
  const isOpen = props.isOpen ?? trigger?.isOpen ?? null;
  const [overdue, setOverdue] = useState(false);
  if (isOpen && overdue) setOverdue(false);
  useEffect(() => {
    if (isOpen !== false) return;
    const timer = setTimeout(() => setOverdue(true), EXIT_LIMIT_MS);
    return () => clearTimeout(timer);
  }, [isOpen]);
  if (isOpen === false && overdue) return null;
  return (
    <ModalOverlay
      {...rest}
      className={(state) => overlayStyles({ ...state, isScreen: size === "screen" })}
    >
      <RACModal className={(state) => modalStyles({ ...state, size })}>{children}</RACModal>
    </ModalOverlay>
  );
}
