import { expect, test } from "bun:test";

import { cutText } from "./cut-text.ts";

const FAMILY = "👨‍👩‍👧"; // 8 units
const THUMB = "👍🏽"; // 4 units
const FLAGS = "🇩🇰🇸🇪"; // 4 units each

test.each([
  ["short text is left alone", "abc", 5, "abc"],
  ["plain text", "abcdef", 3, "abc"],
  ["half an emoji", "ab😀", 3, "ab"],
  ["an accent written on its own", "cafe\u0301s", 4, "caf"],
  ["an accent that fits", "cafe\u0301s", 5, "cafe\u0301"],
  ["a family", `a${FAMILY}b`, 7, "a"],
  ["a family that fits", `a${FAMILY}b`, 9, `a${FAMILY}`],
  ["a skin tone", `a${THUMB}`, 3, "a"],
  ["the second of two flags", `a${FLAGS}`, 7, "a🇩🇰"],
  ["between two flags", `a${FLAGS}`, 5, "a🇩🇰"],
  ["a heart drawn as emoji", "a❤️", 2, "a"],
  ["a Hangul syllable in parts", "가\u1112\u1161\u11ab", 3, "가"],
  ["joined consonants", "नमस्ते", 4, "नम"],
  ["no room for the one character", FAMILY, 4, "👨\u200d"],
  ["nothing at all", "abc", 0, ""],
])("%s", (_, text, max, expected) => {
  expect(cutText(text, max)).toBe(expected);
});

// Where the runtime can segment, the rules agree with it.
test("agrees with Intl.Segmenter, over mixed text and every length", () => {
  const text = `Ünïcode café é ${FAMILY}${THUMB} ${FLAGS} 日本語 한국어 ❤️ x`;
  const ends = new Set([0]);
  for (const { index, segment } of new Intl.Segmenter("en").segment(text))
    ends.add(index + segment.length);
  for (let max = 1; max <= text.length; max++) {
    const last = Math.max(...[...ends].filter((end) => end <= max));
    expect([max, cutText(text, max).length]).toEqual([max, last]);
  }
});
