import { existsSync, readFileSync, rmSync } from "node:fs";

import { $ } from "bun";

// How far one channel may be off, and how many pixels may be further off than that.
const NEAR = 40;
const FEW = 25;

type Bitmap = { width: number; height: number; at: (x: number, y: number) => number[] };

async function bitmap(png: string): Promise<Bitmap> {
  const file = `${png}.bmp`;
  await $`sips -s format bmp ${png} --out ${file}`.quiet();
  const data = readFileSync(file);
  rmSync(file);
  const [start, width, tall] = [data.readUInt32LE(10), data.readInt32LE(18), data.readInt32LE(22)];
  const bytes = data.readUInt16LE(28) / 8;
  const row = Math.ceil((width * bytes) / 4) * 4;
  const height = Math.abs(tall);
  return {
    width,
    height,
    // A BMP begins with its last row, unless its height is negative.
    at: (x, y) => {
      const from = start + (tall > 0 ? height - 1 - y : y) * row + x * bytes;
      return [data[from]!, data[from + 1]!, data[from + 2]!];
    },
  };
}

// What is wrong with a picture, or null when it is the one that was kept.
export async function differing(taken: string, kept: string): Promise<string | null> {
  if (!existsSync(kept)) return `there is none to compare with: ${kept}`;
  const [a, b] = [await bitmap(taken), await bitmap(kept)];
  if (a.width !== b.width || a.height !== b.height)
    return `${a.width} x ${a.height}, not ${b.width} x ${b.height}`;
  let [count, left, top, right, bottom] = [0, a.width, a.height, 0, 0];
  for (let y = 0; y < a.height; y++)
    for (let x = 0; x < a.width; x++) {
      const other = b.at(x, y);
      if (a.at(x, y).every((value, i) => Math.abs(value - other[i]!) <= NEAR)) continue;
      count++;
      [left, right] = [Math.min(left, x), Math.max(right, x)];
      [top, bottom] = [Math.min(top, y), Math.max(bottom, y)];
    }
  if (count <= FEW) return null;
  return `${count} pixels differ, in ${left},${top} to ${right},${bottom}: compare ${taken} with ${kept}`;
}
