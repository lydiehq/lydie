// When a touch on something that scrolls, opens a menu and can be moved is which of the three.

// Held this long, a finger that moves takes what is under it. Held still for longer, the system opens
// its menu; moved sooner, it scrolls.
const HOLD_MS = 250;
const STILL = 8;
// Less than the system needs to begin a scroll, which then could not be stopped.
const TAKES = 3;

export function touchIs(heldMs: number, dx: number, dy: number): "waiting" | "scroll" | "drag" {
  const moved = Math.hypot(dx, dy);
  if (heldMs < HOLD_MS) return moved > STILL ? "scroll" : "waiting";
  return moved >= TAKES ? "drag" : "waiting";
}

// How hard a finger near an edge pulls what scrolls along: -1 at the start, 1 at the end, 0 between.
export function edgePull(at: number, size: number, edge: number): number {
  if (at < edge) return Math.max(-1, (at - edge) / edge);
  if (at > size - edge) return Math.min(1, (at - size + edge) / edge);
  return 0;
}
