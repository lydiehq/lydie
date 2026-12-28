// Comparing slices is native code. A loop over the characters is not, and takes tens of milliseconds for a
// long text where JavaScript is not compiled (iOS).
const STEP = 4096;

// How many characters two texts share at their start and, in what is left of them, at their end.
export function sharedEnds(a: string, b: string): { start: number; end: number } {
  const max = Math.min(a.length, b.length);
  const start = most(max, (from, to) => a.slice(from, to) === b.slice(from, to));
  const end = most(
    max - start,
    (from, to) =>
      a.slice(a.length - to, a.length - from) === b.slice(b.length - to, b.length - from),
  );
  return { start, end };
}

function most(max: number, isShared: (from: number, to: number) => boolean): number {
  let known = 0;
  while (known < max && isShared(known, Math.min(max, known + STEP)))
    known = Math.min(max, known + STEP);
  let differs = Math.min(max, known + STEP) + 1;
  if (known === max) return max;
  while (differs - known > 1) {
    const middle = (known + differs) >> 1;
    if (isShared(known, middle)) known = middle;
    else differs = middle;
  }
  return known;
}
