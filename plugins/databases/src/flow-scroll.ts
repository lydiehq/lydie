// A view embedded in a page is as tall as its pages and scrolls with the page around it, not
// inside a box of its own. It is still virtualised: what it renders follows the part of it that
// shows in the page's scroll container.

// The nearest ancestor that scrolls up and down.
export function scrollParent(el: HTMLElement): HTMLElement | null {
  for (let node = el.parentElement; node; node = node.parentElement) {
    const overflow = getComputedStyle(node).overflowY;
    if (overflow === "auto" || overflow === "scroll") return node;
  }
  return null;
}

// What shows of something whose top edge is at `top`, in a scroll container from `outerTop` and
// `outerHeight` tall: how much of it has scrolled away above, and the room from there down.
export function flowWindow(top: number, outerTop: number, outerHeight: number) {
  return {
    top: Math.max(0, outerTop - top),
    height: Math.max(0, outerHeight - Math.max(0, top - outerTop)),
  };
}

// The same for an element in its scroll container (the window when nothing around it scrolls).
export function shownOf(el: HTMLElement, outer: HTMLElement | null) {
  const box = el.getBoundingClientRect();
  if (!outer) return flowWindow(box.top, 0, window.innerHeight);
  return flowWindow(box.top, outer.getBoundingClientRect().top, outer.clientHeight);
}
