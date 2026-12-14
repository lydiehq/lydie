// Showing an agent at work outside the chat: the reveal of its text when it lands in an editor,
// and the title of the tab a page gets while the agent is still writing it (`Writing.tsx`).
import type { EditorOverlayProps } from "@lydie/plugin-api";
import type { EditorState, Transaction } from "@lydie/plugin-api/editor";
import { prefersReducedMotion, smoothScroll } from "@lydie/plugin-api/ui";
import { useEffect, useLayoutEffect, useState, useSyncExternalStore } from "react";

import { editArmed, revealRequested, subscribe, writingKeyOf, writingOf } from "./follow.ts";
import { GHOST_MS, ghostOf } from "./ghost.ts";
import {
  changedBlocks,
  revealDecorations,
  revealedViews,
  revealKey,
  revealPosition,
  revealRuns,
} from "./reveal.ts";
import type { RevealRun } from "./reveal.ts";

// How the editor marks a change that came from outside it (the file, another writer).
const EXTERNAL = "lydie:external";

export function useWriting(path: string) {
  const key = writingKeyOf(path);
  return useSyncExternalStore(
    subscribe,
    () => (key ? writingOf(key) : null),
    () => null,
  );
}

export function WritingTabTitle({ path }: { path: string }) {
  const writing = useWriting(path);
  return <span className="truncate">{writing?.title ?? "Writing"}</span>;
}

// Editors that show a page an agent wrote moments ago reveal its text, once. An editor made at
// that moment already does (the extension's first state); this is for one whose text arrives
// after it, and it runs before the browser paints, so the text is not shown whole first.
export function RevealOverlay({ editor, docId }: EditorOverlayProps) {
  const requested = useSyncExternalStore(
    subscribe,
    () => revealRequested(docId),
    () => false,
  );
  // A reveal that started with the editor is under way already: the page follows it.
  const [run, setRun] = useState<RevealRun | null>(() => revealRuns.get(editor.view) ?? null);

  useLayoutEffect(() => {
    if (!requested || revealedViews.has(editor.view)) return;
    let timer: ReturnType<typeof setTimeout> | null = null;
    const start = () => {
      if (editor.isDestroyed || revealedViews.has(editor.view)) return;
      // The body may arrive a moment after the editor does.
      if (!editor.state.doc.textContent.trim()) return;
      revealedViews.add(editor.view);
      editor.off("update", start);
      const { set, run: begun } = revealDecorations(editor.state.doc);
      revealRuns.set(editor.view, begun);
      setRun(begun);
      editor.view.dispatch(editor.state.tr.setMeta(revealKey, set).setMeta("addToHistory", false));
      timer = setTimeout(() => {
        if (editor.isDestroyed) return;
        editor.view.dispatch(
          editor.state.tr.setMeta(revealKey, "stop").setMeta("addToHistory", false),
        );
      }, begun.totalMs);
    };
    editor.on("update", start);
    start();
    return () => {
      editor.off("update", start);
      if (timer) clearTimeout(timer);
    };
  }, [editor, requested]);

  // A page the agent is editing: when the change lands here, the passage it replaces dims and
  // gives way, and the new one is written in where it was.
  const armed = useSyncExternalStore(
    subscribe,
    () => editArmed(docId),
    () => false,
  );
  useEffect(() => {
    if (!armed) return;
    const still = prefersReducedMotion();
    let show: (() => void) | null = null;
    let change: ReturnType<typeof changedBlocks> = null;
    let timer: ReturnType<typeof setTimeout> | null = null;
    const before = ({
      transaction,
      nextState,
    }: {
      transaction: Transaction;
      nextState: EditorState;
    }) => {
      show = null;
      change = null;
      // The agent's change comes from outside; what the person types here is theirs.
      if (still || !transaction.docChanged || transaction.getMeta("uiEvent")) return;
      if (!transaction.getMeta(EXTERNAL) && editor.view.hasFocus()) return;
      change = changedBlocks(editor.state.doc, nextState.doc);
      if (change) show = ghostOf(editor.view, change.old);
    };
    const after = () => {
      const landed = change;
      if (!landed || editor.isDestroyed) return;
      change = null;
      show?.();
      const hold = show ? GHOST_MS : 0;
      const { set, run: begun } = revealDecorations(editor.state.doc, landed.new, hold);
      revealRuns.set(editor.view, begun);
      setRun(begun);
      editor.view.dispatch(editor.state.tr.setMeta(revealKey, set).setMeta("addToHistory", false));
      // The passage comes into view.
      const at = editor.view.domAtPos(Math.min(landed.new.from + 1, editor.state.doc.content.size));
      const block = at.node instanceof HTMLElement ? at.node : at.node.parentElement;
      block?.scrollIntoView({ block: "nearest", behavior: smoothScroll() });
      if (timer) clearTimeout(timer);
      timer = setTimeout(() => {
        if (editor.isDestroyed) return;
        editor.view.dispatch(
          editor.state.tr.setMeta(revealKey, "stop").setMeta("addToHistory", false),
        );
      }, hold + begun.totalMs);
    };
    editor.on("beforeTransaction", before);
    editor.on("transaction", after);
    return () => {
      editor.off("beforeTransaction", before);
      editor.off("transaction", after);
      if (timer) clearTimeout(timer);
    };
  }, [armed, editor]);

  // While the reveal runs, the page follows the writing down (unless it is scrolled by hand).
  useEffect(() => {
    if (!run) return;
    let frame = 0;
    let handScrolled = false;
    const scroller = editor.view.dom.closest<HTMLElement>("[data-scroll-root]");
    const onWheel = () => {
      handScrolled = true;
    };
    scroller?.addEventListener("wheel", onWheel, { passive: true });
    const tick = () => {
      const position = editor.isDestroyed ? null : revealPosition(run, Date.now());
      if (position === null) {
        setRun(null);
        return;
      }
      if (scroller && !handScrolled) {
        const box = editor.view.coordsAtPos(Math.min(position, editor.state.doc.content.size));
        const edge = scroller.getBoundingClientRect().bottom - 96;
        if (box.bottom > edge) scroller.scrollTop += box.bottom - edge;
      }
      frame = requestAnimationFrame(tick);
    };
    frame = requestAnimationFrame(tick);
    return () => {
      cancelAnimationFrame(frame);
      scroller?.removeEventListener("wheel", onWheel);
    };
  }, [editor, run]);

  return null;
}
