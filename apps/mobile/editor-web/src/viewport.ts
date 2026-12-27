import { Extension, Plugin } from "@lydie/editor";
import type { Editor } from "@lydie/editor";

import type { EditorColorScheme, EditorInsets } from "../../src/editor/protocol.ts";

// Space kept between the caret and what covers the page.
const CARET_ROOM = 16;

// Read by ProseMirror each time it scrolls the caret into view, so it is changed in place.
const margin = { top: CARET_ROOM, right: 0, bottom: CARET_ROOM, left: 0 };

export const CaretRoom = Extension.create({
  name: "caretRoom",
  addProseMirrorPlugins: () => [
    new Plugin({ props: { scrollMargin: margin, scrollThreshold: margin } }),
  ],
});

let insets: EditorInsets = { top: 0, right: 0, bottom: 0, left: 0 };

// What is covered is measured from the WebView's edges, ProseMirror's margins from the visual
// viewport's, which the system may already have shortened by the keyboard.
function updateMargin() {
  const hidden = document.documentElement.clientHeight - (window.visualViewport?.height ?? 0);
  const keyboard = window.visualViewport ? Math.max(0, hidden) : 0;
  margin.top = insets.top + CARET_ROOM;
  margin.bottom = Math.max(0, insets.bottom - keyboard) + CARET_ROOM;
}

function keepCaretVisible(editor: Editor) {
  if (editor.isDestroyed || !editor.view.hasFocus()) return;
  editor.view.dispatch(editor.state.tr.scrollIntoView());
}

export function setInsets(editor: Editor, next: EditorInsets) {
  insets = next;
  const style = document.documentElement.style;
  for (const side of ["top", "right", "bottom", "left"] as const) {
    style.setProperty(`--inset-${side}`, `${String(next[side])}px`);
  }
  updateMargin();
  keepCaretVisible(editor);
}

// The keyboard opening or closing resizes the visual viewport only.
export function watchViewport(editor: Editor): () => void {
  const viewport = window.visualViewport;
  const update = () => {
    updateMargin();
    keepCaretVisible(editor);
  };
  viewport?.addEventListener("resize", update);
  return () => viewport?.removeEventListener("resize", update);
}

export function setAppearance(colorScheme: EditorColorScheme, fontScale: number) {
  const root = document.documentElement;
  root.classList.toggle("dark", colorScheme === "dark");
  root.style.setProperty("--font-scale", String(fontScale));
}
