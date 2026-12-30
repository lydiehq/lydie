import { expect, test } from "bun:test";

import { sharedEnds } from "./shared-ends.ts";
import { bodyVersion } from "./text.ts";

function slowly(a: string, b: string) {
  const max = Math.min(a.length, b.length);
  let start = 0;
  while (start < max && a[start] === b[start]) start++;
  let end = 0;
  while (end < max - start && a[a.length - 1 - end] === b[b.length - 1 - end]) end++;
  return { start, end };
}

// The version a text had before versions were taken up from an earlier text's: stored ones must stay right.
function hashed(text: string) {
  let h1 = 0xdeadbeef;
  let h2 = 0x41c6ce57;
  for (const unit of text.split("")) {
    h1 = Math.imul(h1 ^ unit.charCodeAt(0), 2654435761);
    h2 = Math.imul(h2 ^ unit.charCodeAt(0), 1597334677);
  }
  h1 = Math.imul(h1 ^ (h1 >>> 16), 2246822507) ^ Math.imul(h2 ^ (h2 >>> 13), 3266489909);
  h2 = Math.imul(h2 ^ (h2 >>> 16), 2246822507) ^ Math.imul(h1 ^ (h1 >>> 13), 3266489909);
  return `${text.length.toString(36)}-${(4294967296 * (2097151 & h2) + (h1 >>> 0)).toString(36)}`;
}

test("a text edited again and again has the version and the shared ends that every character says", () => {
  let seed = 5;
  const below = (n: number) => (seed = (seed * 48_271) % 2_147_483_647) % n;
  const texts = ["", "😀é漢".repeat(3_000), "word ".repeat(9_000)];
  for (let text of texts)
    for (let i = 0; i < 60; i++) {
      const from = below(text.length + 1);
      const gone = below(3) ? below(4) : below(9_000);
      const made = ["", "x", "word ", "\ud83d", "😀".repeat(below(3_000))][below(5)]!;
      const next = text.slice(0, from) + made + text.slice(from + gone);
      expect(sharedEnds(text, next)).toEqual(slowly(text, next));
      expect(bodyVersion(next)).toBe(hashed(next));
      // The text of an undo.
      expect(bodyVersion(text)).toBe(hashed(text));
      text = next;
    }
});
