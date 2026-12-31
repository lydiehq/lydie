// Which new file is a note that is gone, when another program changed the note and moved it, and
// neither an id nor the file itself says so: the one that still has most of its lines.

export type Note = { name: string; text: string };

// A line in more notes than this says little about any of them.
const COMMON = 20;

// Lines with a letter or digit: `---`, empty items and blank lines are in every note.
function linesOf(text: string): Map<string, number> {
  const out = new Map<string, number>();
  for (const raw of text.split(/\r?\n/)) {
    const line = raw.trim();
    if (/[\p{L}\p{N}]/u.test(line)) out.set(line, (out.get(line) ?? 0) + 1);
  }
  return out;
}

const count = (lines: Map<string, number>) => [...lines.values()].reduce((n, x) => n + x, 0);

function shared(a: Map<string, number>, b: Map<string, number>): number {
  let n = 0;
  for (const [line, times] of a) n += Math.min(times, b.get(line) ?? 0);
  return n;
}

// Pairs of indexes, surest first. Half of the lines are enough under the same file name; under
// another it takes three quarters, and three lines. Two equally good answers are none.
export function similarNotes(gone: readonly Note[], fresh: readonly Note[]): [number, number][] {
  if (!gone.length || !fresh.length) return [];
  const old = gone.map((note) => linesOf(note.text));
  const byLine = new Map<string, number[]>();
  for (const [i, lines] of old.entries()) {
    for (const line of lines.keys()) {
      const notes = byLine.get(line);
      if (notes) notes.push(i);
      else byLine.set(line, [i]);
    }
  }
  const found: { from: number; to: number; score: number }[] = [];
  for (const [to, note] of fresh.entries()) {
    const lines = linesOf(note.text);
    const candidates = new Set<number>();
    for (const line of lines.keys()) {
      const notes = byLine.get(line) ?? [];
      if (notes.length <= COMMON) for (const i of notes) candidates.add(i);
    }
    for (const from of candidates) {
      const n = shared(old[from]!, lines);
      const part = n / Math.max(count(old[from]!), count(lines));
      const named = gone[from]!.name === note.name;
      if (named ? part >= 0.5 : part >= 0.75 && n >= 3) {
        found.push({ from, to, score: part + (named ? 1 : 0) });
      }
    }
  }
  found.sort((a, b) => b.score - a.score);
  const out: [number, number][] = [];
  const done = { from: new Set<number>(), to: new Set<number>() };
  for (const { from, to, score } of found) {
    if (done.from.has(from) || done.to.has(to)) continue;
    const tied = found.some(
      (f) =>
        f.score === score &&
        (f.from === from) !== (f.to === to) &&
        !done.from.has(f.from) &&
        !done.to.has(f.to),
    );
    if (tied) continue;
    done.from.add(from);
    done.to.add(to);
    out.push([from, to]);
  }
  return out;
}
