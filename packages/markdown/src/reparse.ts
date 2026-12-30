// The parse of a text from the parse of an earlier text of the same document: only what changed
// is parsed, and the other blocks are the earlier parse's own, moved to where they are now.
import type { Node } from "prosemirror-model";

import type { LinkRef } from "./extract";
import { splitFrontmatter } from "./frontmatter";
import type { Frontmatter } from "./frontmatter";
import {
  bodyLinksOf,
  cached,
  detectEol,
  parseAll,
  parseFragment,
  recentTexts,
  rememberParse,
  shiftSpan,
} from "./parse";
import type { Fallback, ParseResult, Span } from "./parse";

// A block of the earlier parse, moved by `by`, or a run of blocks parsed from the text at `at`.
export type Part = { block: number; by: number } | { run: ParseResult; at: number };

// Null when one of the earlier parse's fallbacks is in no block.
export function assemble(
  original: ParseResult,
  source: string,
  frontmatter: Frontmatter | null,
  bodyStart: number,
  parts: readonly Part[],
): ParseResult | null {
  const kids = original.body.children!;
  const byBlock = fallbacksByBlock(original);
  if (!byBlock) return null;
  const blocks: Node[] = [];
  const spans: Span[] = [];
  const fallbacks: Fallback[] = [];
  let links = linksByBlock(original) && ([] as LinkRef[]);
  const origLinks = links && linksByBlock(original)!;
  const moved = (l: LinkRef, by: number, block: number) =>
    links!.push({ ...l, from: l.from + by, to: l.to + by, block });
  for (const part of parts) {
    if ("run" in part) {
      const { run, at } = part;
      if (links && bodyLinksOf.get(run)!.some((l) => l.block < 0)) links = null;
      if (links) for (const l of bodyLinksOf.get(run)!) moved(l, at, blocks.length + l.block);
      run.doc.forEach((child) => blocks.push(child));
      for (const span of run.body.children ?? []) spans.push(shiftSpan(span, at));
      for (const f of run.fallbacks) fallbacks.push({ ...f, from: f.from + at, to: f.to + at });
      continue;
    }
    const { block, by } = part;
    if (links) for (const l of origLinks![block] ?? []) moved(l, by, blocks.length);
    blocks.push(original.doc.child(block));
    spans.push(shiftSpan(kids[block]!, by));
    for (const f of byBlock[block] ?? [])
      fallbacks.push(by ? { ...f, from: f.from + by, to: f.to + by } : f);
  }
  const result: ParseResult = {
    source,
    doc: original.doc.type.create(null, blocks),
    properties: frontmatter ? frontmatter.properties : null,
    frontmatter,
    body: { from: bodyStart, to: source.length, children: spans },
    eol: detectEol(source),
    fallbacks,
  };
  if (links) bodyLinksOf.set(result, links);
  return result;
}

// A parse's body links by top-level block; null when they are not known or one is in no block.
function linksByBlock(parse: ParseResult): LinkRef[][] | null {
  const links = bodyLinksOf.get(parse);
  if (!links) return null;
  const out: LinkRef[][] = [];
  for (const link of links) {
    if (link.block < 0) return null;
    (out[link.block] ??= []).push(link);
  }
  return out;
}

// The original's fallbacks by the top-level block they are in, in their order; null if one is
// in none.
function fallbacksByBlock(original: ParseResult): Fallback[][] | null {
  const kids = original.body.children!;
  const out: Fallback[][] = [];
  for (const f of original.fallbacks) {
    let lo = 0;
    let hi = kids.length - 1;
    while (lo <= hi) {
      const mid = (lo + hi) >> 1;
      if (kids[mid]!.from <= f.from) lo = mid + 1;
      else hi = mid - 1;
    }
    if (hi < 0 || f.to > kids[hi]!.to) return null;
    (out[hi] ??= []).push(f);
  }
  return out;
}

