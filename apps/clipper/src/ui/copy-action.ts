import type { CaptureType } from "@lydie/contract";
import { htmlToMarkdown } from "@lydie/editor/html";
import { useEffect, useEffectEvent, useRef, useState } from "react";

import { buildClip } from "../clip/build.ts";
import { clipText, localDate } from "../clip/copy.ts";
import type { PageData } from "../page/extract.ts";

export type CopyStatus = "idle" | "copying" | "copied";

// How long the button says "Copied".
const COPIED_MS = 1600;
const PENDING_AFTER_MS = 150;

const MAC = /Mac|iPhone|iPad/.test(globalThis.navigator?.userAgent ?? "");

// Mod+Shift+C: Mod+C stays the title field's own copy, Mod+Enter saves.
export const COPY_HOTKEYS = MAC ? ["⇧", "⌘", "C"] : ["Ctrl", "Shift", "C"];

export function isCopyShortcut(event: KeyboardEvent): boolean {
  return (
    (event.metaKey || event.ctrlKey) &&
    event.shiftKey &&
    !event.altKey &&
    event.key.toLowerCase() === "c"
  );
}

// The text to copy once the page has settled: a video copied while its transcript is on the way
// waits for it, as saving does.
export function settledClipText(
  settled: Promise<PageData>,
  type: CaptureType,
  title: string,
): Promise<string> {
  return settled.then((latest) =>
    clipText({ ...buildClip(latest, type, htmlToMarkdown), title }, localDate(new Date())),
  );
}

// Copies `text()` as plain text, on `copy()` or the shortcut anywhere in the page. `onError` gets
// what went wrong, or null once a copy works (to clear an earlier message).
export function useCopyAction(
  text: () => Promise<string>,
  onError?: (message: string | null) => void,
) {
  const [status, setStatus] = useState<CopyStatus>("idle");
  const busy = useRef(false);

  const copy = () => {
    if (busy.current) return;
    busy.current = true;
    // Only a wait worth seeing (a transcript on its way) shows a spinner; a copy is instant.
    const slow = setTimeout(() => setStatus("copying"), PENDING_AFTER_MS);
    text()
      .then((value) => navigator.clipboard.writeText(value))
      .then(
        () => {
          setStatus("copied");
          onError?.(null);
        },
        () => {
          setStatus("idle");
          onError?.("Couldn’t copy to the clipboard. Try again.");
        },
      )
      .finally(() => {
        clearTimeout(slow);
        busy.current = false;
      });
  };

  const onShortcut = useEffectEvent(copy);
  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.repeat || !isCopyShortcut(event)) return;
      event.preventDefault();
      onShortcut();
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, []);

  useEffect(() => {
    if (status !== "copied") return;
    const timer = setTimeout(() => setStatus("idle"), COPIED_MS);
    return () => clearTimeout(timer);
  }, [status]);

  return { status, copy };
}
