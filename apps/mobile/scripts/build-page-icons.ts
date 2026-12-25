// Writes the font Lydie's own page icons are drawn with, from the web's artwork, and the names of
// its glyphs in order. Run it after the artwork in packages/ui changes; page-icon.test.ts fails
// until then. It reads those files by path: the app itself may not depend on @lydie/ui (DOM code).
import {
  DOODLE_VIEW_BOX,
  doodlePaths,
  DOODLES,
  doodleStrokeWidth,
} from "../../../packages/ui/src/identity/doodles";
import { buildFont, FIRST_CODE, UNITS } from "./page-icons/font";
import { contoursOf, joined, mapContour, strokeOutline } from "./page-icons/outline";
import type { Contour, Point } from "./page-icons/outline";

const MINGCUTE = new URL("../../../packages/ui/src/icon-sets/mingcute/", import.meta.url);
const FONT = new URL("../assets/page-icons.otf", import.meta.url);
const GLYPHS = new URL("../src/core/page-icon-glyphs.json", import.meta.url);

// A doodle's pen is relatively thicker when small, so each has a glyph for a list and one for a
// page's head.
const DOODLE_SIZES = [20, 40];

// From a square box (y down) to the font's (y up).
const toFont =
  (left: number, top: number, side: number) =>
  ([x, y]: Point): Point => [((x - left) / side) * UNITS, UNITS - ((y - top) / side) * UNITS];

function doodleGlyph(doodle: (typeof DOODLES)[number], size: number): Contour[] {
  const { paths, transform } = doodlePaths(doodle);
  const [tilt, scale] = /^translate\(50 50\) rotate\((.+)\) scale\((.+)\) translate\(-50 -50\)$/
    .exec(transform)!
    .slice(1)
    .map(Number) as [number, number];
  const [cos, sin] = [Math.cos((tilt * Math.PI) / 180), Math.sin((tilt * Math.PI) / 180)];
  const placed = ([x, y]: Point): Point => [
    50 + scale * ((x - 50) * cos - (y - 50) * sin),
    50 + scale * ((x - 50) * sin + (y - 50) * cos),
  ];
  const [left, top, side] = DOODLE_VIEW_BOX.split(" ").map(Number) as [number, number, number];
  const move = toFont(left, top, side);
  const strokes = paths
    .flatMap(contoursOf)
    .map(({ start, segments }) =>
      strokeOutline([start, ...segments.map((s) => s[s.length - 1]!)], doodleStrokeWidth(size)),
    );
  return joined(strokes).map((contour) => mapContour(contour, (p) => move(placed(p))));
}

function setGlyph(name: string, body: string): Contour[] {
  // The set's build keeps plain filled paths only; anything else would be drawn wrong here.
  if (body.replace(/<path d="[^"]*"\/>/g, "")) throw new Error(`"${name}" is not plain paths`);
  return [...body.matchAll(/ d="([^"]*)"/g)].flatMap(([, d]) =>
    contoursOf(d!).map((contour) => mapContour(contour, toFont(0, 0, 24))),
  );
}

export async function buildPageIcons(): Promise<{
  font: Uint8Array<ArrayBuffer>;
  glyphs: { firstCode: number; doodleSizes: number[]; doodles: string; mingcute: string };
}> {
  const read = (file: string) => Bun.file(new URL(file, MINGCUTE)).json();
  const categories = (await read("names.json")) as [string, string[]][];
  const icons = categories.flatMap(([, names]) => names);
  const drawings: Record<string, string> = {};
  const shards = [...new Bun.Glob("shard-*.json").scanSync(Bun.fileURLToPath(MINGCUTE))];
  for (const shard of shards) Object.assign(drawings, await read(shard));

  const outlines = [
    ...DOODLES.flatMap((doodle) => DOODLE_SIZES.map((size) => doodleGlyph(doodle, size))),
    ...icons.map((name) => setGlyph(name, drawings[name]!)),
  ];
  return {
    font: buildFont(
      {
        name: "LydiePageIcons",
        copyright: "Icons from MingCute (Apache-2.0); doodles by Lydie (MIT)",
        license: "Apache License 2.0 (MingCute icons), MIT (Lydie's doodles)",
        licenseUrl: "https://www.apache.org/licenses/LICENSE-2.0",
      },
      outlines,
    ),
    glyphs: {
      firstCode: FIRST_CODE,
      doodleSizes: DOODLE_SIZES,
      doodles: DOODLES.map((d) => d.id).join(" "),
      mingcute: icons.join(" "),
    },
  };
}

if (import.meta.main) {
  const { font, glyphs } = await buildPageIcons();
  await Bun.write(FONT, font);
  await Bun.write(GLYPHS, `${JSON.stringify(glyphs, null, 2)}\n`);
  console.log(`${Math.round(font.byteLength / 1024)} KB`);
}
