// The one order of values: what view sorts, groups, rollups and formulas compare by.
import { foldText } from "@lydie/contract";

export type Key = number | string | readonly Key[];

// UTF-16 units in code point order: surrogates above the rest of the plane they follow.
const unit = (u: number) => (u >= 0xe000 ? u - 0x800 : u >= 0xd800 ? u + 0x2000 : u);

// Text by code point, as SQLite orders it (UTF-8 bytes); `<` on strings orders UTF-16 units.
export function compareText(a: string, b: string): number {
  const n = Math.min(a.length, b.length);
  for (let i = 0; i < n; i++) {
    const x = a.charCodeAt(i);
    const y = b.charCodeAt(i);
    if (x !== y) return unit(x) - unit(y);
  }
  return a.length - b.length;
}

// A key as views order it (`foldText`); formulas tell case and accents apart.
export function foldKey(k: Key): Key {
  if (typeof k === "number") return k;
  return typeof k === "string" ? foldText(k) : k.map(foldKey);
}

const kind = (k: Key) => (typeof k === "number" ? 0 : typeof k === "string" ? 1 : 2);

// A total order over keys: numbers, then text, then lists (SQLite puts numbers before text too).
export function compareKeys(a: Key, b: Key): number {
  // Not a - b: that is NaN for two infinities.
  if (typeof a === "number" && typeof b === "number") return a < b ? -1 : a > b ? 1 : 0;
  if (typeof a === "string" && typeof b === "string") return compareText(a, b);
  if (typeof a === "object" && typeof b === "object") {
    const n = Math.min(a.length, b.length);
    for (let i = 0; i < n; i++) {
      const c = compareKeys(a[i]!, b[i]!);
      if (c !== 0) return c;
    }
    return a.length - b.length;
  }
  return kind(a) - kind(b);
}
