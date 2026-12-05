import { AnimatePresence, motion } from "motion/react";
import type { CSSProperties, ReactNode, Ref, UIEventHandler } from "react";

import { useReducedMotion } from "../motion";

// The settle of something that moves across the page: quick off the mark, no overshoot.
const GLIDE = { type: "spring", stiffness: 420, damping: 42, mass: 1 } as const;
const OUT = [0.22, 1, 0.36, 1] as const;

// A box that is one thing in two places: when one with the same `glideId` leaves the screen as
// another arrives (a page's box becoming the next page's), the new one starts where the old one
// was and glides to its own place. It does not move for changes of its own size, nor when what
// is around it is laid out again: only for the handover.
export function GlideBox({
  glideId,
  place,
  className,
  radius,
  children,
}: {
  glideId: string;
  // Which of its places this one is ("home", "chat"): the box glides between different places,
  // and stays put while it is re-rendered in one.
  place: string;
  className?: string;
  // The corner radius in px: kept true while the box is stretched between two sizes.
  radius?: number;
  children: ReactNode;
}) {
  return (
    <motion.div
      layoutId={glideId}
      layoutDependency={place}
      transition={{ layout: GLIDE }}
      style={radius === undefined ? undefined : { borderRadius: radius }}
      className={className}
    >
      {children}
    </motion.div>
  );
}

// What a `GlideBox` holds, kept its own size while the box is stretched.
export function GlideContent({ className, children }: { className?: string; children: ReactNode }) {
  return (
    <motion.div layout="position" layoutDependency={0} className={className}>
      {children}
    </motion.div>
  );
}

// A scrolling element that `GlideBox`es live in: where it is scrolled to is part of where they
// are.
export function GlideScroller({
  ref,
  className,
  style,
  onScroll,
  children,
  ...rest
}: {
  ref?: Ref<HTMLDivElement>;
  className?: string;
  style?: CSSProperties;
  onScroll?: UIEventHandler<HTMLDivElement>;
  children: ReactNode;
  [data: `data-${string}`]: string | undefined;
}) {
  return (
    <motion.div
      ref={ref}
      layoutScroll
      className={className}
      style={style}
      onScroll={onScroll}
      {...rest}
    >
      {children}
    </motion.div>
  );
}

// Something that has just been added to a list (a message): it comes up into its place, fast.
// `fresh` false shows it at once, for what was there already.
export function Arrive({
  fresh = true,
  className,
  children,
}: {
  fresh?: boolean;
  className?: string;
  children: ReactNode;
}) {
  const reduceMotion = useReducedMotion();
  return (
    <motion.div
      initial={fresh ? { opacity: 0, y: reduceMotion ? 0 : 10 } : false}
      animate={{ opacity: 1, y: 0 }}
      transition={{ duration: reduceMotion ? 0 : 0.22, ease: OUT }}
      className={className}
    >
      {children}
    </motion.div>
  );
}

// Content that opens and closes by its height.
export function Unfold({
  open,
  className,
  children,
}: {
  open: boolean;
  className?: string;
  children: ReactNode;
}) {
  const reduceMotion = useReducedMotion();
  return (
    <AnimatePresence initial={false}>
      {open && (
        <motion.div
          initial={{ height: 0, opacity: 0 }}
          animate={{ height: "auto", opacity: 1 }}
          exit={{ height: 0, opacity: 0 }}
          transition={{ duration: reduceMotion ? 0 : 0.2, ease: OUT }}
          className="overflow-hidden"
        >
          <div className={className}>{children}</div>
        </motion.div>
      )}
    </AnimatePresence>
  );
}
