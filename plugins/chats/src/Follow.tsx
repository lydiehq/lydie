// The two things that show an agent at work outside the chat: the tab a page gets while the
// agent is still writing it, and the reveal of its text when it lands in an editor.
import { docPath, pageColumnClass, useApp } from "@lydie/plugin-api";
import type { EditorOverlayProps, ViewProps } from "@lydie/plugin-api";
import type { EditorState, Transaction } from "@lydie/plugin-api/editor";
import { WorkStatus } from "@lydie/plugin-api/ui";
import { useEffect, useLayoutEffect, useRef, useState, useSyncExternalStore } from "react";

import { isPresent, offerSpot, RANK } from "./caret.ts";
import {
  editArmed,
  isReading,
  pageChat,
  revealRequested,
  subscribe,
  writingKeyOf,
  writingOf,
} from "./follow.ts";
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

const LINES = ["w-11/12", "w-full", "w-4/5", "w-full", "w-3/5", "w-10/12", "w-2/3"];

function useWriting(path: string) {
  const key = writingKeyOf(path);
  return useSyncExternalStore(
    subscribe,
    () => (key ? writingOf(key) : null),
    () => null,
  );
}

// A page that is being written: its title is known, its text is on the way. The tab goes to the
// page itself the moment it exists.
export function WritingView({ tab }: ViewProps) {
  const app = useApp();
  const writing = useWriting(tab.path);
  const docId = writing?.docId ?? null;
  const heading = useRef<HTMLHeadingElement>(null);
  const key = writingKeyOf(tab.path);

  // The agent's caret waits after the title, where the text will start.
  useEffect(() => {
    const chatId = key?.split("/")[0];
    if (!chatId) return;
    return offerSpot(chatId, `writing:${key}`, () => {
      const el = heading.current;
      if (!el || el.offsetParent === null) return null;
      const range = document.createRange();
      range.selectNodeContents(el);
      const box = [...range.getClientRects()].at(-1);
      if (!box) return null;
      return { x: box.right + 3, y: box.top, height: box.height, rank: RANK.composing };
    });
  }, [key]);

  useEffect(() => {
    if (docId) app.navigateTab(tab.id, docPath(docId));
  }, [app, docId, tab.id]);

  if (!writing || writing.failed) {
    return (
      <div className={`${pageColumnClass(false)} pt-[5.25rem] text-sm text-gray-500`}>
        {writing
          ? `“${writing.title}” was not written. The chat says what happened.`
          : "An agent was writing a page here. It is not being written any more."}
      </div>
    );
  }
  return (
    // Laid out as the page will be (its bar's height, then the title where the title will be),
    // so nothing moves when the tab becomes the page.
    <div className="flex min-h-0 grow flex-col overflow-hidden" aria-busy="true">
      <div className="h-9 shrink-0" />
      <div className={`${pageColumnClass(false)} pt-12`}>
        <h1
          ref={heading}
          className="my-2 animate-in py-2 text-[1.75rem] leading-tight font-medium tracking-[-0.05rem] text-gray-950 duration-300 fade-in motion-reduce:animate-none"
        >
          {writing.title}
        </h1>
        <WorkStatus label="Writing" className="mb-3" />
        <div className="flex flex-col gap-3" aria-hidden>
          {LINES.map((width, index) => (
            <div
              key={index}
              className={`h-3 ${width} animate-skeleton rounded bg-gray-950/6`}
              style={{ animationDelay: `${150 + index * 90}ms, ${350 + index * 90}ms` }}
            />
          ))}
        </div>
      </div>
    </div>
  );
}

export function WritingTabTitle({ path }: { path: string }) {
  const writing = useWriting(path);
  return <span className="truncate">{writing?.title ?? "Writing"}</span>;
}

// Editors that show a page an agent wrote moments ago reveal its text, once. An editor made at
// that moment already does (the extension's first state); this is for one whose text arrives
// after it, and it runs before the browser paints, so the text is not shown whole first. While
// the reveal runs, the agent's caret travels with it.
export function RevealOverlay({ editor, docId, tabId }: EditorOverlayProps) {
  const requested = useSyncExternalStore(
    subscribe,
    () => revealRequested(docId),
    () => false,
  );
  // A reveal that started with the editor is under way already: the caret joins it.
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
  // gives way, and the new one is written in where it was. Until then the caret waits.
  const armed = useSyncExternalStore(
    subscribe,
    () => editArmed(docId),
    () => false,
  );
  useEffect(() => {
    if (!armed) return;
    const still = matchMedia("(prefers-reduced-motion: reduce)").matches;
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
      block?.scrollIntoView({ block: "nearest", behavior: "smooth" });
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

  // While the reveal runs, the page follows the writing down (unless it is scrolled by hand),
  // and when it is over the caret rests where the writing ended.
  const rest = useRef<number | null>(null);
  useEffect(() => {
    if (!run) return;
    rest.current = null;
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
        rest.current = run.ends.at(-1) ?? null;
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

  // The caret of the chat whose agent is at this page: at the word being written, at the end
  // of what it wrote until its turn is over, or at the top while it reads or is about to edit.
  const chatId = useSyncExternalStore(
    subscribe,
    () => pageChat(docId),
    () => null,
  );
  useEffect(() => {
    if (!chatId) return;
    return offerSpot(chatId, `page:${docId}:${tabId ?? ""}`, () => {
      const { view } = editor;
      if (editor.isDestroyed || !(view.dom instanceof HTMLElement)) return null;
      if (view.dom.offsetParent === null) return null;
      const at = (position: number, rank: number) => {
        const box = view.coordsAtPos(Math.min(position, editor.state.doc.content.size));
        return { x: box.right, y: box.top, height: Math.max(14, box.bottom - box.top), rank };
      };
      const writing = run ? revealPosition(run, Date.now()) : null;
      if (writing !== null) return at(writing, RANK.writing);
      if (!isPresent(chatId)) {
        rest.current = null;
        return null;
      }
      if (rest.current !== null) return at(rest.current, RANK.waiting);
      if (editArmed(docId)) return at(1, RANK.waiting);
      if (isReading(docId)) return at(1, RANK.reading);
      return null;
    });
  }, [chatId, docId, editor, run, tabId]);

  return null;
}
