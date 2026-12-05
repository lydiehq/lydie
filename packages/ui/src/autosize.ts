import { useEffect, useLayoutEffect, useRef } from "react";
import type { RefObject } from "react";

/**
 * Grows a one-row textarea to fit `value`, and again whenever its width changes, up to `max`
 * pixels, past which it scrolls.
 */
export function useAutosize(
  ref: RefObject<HTMLTextAreaElement | null>,
  value: string,
  max?: number,
) {
  const fittedWidth = useRef<number | null>(null);

  useLayoutEffect(() => {
    const el = ref.current;
    if (el) fittedWidth.current = fit(el, max);
  }, [ref, value, max]);

  // A field laid out before its container has its width (a panel sized in its parent's layout
  // effect), or in a container that is resized, keeps the height of the old width otherwise.
  // Only a width change refits, so the height written here does not loop back.
  useEffect(() => {
    const el = ref.current;
    if (!el || typeof ResizeObserver === "undefined") return;
    const observer = new ResizeObserver(() => {
      if (el.offsetWidth !== fittedWidth.current) fittedWidth.current = fit(el, max);
    });
    observer.observe(el);
    return () => observer.disconnect();
  }, [ref, max]);
}

// Returns the width it fitted at: the border box, which the field's own scrollbar does not change.
function fit(el: HTMLTextAreaElement, max: number | undefined): number {
  const width = el.offsetWidth;
  el.style.height = "0px";
  // `scrollHeight` leaves out the borders of a border-box field: without them it is short of its
  // text and shows a scrollbar.
  const height = el.scrollHeight + el.offsetHeight - el.clientHeight;
  el.style.height = `${max === undefined ? height : Math.min(height, max)}px`;
  if (max !== undefined) el.style.overflowY = height > max ? "auto" : "hidden";
  return width;
}
