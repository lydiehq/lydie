// A reference, not a tsconfig entry: packages that typecheck this source through their own
// tsconfig must see the stylesheet declaration too.
// oxlint-disable-next-line typescript/triple-slash-reference
/// <reference path="./stylesheet.d.ts" />
import clsx from "clsx";
import { AnimatePresence, motion } from "motion/react";
import { useEffect, useRef, useState } from "react";

import { useReducedMotion } from "../motion";

import "./streaming.css";

// How long a label stays before the next one takes its place: steps that finish in a few
// milliseconds would otherwise flicker past unread.
const MIN_LABEL_MS = 700;

// One line saying what is being worked on right now ("Reading Trip to Lisbon"), with a light
// running over it. A new label slides in over the old one; when labels come faster than they can
// be read, only the newest waits its turn.
export function WorkStatus({ label, className }: { label: string; className?: string }) {
  const [shown, setShown] = useState(label);
  const shownAt = useRef(0);
  const reduceMotion = useReducedMotion();

  useEffect(() => {
    shownAt.current = performance.now();
  }, []);

  useEffect(() => {
    if (label === shown) return;
    const wait = Math.max(0, MIN_LABEL_MS - (performance.now() - shownAt.current));
    const timer = setTimeout(() => {
      shownAt.current = performance.now();
      setShown(label);
    }, wait);
    return () => clearTimeout(timer);
  }, [label, shown]);

  return (
    <output
      className={clsx(
        "relative grid min-h-7 min-w-0 items-center overflow-hidden text-[0.8125rem]",
        className,
      )}
    >
      <span className="sr-only">{shown}</span>
      <AnimatePresence initial={false}>
        <motion.span
          key={shown}
          aria-hidden
          initial={{ opacity: 0, y: reduceMotion ? 0 : 6 }}
          animate={{ opacity: 1, y: 0 }}
          exit={{ opacity: 0, y: reduceMotion ? 0 : -6 }}
          transition={{ duration: reduceMotion ? 0 : 0.18, ease: "easeOut" }}
          className="lydie-shimmer min-w-0 truncate [grid-area:1/1]"
        >
          {shown}
        </motion.span>
      </AnimatePresence>
    </output>
  );
}
