// What an agent wrote in a body change: the passages of the new text that were not in the old one,
// found by a word-level diff of the two plain texts (the text thread anchors are taken from). Each
// becomes an edit thread, which the app draws in pencil until a person keeps or erases it.

export type TextRange = { start: number; end: number };

// At most this many passages per write; with more, the largest are kept.
export const MAX_EDIT_MARKS = 30;
// A passage longer than an anchor may quote is split.
export const MAX_MARK_QUOTE = 4000;
// The diff table's size limit (cells). Past it, everything between the common start and end of
// the two texts counts as written.
const MAX_CELLS = 4_000_000;

type Word = { start: number; end: number; text: string };

// Words, and punctuation on its own, so "Monday," → "Tuesday," marks the word and not the comma.
function wordsOf(text: string): Word[] {
  return [...text.matchAll(/[\p{L}\p{N}\p{M}_'’-]+|[^\s\p{L}\p{N}\p{M}_'’-]+/gu)].map((m) => ({
    start: m.index,
    end: m.index + m[0].length,
    text: m[0],
  }));
}

// For each word of `after`, whether it is new: not part of a longest common subsequence with
// `before`. The common start and end are trimmed first, so a small edit to a long text diffs
// only its middle.
export function insertedWords(before: readonly string[], after: readonly string[]): boolean[] {
  const flags = Array.from({ length: after.length }, () => false);
  let head = 0;
  while (head < before.length && head < after.length && before[head] === after[head]) head++;
  let tail = 0;
  while (
    tail < before.length - head &&
    tail < after.length - head &&
    before[before.length - 1 - tail] === after[after.length - 1 - tail]
  ) {
    tail++;
  }
  const a = before.slice(head, before.length - tail);
  const b = after.slice(head, after.length - tail);
  const n = a.length;
  const m = b.length;
  if (m === 0) return flags;
  if (n === 0 || n * m > MAX_CELLS) {
    for (let j = 0; j < m; j++) flags[head + j] = true;
    return slide(after, flags);
  }
  // lcs[i * (m + 1) + j]: the longest common subsequence of a[i..] and b[j..]. Its values are at
  // most min(n, m), which the size limit keeps far below 2^16.
  const width = m + 1;
  const lcs = new Uint16Array((n + 1) * width);
  for (let i = n - 1; i >= 0; i--) {
    for (let j = m - 1; j >= 0; j--) {
      lcs[i * width + j] =
        a[i] === b[j]
          ? lcs[(i + 1) * width + j + 1]! + 1
          : Math.max(lcs[(i + 1) * width + j]!, lcs[i * width + j + 1]!);
    }
  }
  let i = 0;
  let j = 0;
  while (j < m) {
    if (i < n && a[i] === b[j]) {
      i++;
      j++;
    } else if (i < n && lcs[(i + 1) * width + j]! >= lcs[i * width + j + 1]!) {
      i++;
    } else {
      flags[head + j] = true;
      j++;
    }
  }
  return slide(after, flags);
}

const PUNCTUATION = /^[^\p{L}\p{N}\p{M}]+$/u;

// Which of two equal tokens is the new one is a guess; for punctuation the later one reads right.
// "Monday." + " Ask first." first diffs as ". Ask first" new (the old period matched the new
// one at the end); sliding the run right by one gives "Ask first." with the old period kept.
function slide(after: readonly string[], flags: boolean[]): boolean[] {
  for (let start = 0; start < flags.length; start++) {
    if (!flags[start]) continue;
    let end = start;
    while (end < flags.length && flags[end]) end++;
    while (end < flags.length && after[start] === after[end] && PUNCTUATION.test(after[start]!)) {
      flags[start++] = false;
      flags[end++] = true;
      while (end < flags.length && flags[end]) end++;
    }
    start = end;
  }
  return flags;
}

// Splits a passage longer than `max` at the last space that fits.
function split(text: string, range: TextRange, max: number): TextRange[] {
  const out: TextRange[] = [];
  let { start } = range;
  while (range.end - start > max) {
    const cut = text.lastIndexOf(" ", start + max);
    const end = cut > start ? cut : start + max;
    out.push({ start, end });
    start = end;
    while (start < range.end && /\s/.test(text[start]!)) start++;
  }
  if (start < range.end) out.push({ start, end: range.end });
  return out;
}

// The passages of `after` that are not in `before`, in order: runs of new words separated only by
// spaces or nothing (never by a line break, so a passage stays within one paragraph), without runs of only
// punctuation, each at most `MAX_MARK_QUOTE` long, at most `MAX_EDIT_MARKS` of them.
export function insertedPassages(before: string, after: string): TextRange[] {
  const words = wordsOf(after);
  const flags = insertedWords(
    wordsOf(before).map((w) => w.text),
    words.map((w) => w.text),
  );
  const runs: TextRange[] = [];
  let run: TextRange | null = null;
  words.forEach((word, index) => {
    if (!flags[index]) {
      run = null;
      return;
    }
    if (run && !after.slice(run.end, word.start).includes("\n")) run.end = word.end;
    else runs.push((run = { start: word.start, end: word.end }));
  });
  const passages = runs
    .filter((r) => /[\p{L}\p{N}]/u.test(after.slice(r.start, r.end)))
    .flatMap((r) => split(after, r, MAX_MARK_QUOTE));
  if (passages.length <= MAX_EDIT_MARKS) return passages;
  return passages
    .map((r, index) => ({ r, index }))
    .sort((x, y) => y.r.end - y.r.start - (x.r.end - x.r.start) || x.index - y.index)
    .slice(0, MAX_EDIT_MARKS)
    .sort((x, y) => x.index - y.index)
    .map(({ r }) => r);
}
