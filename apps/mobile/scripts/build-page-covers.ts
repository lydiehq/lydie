// Writes the covers' colours and gradients as the native views take them, from the web's tables:
// hex instead of oklch and Tailwind's names, and stops close enough together that blending them in
// sRGB looks like the web's blend in oklab. page-cover.test.ts fails until it is run after a change.
import { COVER_COLORS, COVER_GRADIENTS } from "../../../packages/plugin-api/src/cover-fills";

const TABLE = new URL("../src/core/page-cover-fills.json", import.meta.url);
const STEPS = 10;

// Oklab, and alpha.
type Lab = [l: number, a: number, b: number, alpha: number];

function parseColor(text: string): Lab {
  const [, l, unit, c, h, alpha = "1"] =
    /^oklch\(([\d.]+)(%?) ([\d.]+) ([\d.]+)(?: \/ ([\d.]+))?\)$/.exec(text) ?? [];
  if (!l) throw new Error(`Not a colour this reads: ${text}`);
  const hue = (Number(h) * Math.PI) / 180;
  return [
    Number(l) / (unit ? 100 : 1),
    Number(c) * Math.cos(hue),
    Number(c) * Math.sin(hue),
    Number(alpha),
  ];
}

function hex([l, a, b, alpha]: Lab): string {
  const long = (l + 0.3963377774 * a + 0.2158037573 * b) ** 3;
  const medium = (l - 0.1055613458 * a - 0.0638541728 * b) ** 3;
  const short = (l - 0.0894841775 * a - 1.291485548 * b) ** 3;
  const channels = [
    4.0767416621 * long - 3.3077115913 * medium + 0.2309699292 * short,
    -1.2684380046 * long + 2.6097574011 * medium - 0.3413193965 * short,
    -0.0041960863 * long - 0.7034186147 * medium + 1.707614701 * short,
  ].map((c) => (c <= 0.0031308 ? 12.92 * c : 1.055 * c ** (1 / 2.4) - 0.055));
  return `#${[...channels, ...(alpha < 1 ? [alpha] : [])]
    .map((c) =>
      Math.round(Math.max(0, Math.min(1, c)) * 255)
        .toString(16)
        .padStart(2, "0"),
    )
    .join("")}`;
}

const splitTop = (text: string) => text.split(/,\s*(?![^(]*\))/);

function nativeGradient(css: string): string {
  const [, kind, inside] = /^(linear|radial)-gradient\((.*)\)$/.exec(css) ?? [];
  if (!kind || !inside) throw new Error(`Not a gradient this reads: ${css}`);
  const parts = splitTop(inside);
  const shape = /^(oklch|transparent)/.test(parts[0]!)
    ? null
    : parts.shift()!.replace(/ in oklab$/, "");
  const stops = parts.map((part, i) => {
    const [, color, at] = /^(.*?)(?: ([\d.]+)%)?$/.exec(part)!;
    const position = at ? Number(at) : (i / (parts.length - 1)) * 100;
    return { color: color!, position };
  });
  const colors = stops.map(({ color }, i): Lab => {
    if (color !== "transparent") return parseColor(color);
    // Blends are premultiplied on the web: fading out keeps the neighbour's colour.
    const [l, a, b] = parseColor(stops[i - 1]!.color);
    return [l, a, b, 0];
  });
  const positions = new Set(stops.map((stop) => stop.position));
  for (let i = 0; i <= STEPS; i++) positions.add((i / STEPS) * 100);
  const sampled = [...positions]
    .sort((x, y) => x - y)
    .map((position) => {
      const next = Math.max(
        1,
        stops.findIndex((stop) => stop.position >= position),
      );
      const [from, to] = [stops[next - 1]!, stops[next]!];
      const t = (position - from.position) / (to.position - from.position);
      const mixed = colors[next - 1]!.map((v, i) => v + (colors[next]![i]! - v) * t) as Lab;
      return `${hex(mixed)} ${position}%`;
    });
  return `${kind}-gradient(${[...(shape ? [shape] : []), ...sampled].join(", ")})`;
}

export async function buildPageCovers() {
  const theme = await Bun.file(
    Bun.resolveSync(
      "tailwindcss/theme.css",
      Bun.fileURLToPath(new URL("../../../packages/ui", import.meta.url)),
    ),
  ).text();
  const classColor = (name: string) => {
    const literal = /^bg-\[(.*)\]$/.exec(name)?.[1]?.replaceAll("_", " ");
    const shade = name.replace(/^bg-/, "--color-");
    const color = literal ?? new RegExp(`${shade}: (.*);`).exec(theme)?.[1];
    if (!color) throw new Error(`Tailwind has no ${name}`);
    return hex(parseColor(color));
  };
  return {
    colors: Object.fromEntries(
      Object.entries(COVER_COLORS).map(([name, value]) => [name, classColor(value)]),
    ),
    gradients: Object.fromEntries(
      Object.entries(COVER_GRADIENTS).map(([name, { color, image }]) => [
        name,
        {
          color: hex(parseColor(color)),
          image: image
            .split(/, (?=(?:linear|radial)-gradient)/)
            .map(nativeGradient)
            .join(", "),
        },
      ]),
    ),
  };
}

if (import.meta.main)
  await Bun.write(TABLE, `${JSON.stringify(await buildPageCovers(), null, 2)}\n`);
