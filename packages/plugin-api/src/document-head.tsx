// The head of a document view: what sits above the body (cover, icon, title, the "top" and
// "header" slots). A view whose body fills the tab (a collection's own page: its views scroll
// inside, the page does not) lets the body fold the head away, so the body gets the room: the
// collection folds it as its views are scrolled down and unfolds it when they are pulled back
// past the top.
//
// The doc view provides it only where the head can fold; elsewhere `useDocumentHead()` is null
// and a body slot lays itself out as before. The state is the view's (per tab, kept with the
// tab), not the slot's: the slot only asks.
import { createContext, useContext } from "react";

export type DocumentHead = {
  // The head is folded away; the view shows its body under the page's top bar.
  collapsed: boolean;
  setCollapsed: (collapsed: boolean) => void;
};

const DocumentHeadContext = createContext<DocumentHead | null>(null);

export const DocumentHeadProvider = DocumentHeadContext.Provider;

export function useDocumentHead(): DocumentHead | null {
  return useContext(DocumentHeadContext);
}

// How long the head takes to fold or unfold, in ms (ease-out). Whatever moves with it (the body's
// own part of the head, a title that takes its place) uses the same, so they move as one.
export const DOCUMENT_HEAD_TRANSITION_MS = 240;
export const DOCUMENT_HEAD_TRANSITION =
  "duration-240 ease-out motion-reduce:transition-none motion-reduce:duration-0";
