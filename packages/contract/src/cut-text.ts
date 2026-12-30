// What belongs to the character before it: marks and variation selectors, the vowels and finals of a
// Hangul syllable, skin tones, the letters of a flag's region, and the joiner of a family.
const CONTINUES = /^[\p{M}\u200d\u1160-\u11ff\u{1f3fb}-\u{1f3ff}\u{e0020}-\u{e007f}]/u;
// The sign that joins an Indian script's consonants, and what it joins.
const LINKER = /[\u094d\u09cd\u0acd\u0b4d\u0c4d\u0d4d]\u200d?$/;
const REGIONAL = /[\u{1f1e6}-\u{1f1ff}]+$/u;

function isInside(text: string, at: number): boolean {
  if (/^[\udc00-\udfff]/.test(text[at]!) && /[\ud800-\udbff]/.test(text[at - 1]!)) return true;
  const after = String.fromCodePoint(text.codePointAt(at)!);
  if (CONTINUES.test(after) || text[at - 1] === "\u200d") return true;
  if (/^\p{L}/u.test(after) && LINKER.test(text.slice(0, at))) return true;
  if (!REGIONAL.test(after)) return false;
  // Flags are pairs, counted from the first letter in the run.
  const run = REGIONAL.exec(text.slice(0, at))?.[0].length ?? 0;
  return (run / 2) % 2 === 1;
}

// The start of `text`, at most `max` UTF-16 units, never ending inside what is read as one character.
// By rule and not with `Intl.Segmenter`, which the phone's engine lacks: a file name made of a title
// must be the same on every device.
export function cutText(text: string, max: number): string {
  if (text.length <= max) return text;
  let at = max;
  while (at > 0 && isInside(text, at)) at--;
  if (at > 0) return text.slice(0, at);
  // One character longer than there is room for.
  return text.slice(0, max).replace(/[\ud800-\udbff]$/, "");
}
