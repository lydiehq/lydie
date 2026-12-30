import type { EditorLink } from "../../src/editor/protocol.ts";

const LINKS = 'a[data-type="wiki-link"], a[href], [data-type="embed"]';

function linkOf(element: Element): EditorLink {
  const type = element.getAttribute("data-type");
  if (type !== "wiki-link" && type !== "embed") {
    return { kind: "href", href: element.getAttribute("href") ?? "" };
  }
  return {
    kind: type === "embed" ? "embed" : "wiki",
    target: element.getAttribute("data-target") ?? "",
    heading: element.getAttribute("data-heading"),
    blockId: element.getAttribute("data-block-id"),
  };
}

// A tap on a link goes to the app, also while editing (a link's text is reached by tapping beside
// it). Captured before the editor and the browser: neither moves the caret, opens the keyboard nor
// follows the link.
export function watchLinks(root: HTMLElement, onOpen: (link: EditorLink) => void): () => void {
  const linkAt = (event: Event) =>
    event.target instanceof Element ? event.target.closest(LINKS) : null;
  const hold = (event: Event) => {
    if (!linkAt(event)) return;
    event.preventDefault();
    event.stopPropagation();
  };
  const open = (event: Event) => {
    const element = linkAt(event);
    if (!element) return;
    event.preventDefault();
    event.stopPropagation();
    onOpen(linkOf(element));
  };
  root.addEventListener("mousedown", hold, true);
  root.addEventListener("click", open, true);
  root.addEventListener("auxclick", hold, true);
  return () => {
    root.removeEventListener("mousedown", hold, true);
    root.removeEventListener("click", open, true);
    root.removeEventListener("auxclick", hold, true);
  };
}
