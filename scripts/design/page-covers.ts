// Writes the covers' colours and gradients as the native views take them, from the web's tables:
// hex instead of oklch and Tailwind's names, and stops close enough together that blending them in
// sRGB looks like the web's blend in oklab. design.test.ts fails until it is run after a change.
import { COVER_COLORS, COVER_GRADIENTS } from "../../packages/plugin-api/src/cover-fills";
import { hex, parseColor, splitTop } from "./color.ts";
import type { Color } from "./color.ts";

const STEPS = 10;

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
  const colors = stops.map(({ color }, i): Color => {
    if (color !== "transparent") return parseColor(color);
    // Blends are premultiplied on the web: fading out keeps the neighbour's colour.
    return { ...parseColor(stops[i - 1]!.color), alpha: 0 };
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
      const between = (key: keyof Color) =>
        colors[next - 1]![key] + (colors[next]![key] - colors[next - 1]![key]) * t;
      const mixed = { l: between("l"), a: between("a"), b: between("b"), alpha: between("alpha") };
      return `${hex(mixed)} ${position}%`;
    });
  return `${kind}-gradient(${[...(shape ? [shape] : []), ...sampled].join(", ")})`;
}

export async function buildPageCovers() {
  const theme = await Bun.file(
    Bun.resolveSync(
      "tailwindcss/theme.css",
      Bun.fileURLToPath(new URL("../../packages/ui", import.meta.url)),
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
