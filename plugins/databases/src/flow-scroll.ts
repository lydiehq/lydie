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

// How far a header `header` tall goes down with the page: until its table's last row is all that shows.
export const headerRoom = (table: number, header: number) => Math.max(0, table - 2 * header);

type ScrollTimelineClass = new (options: { source: Element }) => AnimationTimeline;

// Keeps a table's header at the top of the page around it while the table is on screen. The table
// scrolls sideways inside itself, and `position: sticky` sticks to that scroller, not to the page's.
// Where the browser has scroll timelines the header moves with the page's own scrolling; where not,
// at each call. Returns what to call when something scrolled or changed size.
export function pinHeader(header: HTMLElement, table: HTMLElement, outer: HTMLElement) {
  const Timeline = (globalThis as { ScrollTimeline?: ScrollTimelineClass }).ScrollTimeline;
  let animation: Animation | null = null;
  let last = "";
  return {
    update() {
      const { top, height } = table.getBoundingClientRect();
      const room = headerRoom(height, header.offsetHeight);
      const gone = outer.getBoundingClientRect().top - top;
      if (!Timeline) {
        header.style.transform = `translateY(${Math.min(room, Math.max(0, gone))}px)`;
        return;
      }
      const start = Math.round(outer.scrollTop - gone);
      const key = `${start} ${room}`;
      if (key === last) return;
      last = key;
      animation?.cancel();
      animation = room
        ? header.animate({ transform: ["translateY(0)", `translateY(${room}px)`] }, {
            fill: "both",
            timeline: new Timeline({ source: outer }),
            rangeStart: `${start}px`,
            rangeEnd: `${start + room}px`,
          } as KeyframeAnimationOptions)
        : null;
    },
    stop() {
      animation?.cancel();
      header.style.transform = "";
    },
  };
}
