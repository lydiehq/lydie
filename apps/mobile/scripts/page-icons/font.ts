// Writes an OpenType font with CFF outlines: one square glyph per drawing, from U+E000 up.
import type { Contour, Point } from "./outline";

export const FIRST_CODE = 0xe000;
export const UNITS = 1000;

const u8 = (...values: number[]) => values.map((v) => v & 0xff);
const u16 = (...values: number[]) => values.flatMap((v) => u8(v >> 8, v));
const u32 = (...values: number[]) => values.flatMap((v) => u16(v >>> 16, v));
const ascii = (text: string) => Array.from(text, (c) => c.charCodeAt(0));

// CFF's INDEX: a count, offsets and the items.
function index(items: readonly (readonly number[])[]): number[] {
  if (items.length === 0) return u16(0);
  const out = [...u16(items.length), 4];
  let offset = 1;
  out.push(...u32(offset));
  for (const item of items) out.push(...u32((offset += item.length)));
  for (const item of items) for (const byte of item) out.push(byte);
  return out;
}

function charNumber(v: number): number[] {
  if (v >= -107 && v <= 107) return [v + 139];
  if (v >= 108 && v <= 1131) return u8(((v - 108) >> 8) + 247, v - 108);
  if (v >= -1131 && v <= -108) return u8(((-v - 108) >> 8) + 251, -v - 108);
  return [28, ...u16(v)];
}

const LINE = 5;
const CURVE = 8;
const MOVE = 21;
const END = 14;
// Type 2 charstrings hold 48 values at most.
const STACK = 48;

function charString(contours: readonly Contour[]): number[] {
  const out: number[] = [];
  let [x, y] = [0, 0];
  let operator = 0;
  let values: number[] = [];
  const flush = () => {
    if (values.length > 0) out.push(...values.flatMap(charNumber), operator);
    values = [];
  };
  const draw = (next: number, points: readonly Point[]) => {
    if (next !== operator || values.length + points.length * 2 > STACK) flush();
    operator = next;
    for (const point of points) {
      const [px, py] = [Math.round(point[0]), Math.round(point[1])];
      values.push(px - x, py - y);
      [x, y] = [px, py];
    }
  };
  for (const { start, segments } of contours) {
    flush();
    draw(MOVE, [start]);
    flush();
    for (const segment of segments) {
      const end = segment[segment.length - 1]!;
      if (segment.length === 1 && Math.round(end[0]) === x && Math.round(end[1]) === y) continue;
      draw(segment.length === 1 ? LINE : CURVE, segment);
    }
  }
  flush();
  return [...out, END];
}

const FIRST_STRING = 391;

function cff(name: string, glyphs: readonly (readonly Contour[])[]): number[] {
  const dictOffset = (v: number) => [29, ...u32(v)];
  // Every glyph needs a name; the font's own is the first string.
  const strings = index([ascii(name), ...glyphs.map((_, i) => ascii(`i${i.toString(36)}`))]);
  const before = [...[1, 0, 4, 4], ...index([ascii(name)])];
  // defaultWidthX: no glyph has to say its width.
  const priv = [...dictOffset(UNITS), 20];
  const charset = [2, ...u16(FIRST_STRING + 1, glyphs.length - 1)];
  const chars = index([[END], ...glyphs.map(charString)]);
  const dict = (at: { charset: number; chars: number; priv: number }) => [
    ...[28, ...u16(FIRST_STRING), 2],
    ...[28, ...u16(FIRST_STRING), 3],
    ...[...charNumber(0), ...charNumber(0), ...charNumber(UNITS), ...charNumber(UNITS), 5],
    ...[...dictOffset(at.charset), 15],
    ...[...dictOffset(at.chars), 17],
    ...[...dictOffset(priv.length), ...dictOffset(at.priv), 18],
  ];
  const head = (at: Parameters<typeof dict>[0]) => [
    ...before,
    ...index([dict(at)]),
    ...strings,
    ...index([]),
  ];
  const start = head({ charset: 0, chars: 0, priv: 0 }).length;
  const at = {
    charset: start,
    chars: start + charset.length,
    priv: start + charset.length + chars.length,
  };
  return head(at).concat(charset, chars, priv);
}

