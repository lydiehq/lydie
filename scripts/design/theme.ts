// The web's theme, read from its own CSS: Tailwind's defaults, what packages/ui changes of them, and its dark
// values. Nothing is written there; this is where every other platform's values begin.
import { hex, parseColor, splitTop } from "./color.ts";
import type { Color } from "./color.ts";

const UI = new URL("../../packages/ui/", import.meta.url);
const read = (path: string) => Bun.file(new URL(`src/styles/${path}`, UI)).text();
export const themeFiles = async () => ({
  tailwind: await Bun.file(Bun.resolveSync("tailwindcss/theme.css", Bun.fileURLToPath(UI))).text(),
  index: await read("index.css"),
  dark: await read("dark.css"),
});

type Values = Map<string, string>;

// The custom properties set directly in each block whose selector fits.
export function declared(css: string, selector: RegExp): Values {
  const text = css.replace(/\/\*[\s\S]*?\*\//g, "");
  const found: Values = new Map();
  const visit = (from: number, isWanted: boolean): number => {
    let start = from;
    for (let at = from; at < text.length; at++) {
      const char = text[at];
      if (char === "{") {
        at = visit(at + 1, selector.test(text.slice(start, at).trim()));
        start = at + 1;
      } else if (char === ";" || char === "}") {
        const [, name, value] = /^--([\w-]+):([\s\S]*)$/.exec(text.slice(start, at).trim()) ?? [];
        if (isWanted && name) found.set(name, value!.trim().replace(/\s+/g, " "));
        if (char === "}") return at;
        start = at + 1;
      }
    }
    return text.length;
  };
  visit(0, false);
  return found;
}

export type Curve = readonly [number, number, number, number];
export type Token =
  | { kind: "color"; light: Color; dark: Color }
  // In CSS pixels, which are a phone's points: 1rem is 16.
  | { kind: "size" | "radius" | "spacing"; px: number }
  | { kind: "ratio" | "em"; value: number }
  | { kind: "weight"; value: number }
  | { kind: "ease"; curve: Curve }
  | { kind: "duration"; ms: number }
  | { kind: "motion"; ms: number; delay: number; curve: Curve };
export type Theme = { tokens: Map<string, Token>; skipped: Map<string, string> };

const EASES: Record<string, Curve> = {
  linear: [0, 0, 1, 1],
  ease: [0.25, 0.1, 0.25, 1],
  "ease-in": [0.42, 0, 1, 1],
  "ease-out": [0, 0, 0.58, 1],
  "ease-in-out": [0.42, 0, 0.58, 1],
};

// What no other platform gets, and why. Every one must fit something, or the test says it is out of date.
export const SKIPPED: readonly (readonly [RegExp, string])[] = [
  [
    /^color-(slate|zinc|neutral|stone|mauve|olive|mist|taupe)-/,
    "Tailwind's other greys: no part of the theme, which has no dark values for them",
  ],
  [
    /^(shadow|inset-shadow|drop-shadow|text-shadow)-/,
    "Layers of CSS shadows: a phone's are its system's",
  ],
  [/^font-(?!weight)/, "The faces are the system's, and a document's come with the editor"],
  [/^(breakpoint|container)-/, "Widths of a browser window"],
  [/^(blur|perspective|aspect)-/, "CSS effects: a phone has its system's materials"],
  [/^default-(?!transition)/, "Tailwind's own wiring"],
  [/^animate-(spin|ping|pulse|bounce)$/, "Tailwind's loops: a phone has its own progress marks"],
  [/^scroll-fade-size$/, "A mask at the edge of a web scroller"],
];

function curveOf(text: string): Curve {
  const numbers = /^cubic-bezier\((.*)\)$/.exec(text)?.[1]?.split(",").map(Number);
  const curve = numbers ? (numbers as unknown as Curve) : EASES[text];
  if (!curve || curve.length !== 4 || curve.some(Number.isNaN))
    throw new Error(`Not an easing this reads: ${text}`);
  return curve;
}
const milliseconds = (text: string) =>
  Number(text.replace(/m?s$/, "")) * (text.endsWith("ms") ? 1 : 1000);

function pixels(text: string): number {
  const [, number, unit] = /^([\d.]+)(rem|px)$/.exec(text) ?? [];
  if (!number) throw new Error(`Not a length this reads: ${text}`);
  return Number(number) * (unit === "rem" ? 16 : 1);
}
function ratio(text: string): number {
  const [, a, b = "1"] = /^(?:calc\()?([\d.]+)(?: \/ ([\d.]+)\))?$/.exec(text) ?? [];
  if (!a) throw new Error(`Not a number this reads: ${text}`);
  return Number(a) / Number(b);
}

const camel = (name: string) => name.replace(/-(\w)/g, (_, letter: string) => letter.toUpperCase());

export function readTheme(files: Awaited<ReturnType<typeof themeFiles>>): Theme {
  const root = /^:root$|^:where\(:root\)$/;
  const light: Values = new Map([
    ...declared(files.tailwind, /^@theme default$/),
    ...declared(files.index, /^@theme$/),
    ...declared(files.index, root),
    ...declared(files.dark, root),
  ]);
  const dark: Values = new Map([...light, ...declared(files.dark, /^\.dark$/)]);
  const fill = (text: string, values: Values): string =>
    text.replace(/var\(--([\w-]+)\)/g, (_, name: string) => {
      const value = values.get(name);
      if (value === undefined) throw new Error(`The theme has no --${name}`);
      return fill(value, values);
    });

  const tokens: Theme["tokens"] = new Map();
  const skipped: Theme["skipped"] = new Map();
  for (const name of dark.keys()) {
    const why = SKIPPED.find(([pattern]) => pattern.test(name))?.[1];
    if (why) {
      skipped.set(name, why);
      continue;
    }
    const value = fill(light.get(name) ?? dark.get(name)!, light);
    if (/^color-|^depth-|-ring$/.test(name))
      tokens.set(name, {
        kind: "color",
        light: parseColor(value),
        dark: parseColor(fill(dark.get(name)!, dark)),
      });
    else if (/^text-\w+$/.test(name)) tokens.set(name, { kind: "size", px: pixels(value) });
    else if (/^text-\w+--line-height$|^leading-/.test(name))
      tokens.set(name, { kind: "ratio", value: ratio(value) });
    else if (name.startsWith("tracking-"))
      tokens.set(name, { kind: "em", value: Number(value.replace(/em$/, "")) });
    else if (name.startsWith("font-weight-"))
      tokens.set(name, { kind: "weight", value: Number(value) });
    else if (name.startsWith("radius-")) tokens.set(name, { kind: "radius", px: pixels(value) });
    else if (name === "spacing") tokens.set(name, { kind: "spacing", px: pixels(value) });
    else if (/^ease-|timing-function$/.test(name))
      tokens.set(name, { kind: "ease", curve: curveOf(value) });
    else if (name.endsWith("duration"))
      tokens.set(name, { kind: "duration", ms: milliseconds(value) });
    else if (name.startsWith("animate-")) {
      const all = splitTop(value);
      for (const one of all) {
        const [, keyframes, rest] = /^([\w-]+) (.*)$/.exec(one)!;
        const curve =
          /cubic-bezier\([^)]*\)|\b(?:linear|ease(?:-in)?(?:-out)?)\b/.exec(rest!)?.[0] ?? "ease";
        const [ms = 0, delay = 0] = (rest!.match(/(?<![\w.])[\d.]+m?s\b/g) ?? []).map(milliseconds);
        // Several of one name are called after their keyframes.
        const own = all.length === 1 ? name : `animate-${keyframes}`;
        tokens.set(own, { kind: "motion", ms, delay, curve: curveOf(curve) });
      }
    } else
      throw new Error(`--${name} is neither generated nor in SKIPPED (scripts/design/theme.ts)`);
  }
  return { tokens, skipped };
}

// How a token is called in code: "gray50", "depthNear", "xl2".
export function identifier(name: string): string {
  const own = name
    .replace(/^(color|text|radius|ease|animate|leading|tracking|font-weight|default)-/, "")
    .replace("--line-height", "")
    .replace(/^(\d)(\w+)/, "$2$1");
  return camel(own.replace(/-(\d)/g, "$1"));
}

// A colour of the theme by a class's words ("gray-950", "gray-950/8"), or as it is written ("#6b6b6b").
export function colorOf({ tokens }: Theme, said: string, mode: "light" | "dark"): string {
  const literal = /^\[(.*)\]$/.exec(said)?.[1] ?? said;
  if (literal.startsWith("#") || literal.includes("("))
    return hex(parseColor(literal.replaceAll("_", " ")));
  const [name, percent] = literal.split("/");
  const token = tokens.get(`color-${name}`);
  if (token?.kind !== "color") throw new Error(`The theme has no colour ${said}`);
  const color = token[mode];
  return hex({ ...color, alpha: color.alpha * (percent ? Number(percent) / 100 : 1) });
}
