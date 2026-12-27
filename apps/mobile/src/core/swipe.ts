// How a row follows a finger to show the buttons beside it. `x`: how far it is moved, right of its
// place above zero.

// The widths of the buttons left and right of the row.
export type Room = { left: number; right: number };

const START = 14;
const PAST_END = 0.15;
// A flick goes on for this long.
const TOSS_MS = 120;

// Further sideways than a scroll that is not quite straight.
export const startsSwipe = (dx: number, dy: number): boolean =>
  Math.abs(dx) > START && Math.abs(dx) > 2 * Math.abs(dy);

// Past the buttons it moves on, but heavily.
export function dragTo(from: number, dx: number, { left, right }: Room): number {
  const x = from + dx;
  if (x > left) return left + (x - left) * PAST_END;
  if (x < -right) return -right + (x + right) * PAST_END;
  return x;
}

// Where it comes to rest when the finger leaves: open on a side, or closed. `speed` in points per ms.
export function restsAt(x: number, speed: number, { left, right }: Room): number {
  const end = x + speed * TOSS_MS;
  // A flick back closes it, however far, and does not open the other side.
  if (left > 0 && x > 0 && end > left / 2) return left;
  if (right > 0 && x < 0 && end < -right / 2) return -right;
  return 0;
}