// How much two texts share at their start and, in what is left, at their end.
function shared(a: string, b: string): { start: number; end: number } {
  const max = Math.min(a.length, b.length);
  let start = 0;
  while (start < max && a.charCodeAt(start) === b.charCodeAt(start)) start++;
  let end = 0;
  while (end < max - start && a.charCodeAt(a.length - 1 - end) === b.charCodeAt(b.length - 1 - end))
    end++;
  return { start, end };
}

const isEol = (c: string | undefined) => c === "\n" || c === "\r";

// The parse of `source`, which differs from `previous.source` in one place: the blocks around the
// change are parsed, from the last block that ends before it to the first that starts after it,
// and the rest is `previous`'s. Null when that cannot be relied on.
//
// Why that run can be parsed alone is `verifyRegions`' reasoning (save.ts): the block before the
// change starts as it did, so parsing from it starts in the state the whole parse has there, and
// the block after the change, read as the same block, closes the run off from what follows. Both
// must read as they did. Link reference and footnote definitions are document-wide: any `]:`, in
// either text, and the whole text is parsed.
function respliced(previous: ParseResult, source: string): ParseResult | null {
  const old = previous.source;
  const kids = previous.body.children;
  const bodyStart = previous.body.from;
  if (!kids || old.includes("]:", bodyStart) || source.includes("]:", bodyStart)) return null;
  const { start, end } = shared(old, source);
  if (start < bodyStart) return null;
  const frontmatter = splitFrontmatter(source);
  if ((frontmatter ? frontmatter.to : source.startsWith("\uFEFF") ? 1 : 0) !== bodyStart)
    return null;

  // The line ending after `before` and the one before `after` are unchanged too.
  const n = kids.length;
  let before = -1;
  while (before + 1 < n && kids[before + 1]!.to < start) before++;
  let after = n;
  while (after - 1 > before && kids[after - 1]!.from > old.length - end) after--;
  const by = source.length - old.length;
  const from = before < 0 ? bodyStart : kids[before]!.from;
  const to = after === n ? source.length : kids[after]!.to + by;
  if (from > bodyStart && !isEol(source[from - 1])) return null;
  if (to < source.length && !isEol(source[to])) return null;

  const run = parseFragment(source.slice(from, to));
  const spans = run.body.children;
  if (!spans) return null;
  const same = (at: number, block: number) => {
    const span = spans[at];
    const was = kids[block]!;
    return (
      !!span &&
      span.from + from === was.from + (block === after ? by : 0) &&
      span.to - span.from === was.to - was.from &&
      run.doc.child(at).eq(previous.doc.child(block))
    );
  };
  if (before >= 0 && !same(0, before)) return null;
  if (after < n && !same(spans.length - 1, after)) return null;
  if (before >= 0 && after < n && spans.length < 2) return null;

  const parts: Part[] = [];
  for (let i = 0; i < before; i++) parts.push({ block: i, by: 0 });
  parts.push({ run, at: from });
  for (let i = after + 1; i < n; i++) parts.push({ block: i, by });
  return assemble(previous, source, frontmatter, bodyStart, parts);
}

// The parse of `source` from the parse of an earlier text of the same document.
export function reparse(previous: ParseResult, source: string): ParseResult {
  const hit = cached(source);
  if (hit) return hit;
  const result = respliced(previous, source);
  if (!result) return parseAll(source);
  rememberParse(result);
  return result;
}

// `source` parsed from the recent text it shares most with, if that is at least half of both:
// the text a document had before an edit made outside the editor (an agent's, a merge).
export function reparseFromRecent(source: string): ParseResult | null {
  let best: string | null = null;
  let most = 0;
  for (const text of recentTexts()) {
    if (Math.min(text.length, source.length) <= most) continue;
    const { start, end } = shared(text, source);
    if (start + end > most) {
      most = start + end;
      best = text;
    }
  }
  if (best === null || most * 2 < Math.max(best.length, source.length)) return null;
  const result = respliced(cached(best)!, source);
  if (result) rememberParse(result);
  return result;
}
