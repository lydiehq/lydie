// The two things that show an agent at work outside the chat: the tab a page gets while the
// agent is still writing it, and the reveal of its text when it lands in an editor.
import { docPath, pageColumnClass, useApp } from "@lydie/plugin-api";
import type { EditorOverlayProps, ViewProps } from "@lydie/plugin-api";
import { WorkStatus } from "@lydie/plugin-api/ui";
import { useEffect, useSyncExternalStore } from "react";

import { revealRequested, subscribe, writingKeyOf, writingOf } from "./follow.ts";
import { revealDecorations, revealKey } from "./reveal.ts";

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

  useEffect(() => {
    if (docId) app.navigateTab(tab.id, docPath(docId));
  }, [app, docId, tab.id]);

  if (!writing || writing.failed) {
    return (
      <div className={`${pageColumnClass(false)} pt-12 text-sm text-gray-500`}>
        {writing
          ? `“${writing.title}” was not written. The chat says what happened.`
          : "An agent was writing a page here. It is not being written any more."}
      </div>
    );
  }
  return (
    <div
      className={`${pageColumnClass(false)} animate-in pt-12 duration-500 ease-out fade-in slide-in-from-right-6 motion-reduce:animate-none`}
      aria-busy="true"
    >
      <h1 className="my-2 py-2 text-[1.75rem] leading-tight font-medium tracking-[-0.05rem] text-gray-950">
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
  );
}

export function WritingTabTitle({ path }: { path: string }) {
  const writing = useWriting(path);
  return <span className="truncate">{writing?.title ?? "Writing"}</span>;
}

// Editors that show a page an agent wrote moments ago reveal its text (once per editor).
const revealed = new WeakSet<object>();

export function RevealOverlay({ editor, docId }: EditorOverlayProps) {
  const requested = useSyncExternalStore(
    subscribe,
    () => revealRequested(docId),
    () => false,
  );

  useEffect(() => {
    if (!requested || revealed.has(editor)) return;
    let timer: ReturnType<typeof setTimeout> | null = null;
    const start = () => {
      if (revealed.has(editor) || editor.isDestroyed) return;
      // The body may arrive a moment after the editor does.
      if (!editor.state.doc.textContent.trim()) return;
      revealed.add(editor);
      editor.off("update", start);
      const { set, totalMs } = revealDecorations(editor.state.doc);
      editor.view.dispatch(editor.state.tr.setMeta(revealKey, set).setMeta("addToHistory", false));
      timer = setTimeout(() => {
        if (editor.isDestroyed) return;
        editor.view.dispatch(
          editor.state.tr.setMeta(revealKey, "stop").setMeta("addToHistory", false),
        );
      }, totalMs);
    };
    editor.on("update", start);
    start();
    return () => {
      editor.off("update", start);
      if (timer) clearTimeout(timer);
    };
  }, [editor, requested]);

  return null;
}
