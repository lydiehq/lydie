// What a person takes for one character may be many code units: a caret is never inside one. The parts of
// Unicode's rule for grapheme clusters (UAX 29) that letters, emoji and Hangul need, without a segmenter, which
// not every engine has.
const EXTENDS = /^[\p{M}\p{Emoji_Modifier}\u200C\u200D\u{E0020}-\u{E007F}\uFF9E\uFF9F]/u;
const JOINS =
  /\p{Extended_Pictographic}[\p{Mn}\p{Me}\p{Emoji_Modifier}\u{E0020}-\u{E007F}]*\u200D$/u;
const PICTURE = /^\p{Extended_Pictographic}/u;
const FLAG_LETTERS = /\p{Regional_Indicator}+$/u;
const FLAG_LETTER = /^\p{Regional_Indicator}/u;

type Jamo = "L" | "V" | "T" | "LV" | "LVT" | null;

function jamo(code: number): Jamo {
  if ((code >= 0x1100 && code <= 0x115f) || (code >= 0xa960 && code <= 0xa97c)) return "L";
  if ((code >= 0x1160 && code <= 0x11a7) || (code >= 0xd7b0 && code <= 0xd7c6)) return "V";
  if ((code >= 0x11a8 && code <= 0x11ff) || (code >= 0xd7cb && code <= 0xd7fb)) return "T";
  if (code < 0xac00 || code > 0xd7a3) return null;
  return (code - 0xac00) % 28 === 0 ? "LV" : "LVT";
}

const HANGUL: Record<NonNullable<Jamo>, readonly Jamo[]> = {
  L: ["L", "V", "LV", "LVT"],
  V: ["V", "T"],
  LV: ["V", "T"],
  T: ["T"],
  LVT: ["T"],
};

// Characters are seldom longer; what is behind this many units is taken for another one.
const FAR = 64;

export function isInsideCharacter(text: string, at: number): boolean {
  if (at <= 0 || at >= text.length) return false;
  const [last, next] = [text.charCodeAt(at - 1), text.charCodeAt(at)];
  if (last < 0x300 && next < 0x300) return false;
  if (last >= 0xd800 && last <= 0xdbff && next >= 0xdc00 && next <= 0xdfff) return true;
  const after = text.slice(at, at + 2);
  const breaks = last === 0x0a || last === 0x0d || last === 0xfffc;
  if (EXTENDS.test(after)) return !breaks;
  const [left, right] = [jamo(last), jamo(next)];
  if (left && right) return HANGUL[left].includes(right);
  const before = text.slice(Math.max(0, at - FAR), at);
  if (PICTURE.test(after) && JOINS.test(before)) return true;
  // Two letters are a flag, counted from the first.
  return FLAG_LETTER.test(after) && ((FLAG_LETTERS.exec(before)?.[0].length ?? 0) / 2) % 2 === 1;
}

export function characterEnd(text: string, at: number): number {
  while (isInsideCharacter(text, at)) at++;
  return at;
}

export function characterStart(text: string, at: number): number {
  while (isInsideCharacter(text, at)) at--;
  return at;
}
