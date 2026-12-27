// A page whose body shares the page's own scrolling (a collection's own page): the cover, icon,
// title and the body are one scrolling box, in both directions, and the body pins what should stay
// (`position: sticky`). The browser scrolls it, so nothing is resized or animated as the head goes.
//
// The doc view provides its scroll container only where it is laid out for that: it is a size
// container (`100cqw` / `100cqh` are the room it shows), and what it scrolls is as wide as its
// widest part. Elsewhere `useDocumentScroller()` is null and a body slot scrolls inside itself.
import { createContext, useContext } from "react";
import type { RefObject } from "react";

const DocumentScrollerContext = createContext<RefObject<HTMLElement | null> | null>(null);

export const DocumentScrollerProvider = DocumentScrollerContext.Provider;

export function useDocumentScroller(): RefObject<HTMLElement | null> | null {
  return useContext(DocumentScrollerContext);
}

// For a part of such a page that stays put while a wide body is scrolled sideways: as wide as the
// room there is.
export const DOCUMENT_PINNED_X = "sticky left-0 w-[100cqw]";