function cmap(count: number): number[] {
  const table = [
    ...u16(4, 32, 0, 4, 4, 1, 0),
    ...u16(FIRST_CODE + count - 1, 0xffff, 0),
    ...u16(FIRST_CODE, 0xffff),
    ...u16(1 - FIRST_CODE, 1),
    ...u16(0, 0),
  ];
  return [...u16(0, 2), ...u16(0, 3), ...u32(20), ...u16(3, 1), ...u32(20), ...table];
}

function names(entries: Record<number, string>): number[] {
  const records: number[] = [];
  const text: number[] = [];
  const list = Object.entries(entries);
  for (const [id, value] of list) {
    const encoded = Array.from(value).flatMap((c) => u16(c.charCodeAt(0)));
    records.push(...u16(3, 1, 0x409, Number(id), encoded.length, text.length));
    text.push(...encoded);
  }
  return [...u16(0, list.length, 6 + list.length * 12), ...records, ...text];
}

function checksum(bytes: readonly number[]): number {
  let sum = 0;
  for (let i = 0; i < bytes.length; i += 4)
    sum =
      (sum +
        (bytes[i]! * 0x1000000 +
          ((bytes[i + 1] ?? 0) << 16) +
          ((bytes[i + 2] ?? 0) << 8) +
          (bytes[i + 3] ?? 0))) >>>
      0;
  return sum;
}

export type FontInfo = { name: string; copyright: string; license: string; licenseUrl: string };

// Drawings are in a box of `UNITS`, y up; the line box is the drawing's box.
export function buildFont(
  info: FontInfo,
  glyphs: readonly (readonly Contour[])[],
): Uint8Array<ArrayBuffer> {
  const last = FIRST_CODE + glyphs.length - 1;
  const count = glyphs.length + 1;
  const box = u16(0, 0, UNITS, UNITS);
  const tables: Record<string, number[]> = {
    "CFF ": cff(info.name, glyphs),
    "OS/2": [
      ...u16(4, UNITS, 400, 5, 0),
      ...u16(650, 600, 0, 75, 650, 600, 0, 350, 50, 300, 0),
      ...Array.from({ length: 10 }, () => 0),
      // Unicode range bit 60: the private use area.
      ...u32(0, 1 << 28, 0, 0),
      ...ascii("LYDI"),
      ...u16(0x40, FIRST_CODE, last, UNITS, 0, 0, UNITS, 0),
      ...u32(1, 0),
      ...u16(500, 700, 0, 32, 0),
    ],
    cmap: cmap(glyphs.length),
    head: [
      ...u32(0x10000, 0x10000, 0, 0x5f0f3cf5),
      ...u16(3, UNITS),
      ...u32(0, 0, 0, 0),
      ...box,
      ...u16(0, 8, 2, 0, 0),
    ],
    hhea: [
      ...u32(0x10000),
      ...u16(UNITS, 0, 0, UNITS, 0, 0, UNITS, 1, 0, 0, 0, 0, 0, 0, 0),
      ...u16(1),
    ],
    hmtx: [...u16(UNITS, 0), ...glyphs.flatMap(() => u16(0))],
    maxp: [...u32(0x5000), ...u16(count)],
    name: names({
      0: info.copyright,
      1: info.name,
      2: "Regular",
      3: info.name,
      4: info.name,
      5: "Version 1.000",
      6: info.name,
      13: info.license,
      14: info.licenseUrl,
    }),
    post: [...u32(0x30000, 0), ...u16(0, 0), ...u32(1, 0, 0, 0, 0)],
  };

  const tags = Object.keys(tables).sort((a, b) => (a < b ? -1 : 1));
  const range = 16 * 2 ** Math.floor(Math.log2(tags.length));
  const directory = [
    ...ascii("OTTO"),
    ...u16(tags.length, range, Math.log2(range / 16), tags.length * 16 - range),
  ];
  let offset = 12 + tags.length * 16;
  const body: number[] = [];
  let headAt = 0;
  for (const tag of tags) {
    const table = tables[tag]!;
    if (tag === "head") headAt = offset;
    directory.push(...ascii(tag), ...u32(checksum(table), offset, table.length));
    for (const byte of table) body.push(byte);
    while (body.length % 4) body.push(0);
    offset = 12 + tags.length * 16 + body.length;
  }
  const font = directory.concat(body);
  const bytes = Uint8Array.from(font);
  bytes.set(u32(0xb1b0afba - checksum(font)), headAt + 8);
  return bytes;
}
