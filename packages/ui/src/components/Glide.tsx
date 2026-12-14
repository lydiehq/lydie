import clsx from "clsx";
import { motion } from "motion/react";
import { useState } from "react";
import type { CSSProperties, ReactNode, Ref, UIEventHandler } from "react";

// The settle of something that moves across the page: quick off the mark, no overshoot.
const GLIDE = { type: "spring", stiffness: 420, damping: 42, mass: 1 } as const;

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
  return (
    <div
      className={clsx(
        fresh &&
          "transition-[opacity,translate] duration-[220ms] ease-[cubic-bezier(0.22,1,0.36,1)] starting:translate-y-2.5 starting:opacity-0 motion-reduce:starting:translate-y-0",
        className,
      )}
    >
      {children}
    </div>
  );
}

// Content that opens and closes by its height. Its children mount the first time it opens and
// stay, so closing can play out.
export function Unfold({
  open,
  className,
  children,
}: {
  open: boolean;
  className?: string;
  children: ReactNode;
}) {
  const [initial] = useState(open);
  // Until it is first toggled it neither animates nor, when closed, mounts its children.
  const [toggled, setToggled] = useState(false);
  if (open !== initial && !toggled) setToggled(true);
  return (
    <div
      inert={!open}
      className={clsx(
        "overflow-hidden [interpolate-size:allow-keywords]",
        toggled &&
          "transition-[height,opacity,display] transition-discrete duration-200 ease-[cubic-bezier(0.22,1,0.36,1)] starting:h-0 starting:opacity-0",
        open ? "h-auto opacity-100" : "hidden h-0 opacity-0",
      )}
    >
      {(initial || toggled) && <div className={className}>{children}</div>}
    </div>
  );
}
