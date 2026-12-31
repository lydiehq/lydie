import { Extension } from "@tiptap/core";
import { Plugin, TextSelection } from "@tiptap/pm/state";
import type { EditorView } from "@tiptap/pm/view";

// prosemirror-view's own, not declared.
type Observing = EditorView & {
  domObserver: { currentSelection: { eq(range: unknown): boolean }; flush(): void };
  domSelectionRange(): unknown;
};

// A browser moves the caret at once and tells of it with the next frame. A key that comes before that would act on
// what was selected: Tab or Return right after an arrow key replaced it.
function readCaret(view: EditorView) {
  const { domObserver } = view as Observing;
  // Cells and blocks are the editor's alone: the browser's selection does not say them.
  if (!(view.state.selection instanceof TextSelection) || view.composing) return;
  if (!domObserver.currentSelection.eq((view as Observing).domSelectionRange()))
    domObserver.flush();
}

export const CaretInStep = Extension.create({
  name: "caretInStep",
  addProseMirrorPlugins: () => [
    new Plugin({ props: { handleDOMEvents: { keydown: (view) => readCaret(view) } } }),
  ],
});
