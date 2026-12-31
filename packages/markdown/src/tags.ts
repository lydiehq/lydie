export const TAG = /(?:^|[\s(,;])#([\p{L}\p{N}_/-]+)/gu;
const TAG_HERE = /^#([\p{L}\p{N}_/-]+)/u;
const ESCAPED = "\0";

const unescaped = (source: string) =>
  source.replace(/\\([!-/:-@[-`{-~])/g, (_, mark) => (mark === "#" ? ESCAPED : mark));

// What is written `\#food` in a block, and how often.
export function escapedTags(source: string): Map<string, number> {
  const out = new Map<string, number>();
  if (!source.includes("\\#")) return out;
  for (const [, tag] of unescaped(source).matchAll(/\0([\p{L}\p{N}_/-]+)/gu))
    out.set(tag!, (out.get(tag!) ?? 0) + 1);
  return out;
}

// Which `#food` in a text to write `\#food`: all of them, or those a block had only escaped.
export type LiteralTags = "all" | ReadonlySet<string>;

export function literalTagsOf(source: string): LiteralTags | undefined {
  const escaped = escapedTags(source);
  if (escaped.size === 0) return undefined;
  for (const [, tag] of unescaped(source).matchAll(TAG)) escaped.delete(tag!);
  return new Set(escaped.keys());
}

// `before`: null at the start of a text, where a mark may have begun.
export function isLiteralTag(literal: LiteralTags, before: string | null, rest: string): boolean {
  if (before !== null && !/[\s(,;]/.test(before)) return false;
  const tag = TAG_HERE.exec(rest)?.[1];
  if (tag === undefined) return false;
  return literal === "all" ? /[^\p{N}]/u.test(tag) : literal.has(tag);
}
