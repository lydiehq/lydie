import { diff } from "@lydie/plugin-api/editor";

export type Piece = { kind: "same" | "added" | "removed"; text: string };
// A stretch of lines around what changed; `skipped`: unchanged lines left out before it.
export type Change = { skipped: number; pieces: Piece[] };

// Unchanged lines shown on each side of a change.
const CONTEXT = 2;

const linesOf = (markdown: string) => markdown.replaceAll("\r\n", "\n").trimEnd().split("\n");
const isBlank = (lines: readonly string[]) => lines.every((line) => !line.trim());

// Word by word, as a paragraph is one line; two texts with little in common, one after the other.
function wordsOf(from: string, to: string): Piece[] {
  const a = from.split(/(\s+)/).filter(Boolean);
  const b = to.split(/(\s+)/).filter(Boolean);
  const pieces: Piece[] = [];
  let at = 0;
  let kept = 0;
  const add = (kind: Piece["kind"], words: string[]) => {
    if (words.length > 0) pieces.push({ kind, text: words.join("") });
  };
  for (const hunk of diff(a, b)) {
    const same = a.slice(at, hunk.aStart);
    kept += same.filter((word) => word.trim()).length;
    add("same", same);
    add("removed", a.slice(hunk.aStart, hunk.aEnd));
    add("added", b.slice(hunk.bStart, hunk.bEnd));
    at = hunk.aEnd;
  }
  const rest = a.slice(at);
  kept += rest.filter((word) => word.trim()).length;
  add("same", rest);
  const words = Math.max(a.length, b.length) / 2;
  if (from && to && kept < words * 0.3) {
    return [
      { kind: "removed", text: `${from}\n` },
      { kind: "added", text: to },
    ];
  }
  return pieces;
}

// What was removed from a version and added to it since, up to `now`. Empty: they read the same.
export function changesSince(version: string, now: string): Change[] {
  const a = linesOf(version);
  const b = linesOf(now);
  const changes: Change[] = [];
  let shown = 0;
  const hunks = diff(a, b).filter(
    (h) => !isBlank(a.slice(h.aStart, h.aEnd)) || !isBlank(b.slice(h.bStart, h.bEnd)),
  );
  for (const [i, hunk] of hunks.entries()) {
    const from = Math.max(shown, hunk.aStart - CONTEXT);
    const to = Math.min(hunks[i + 1]?.aStart ?? a.length, hunk.aEnd + CONTEXT);
    const text = (lines: string[], end: string) => lines.map((line) => line + end).join("");
    const before = text(a.slice(from, hunk.aStart), "\n");
    const after = text(a.slice(hunk.aEnd, to), "\n");
    const pieces: Piece[] = [
      ...(before ? [{ kind: "same" as const, text: before }] : []),
      ...wordsOf(
        a.slice(hunk.aStart, hunk.aEnd).join("\n"),
        b.slice(hunk.bStart, hunk.bEnd).join("\n"),
      ),
      ...(after ? [{ kind: "same" as const, text: `\n${after}` }] : []),
    ];
    const last = changes.at(-1);
    if (last && from === shown) last.pieces.push({ kind: "same", text: "\n" }, ...pieces);
    else changes.push({ skipped: from - shown, pieces });
    shown = to;
  }
  return changes;
}
