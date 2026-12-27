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

// A toast is thrown away down or to a side: the web's numbers.
const THROW_DISTANCE = 45;
const THROW_SPEED = 0.11;
const TOAST_START = 6;

export type Way = "x" | "y";

// Which way a finger on a toast goes, once it goes anywhere.
export function wayOf(dx: number, dy: number): Way | null {
  if (Math.max(Math.abs(dx), Math.abs(dy)) < TOAST_START) return null;
  return Math.abs(dx) > Math.abs(dy) ? "x" : "y";
}

// Upwards it only gives a little.
export const toastAt = (way: Way, by: number): number =>
  way === "y" && by < 0 ? by / (1.5 + Math.abs(by) / 20) : by;

// Whether it goes, and to which side of its way: 1 right or down, -1 left. `speed` in points per ms.
export function throwsAway(way: Way, by: number, speed: number): 1 | -1 | null {
  const side = by < 0 ? -1 : 1;
  if (way === "y" && side < 0) return null;
  // Brought back at the end, it stays.
  if (speed * side < -THROW_SPEED) return null;
  const goes = Math.abs(by) >= THROW_DISTANCE || (by !== 0 && speed * side > THROW_SPEED);
  return goes ? side : null;
}
