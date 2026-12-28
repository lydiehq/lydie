// CSS colours, held as Oklab so that nothing is cut off to a display's gamut before it is written.
export type Color = { l: number; a: number; b: number; alpha: number };
type Triple = readonly [number, number, number];
type Matrix = readonly [Triple, Triple, Triple];

const times = (m: Matrix, v: Triple) =>
  m.map((row) => row[0] * v[0] + row[1] * v[1] + row[2] * v[2]) as unknown as Triple;

// Björn Ottosson's, with sRGB's primaries; https://bottosson.github.io/posts/oklab
const LAB_TO_LMS: Matrix = [
  [1, 0.3963377774, 0.2158037573],
  [1, -0.1055613458, -0.0638541728],
  [1, -0.0894841775, -1.291485548],
];
const LMS_TO_SRGB: Matrix = [
  [4.0767416621, -3.3077115913, 0.2309699292],
  [-1.2684380046, 2.6097574011, -0.3413193965],
  [-0.0041960863, -0.7034186147, 1.707614701],
];
const SRGB_TO_LMS: Matrix = [
  [0.4122214708, 0.5363325363, 0.0514459929],
  [0.2119034982, 0.6806995451, 0.1073969566],
  [0.0883024619, 0.2817188376, 0.6299787005],
];
const LMS_TO_LAB: Matrix = [
  [0.2104542553, 0.793617785, -0.0040720468],
  [1.9779984951, -2.428592205, 0.4505937099],
  [0.0259040371, 0.7827717662, -0.808675766],
];
// Linear light; both have the white point D65 (CSS Color 4, "Sample code").
const SRGB_TO_P3: Matrix = [
  [0.8224619687, 0.1775380313, 0],
  [0.0331941989, 0.9668058011, 0],
  [0.0170826307, 0.0723974407, 0.9105199286],
];

const encode = (c: number) =>
  Math.abs(c) <= 0.0031308 ? 12.92 * c : Math.sign(c) * (1.055 * Math.abs(c) ** (1 / 2.4) - 0.055);
const decode = (c: number) => (c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4);
const clip = (c: number) => Math.max(0, Math.min(1, c));

const linear = ({ l, a, b }: Color) =>
  times(LMS_TO_SRGB, times(LAB_TO_LMS, [l, a, b]).map((c) => c ** 3) as unknown as Triple);

// Clipped to the gamut, as browsers do.
export const toSrgb = (color: Color) =>
  linear(color).map((c) => clip(encode(c))) as unknown as Triple;
export const toP3 = (color: Color) =>
  times(SRGB_TO_P3, linear(color)).map((c) => clip(encode(c))) as unknown as Triple;

export function hex(color: Color): string {
  const channels = [...toSrgb(color), ...(color.alpha < 1 ? [color.alpha] : [])];
  return `#${channels
    .map((c) =>
      Math.round(clip(c) * 255)
        .toString(16)
        .padStart(2, "0"),
    )
    .join("")}`;
}

function fromSrgb(rgb: Triple, alpha: number): Color {
  const lms = times(SRGB_TO_LMS, rgb.map(decode) as unknown as Triple);
  const [l, a, b] = times(LMS_TO_LAB, lms.map(Math.cbrt) as unknown as Triple);
  return { l, a, b, alpha };
}
const fromOklch = (l: number, c: number, h: number, alpha: number): Color => {
  const hue = (h * Math.PI) / 180;
  return { l, a: c * Math.cos(hue), b: c * Math.sin(hue), alpha };
};

const NAMED: Record<string, string> = {
  black: "#000000",
  white: "#ffffff",
  red: "#ff0000",
  blue: "#0000ff",
};
const amount = (text: string | undefined) =>
  text === undefined
    ? 1
    : text === "none"
      ? 0
      : text.endsWith("%")
        ? Number(text.slice(0, -1)) / 100
        : Number(text);

// At commas outside parentheses.
export function splitTop(text: string): string[] {
  const parts = [""];
  let depth = 0;
  for (const char of text) {
    if (char === "(") depth++;
    if (char === ")") depth--;
    if (char === "," && depth === 0) parts.push("");
    else parts[parts.length - 1] += char;
  }
  return parts.map((part) => part.trim());
}

// The forms the theme uses, `var()` already filled in. Anything else throws: a colour is never guessed.
export function parseColor(css: string): Color {
  const text = css.trim();
  if (text === "transparent") return { l: 0, a: 0, b: 0, alpha: 0 };
  const hexed = /^#([0-9a-f]{3,8})$/i.exec(NAMED[text] ?? text)?.[1];
  if (hexed && [3, 4, 6, 8].includes(hexed.length)) {
    const long = hexed.length < 6 ? Array.from(hexed, (digit) => digit + digit).join("") : hexed;
    const [r, g, b, alpha = 1] = long.match(/../g)!.map((pair) => parseInt(pair, 16) / 255);
    return fromSrgb([r!, g!, b!], alpha);
  }
  const [, name, inside] = /^([a-z-]+)\((.*)\)$/s.exec(text) ?? [];
  if (name === "color-mix") return mix(inside!);
  const [first, slashed] = (inside ?? "").split("/").map((part) => part.trim());
  const values = first?.split(/[\s,]+/) ?? [];
  const alpha = amount(slashed ?? values[3]);
  if (![...values.map(amount), alpha].some(Number.isNaN) && values.length >= 3) {
    if (name === "oklch")
      return fromOklch(amount(values[0]), amount(values[1]), amount(values[2]), alpha);
    if (name === "rgb" || name === "rgba") {
      const [r, g, b] = values.map((value) =>
        value.endsWith("%") ? amount(value) : Number(value) / 255,
      );
      return fromSrgb([r!, g!, b!], alpha);
    }
  }
  throw new Error(`Not a colour this reads: ${css}`);
}

// CSS Color 5: the colours are weighed by their alpha, and shares under 100 % make the whole fainter.
function mix(inside: string): Color {
  const [method, ...given] = splitTop(inside);
  const space = /^in (\w+)$/.exec(method!)?.[1];
  const parts = given.map((part) => {
    const [, color, share] = /^(.*?)(?:\s+([\d.]+)%)?$/s.exec(part)!;
    return { color: parseColor(color!), share: share === undefined ? null : Number(share) / 100 };
  });
  const [one, two] = parts;
  if (!one || !two || parts.length > 2) throw new Error(`Not a mix this reads: ${inside}`);
  let p = one.share ?? 1 - (two.share ?? 0.5);
  let q = two.share ?? 1 - p;
  const sum = p + q;
  [p, q] = [p / sum, q / sum];
  const alpha = one.color.alpha * p + two.color.alpha * q;
  const total = alpha * Math.min(1, sum);
  // With nothing of the other's colour in it, the space it is mixed in makes no difference.
  if (two.color.alpha === 0) return { ...one.color, alpha: total };
  if (one.color.alpha === 0) return { ...two.color, alpha: total };
  const [u, v] = [(one.color.alpha * p) / alpha, (two.color.alpha * q) / alpha];
  if (space === "oklab") {
    const between = (key: "l" | "a" | "b") => one.color[key] * u + two.color[key] * v;
    return { l: between("l"), a: between("a"), b: between("b"), alpha: total };
  }
  if (space === "srgb") {
    const [x, y] = [toSrgb(one.color), toSrgb(two.color)];
    return fromSrgb([x[0] * u + y[0] * v, x[1] * u + y[1] * v, x[2] * u + y[2] * v], total);
  }
  throw new Error(`Mixing two colours in ${space} is not read yet`);
}
