// Text arrives from an agent in bursts; it is shown at an even pace, a little behind, so it reads
// as writing and not as blocks landing.
import { cutText } from "@lydie/plugin-api";
import { useEffect, useRef, useState } from "react";

// The slowest it is revealed, in characters a second, and how fast a backlog is worked off (the
// whole backlog in about a sixth of a second, so the shown text never trails far).
const MIN_RATE = 90;
const CATCH_UP = 6;

// How many characters of `target` to show after `elapsedMs` more, having shown `shown`.
export function advance(shown: number, target: number, elapsedMs: number): number {
  if (shown >= target) return target;
  const backlog = target - shown;
  const rate = Math.max(MIN_RATE, backlog * CATCH_UP);
  return Math.min(target, shown + Math.max(1, Math.round((rate * elapsedMs) / 1000)));
}

// Where to cut so a word is not shown half-written when the next frame would finish it: the
// last whitespace at or before `length`, unless that would show nothing new.
export function wordBoundary(text: string, length: number, from: number): number {
  if (length >= text.length) return text.length;
  const space = text.lastIndexOf(" ", length);
  const newline = text.lastIndexOf("\n", length);
  const cut = Math.max(space, newline) + 1;
  return cut > from ? cut : length;
}

// `text` as it should be shown now: `from` characters of it at first, then growing towards all of
// it frame by frame. Text that is replaced rather than extended (the next message) starts over.
export function useSmoothText(text: string, from?: number): string {
  const start = Math.min(from ?? text.length, text.length);
  const [shown, setShown] = useState(start);
  const state = useRef({ text, shown: start });

  useEffect(() => {
    const s = state.current;
    if (!text.startsWith(s.text.slice(0, s.shown))) s.shown = 0;
    s.text = text;
    if (s.shown >= text.length) {
      s.shown = text.length;
      setShown(text.length);
      return;
    }
    let frame = 0;
    let last = performance.now();
    const tick = (now: number) => {
      const next = advance(s.shown, s.text.length, now - last);
      last = now;
      s.shown = wordBoundary(s.text, next, s.shown);
      setShown(s.shown);
      if (s.shown < s.text.length) frame = requestAnimationFrame(tick);
    };
    frame = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(frame);
  }, [text]);

  return cutText(text, shown);
}
