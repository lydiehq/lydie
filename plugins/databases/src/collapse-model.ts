// When a collection's own page folds its head away (`useDocumentHead`), from what its views'
// scrollers do. Pure: `CollectionPage.tsx` feeds it scroll, wheel and touch events.
//
// - Fold when a view is scrolled down past COLLAPSE_AT. Only a scroller whose last position is
//   known counts (a scroller that just mounted, or restores where it was, has none), and only a
//   vertical move down: horizontal scrolling and the clamp that follows a resize change nothing.
// - Unfold when the views are pulled back past their top: a scroller that has rested at its top
//   for TOP_SETTLE_MS (or none that can scroll) taking another PULL_TO_EXPAND px of upward wheel
//   or touch. Reaching the top does not, nor the rest of the flick that got there (a wheel's
//   momentum), so the first page shows before the head comes back.
// - Neither for SETTLE_MS after a change: the views' box grows or shrinks meanwhile, and what
//   that does to their scrolling is not the person's doing.
export const COLLAPSE_AT = 12;
export const PULL_TO_EXPAND = 40;
export const SETTLE_MS = 320;
export const TOP_SETTLE_MS = 250;

export type CollapseState = {
  collapsed: boolean;
  // Upward travel past the top since the last move down, in px.
  pull: number;
  // No change before this time (ms, the caller's clock).
  quietUntil: number;
};

export function initialCollapse(collapsed: boolean): CollapseState {
  return { collapsed, pull: 0, quietUntil: 0 };
}

// The head changed (by this model or from outside: a button, "Edit description").
export function changed(state: CollapseState, collapsed: boolean, now: number): CollapseState {
  if (state.collapsed === collapsed) return state;
  return { collapsed, pull: 0, quietUntil: now + SETTLE_MS };
}

// A scroll event from a scroller inside the views. `previousTop` is the scroller's scrollTop at
// its last event, undefined when unknown.
export function scrolled(
  state: CollapseState,
  previousTop: number | undefined,
  top: number,
  now: number,
): CollapseState {
  if (previousTop === undefined || top === previousTop) return state;
  const down = top > previousTop;
  const reset = down && state.pull !== 0 ? { ...state, pull: 0 } : state;
  if (state.collapsed || !down || now < state.quietUntil || top < COLLAPSE_AT) return reset;
  return changed(reset, true, now);
}

// Upward wheel or touch travel (`up`, px; negative: downward). `topSince`: since when the
// scroller under it has been at its top (-Infinity when nothing there scrolls, or it has been
// there since before anyone looked); null when it is not at its top.
export function pulled(
  state: CollapseState,
  up: number,
  topSince: number | null,
  now: number,
): CollapseState {
  if (!state.collapsed) return state.pull === 0 ? state : { ...state, pull: 0 };
  if (up <= 0 || topSince === null) return state.pull === 0 ? state : { ...state, pull: 0 };
  if (now < state.quietUntil || now - topSince < TOP_SETTLE_MS) return state;
  const pull = state.pull + up;
  return pull >= PULL_TO_EXPAND ? changed(state, false, now) : { ...state, pull };
}
