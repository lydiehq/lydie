import { expect, test } from "bun:test";

import { hex, parseColor, toP3, toSrgb } from "./color.ts";
import { themeKotlin } from "./kotlin.ts";
import { literalsIn } from "./literals.ts";
import { buildPageCovers } from "./page-covers.ts";
import { buildPageIcons } from "./page-icons.ts";
import { notInSwift, textStyle, themeSwift } from "./swift.ts";
import { identifier, readTheme, SKIPPED, themeFiles } from "./theme.ts";

const files = await themeFiles();
const theme = readTheme(files);
const [{ glyphs }, covers] = await Promise.all([buildPageIcons(), buildPageCovers()]);
const kotlin = themeKotlin(theme, glyphs, covers);
const near = (have: readonly number[], want: readonly number[], digits = 3) => {
  for (const [i, value] of want.entries()) expect(have[i]).toBeCloseTo(value, digits);
};

test("colours are what CSS says they are", () => {
  // The primaries in Oklch and Display P3, from CSS Color 4's own conversions.
  near(toSrgb(parseColor("oklch(62.796% 0.25768 29.234)")), [1, 0, 0]);
  near(toP3(parseColor("oklch(64.86% 0.2994 28.96)")), [1, 0, 0], 2);
  near(toP3(parseColor("#ff0000")), [0.9175, 0.2003, 0.1386]);
  near(toP3(parseColor("rgb(0 255 0)")), [0.4584, 0.9853, 0.2983]);
  near(toP3(parseColor("#fff")), [1, 1, 1]);
  // The specifications' examples of mixing.
  expect(hex(parseColor("color-mix(in oklab, red, blue)"))).toBe("#8c53a2");
  near(toSrgb(parseColor("color-mix(in srgb, red, blue)")), [0.5, 0, 0.5]);
  expect(hex(parseColor("color-mix(in oklch, black 5%, transparent)"))).toBe("#0000000d");
  expect(hex(parseColor("rgba(255, 255, 255, 50%)"))).toBe("#ffffff80");
  for (const text of ["lab(50% 40 59)", "color-mix(in oklch, red, blue)", "tomato", "#12345"])
    expect(() => parseColor(text)).toThrow();
});

test("every sRGB hex comes back as it was", () => {
  for (let i = 0; i < 4096; i++) {
    const text = `#${((i * 40_503) % 0x1000000).toString(16).padStart(6, "0")}`;
    expect(hex(parseColor(text))).toBe(text);
  }
});

test("the web's own colours are as another implementation of CSS has them", () => {
  const colors = files.tailwind.match(/oklch\([^)]*\)/g)!;
  expect(colors.length).toBeGreaterThan(200);
  const off = colors.filter((color) => {
    const [ours, buns] = [hex(parseColor(color)), Bun.color(color, "hex")!].map((each) =>
      each.match(/\w\w/g)!.map((pair) => parseInt(pair, 16)),
    );
    // It rounds in single precision.
    return ours!.some((channel, i) => Math.abs(channel - buns![i]!) > 1);
  });
  // Outside sRGB it takes strength off until they fit. Browsers cut each channel off, which is also what
  // Tailwind publishes for them: amber 400 and 500, yellow 400 and 500.
  expect(off.map((color) => hex(parseColor(color)))).toEqual([
    "#ffb900",
    "#fe9a00",
    "#fdc700",
    "#f0b100",
  ]);
});

test("dark is dark.css over the light theme, mixed on its own surface", () => {
  const token = theme.tokens.get("color-red-50")!;
  if (token.kind !== "color") throw new Error("Not a colour");
  expect(hex(token.light)).toBe("#fef2f2");
  expect(hex(token.dark)).toBe(
    hex(parseColor("color-mix(in oklab, oklch(63.7% 0.237 25.331) 10%, #101010)")),
  );
  expect(theme.tokens.get("animate-appear")).toEqual({
    kind: "motion",
    ms: 200,
    delay: 150,
    curve: [0, 0, 0.58, 1],
  });
});

test("every token of the theme is in Swift and in Kotlin, or skipped for a reason", () => {
  // Counted without the reader: whatever the files declare.
  const declared = new Set(
    [files.tailwind.split("/* Deprecated */")[0]!, files.index, files.dark]
      .map((css) => css.replace(/\/\*[\s\S]*?\*\//g, ""))
      .flatMap((css) => [...css.matchAll(/^\s*--([\w-]+):/gm)].map(([, name]) => name!)),
  );
  // Two movements in one, each a token by its own name.
  const [split] = ["animate-skeleton"];
  const missing = [...declared].filter(
    (name) => name !== split && !theme.tokens.has(name) && !theme.skipped.has(name),
  );
  expect(missing).toEqual([]);
  const swift = themeSwift(theme);
  for (const [name, token] of theme.tokens) {
    const said = new RegExp(`(?:let|func|val) \`?${identifier(name)}\`?\\b`);
    expect(kotlin).toMatch(said);
    if (!notInSwift(name, token)) expect(swift).toMatch(said);
  }
  // Two of one name in one place would not compile.
  const blocks = (code: string) => code.split(/\n {4}(?:enum|object) /).slice(1);
  for (const block of [...blocks(swift), ...blocks(kotlin)]) {
    const names = [...block.matchAll(/^ {8}(?:static let|static func|val) `?(\w+)/gm)].map(
      ([, name]) => name,
    );
    expect(new Set(names).size).toBe(names.length);
  }
});

test("every reason to skip still skips something", () => {
  const names = [...theme.skipped.keys()];
  const idle = SKIPPED.filter(([pattern]) => !names.some((name) => pattern.test(name)));
  expect(idle).toEqual([]);
});

test("the web has no values for more contrast: once it has, the phones' need them too", () => {
  expect(files.index + files.dark).not.toContain("prefers-contrast");
});

test("text sizes are the nearest style that grows with the reader's setting", () => {
  expect([12, 14, 16, 20, 36, 48].map(textStyle)).toEqual([
    "caption",
    "subheadline",
    "callout",
    "title3",
    "largeTitle",
    null,
  ]);
});

test("the Kotlin reads as it should", () => {
  for (const line of [
    "    val pressed = ThemeColor(Color(0x0D0A0A0A), Color(0x12F0F0F0))",
    "        val gray950 = ThemeColor(Color(0.0394f, 0.0394f, 0.0394f, 1f, ColorSpaces.DisplayP3), ",
    "        val `in` = CubicBezierEasing(0.4f, 0f, 1f, 1f)",
    "        val tight = (-0.025).em",
    "        val xl2 = 16.dp",
  ])
    expect(kotlin).toContain(line);
  expect(kotlin).not.toMatch(/undefined|NaN|= $/m);
});

test("the scan of Swift finds what is written out, and nothing that is named", () => {
  const swift = `
    Color(red: 0.1, green: 0.2, blue: 0.3)
    .background(Ink.raised, in: .rect(cornerRadius: 14, style: .continuous))
    .clipShape(.rect(cornerRadius: Row.radius))
    Text("A").font(.system(size: 10, weight: .semibold)).font(.system(size: side * 0.6)).font(.body)
    // Color(red: 1, green: 1, blue: 1)
    UIColor(rgba: 0xff0000ff)`;
  expect(literalsIn(swift).map(({ line, kind }) => [line, kind])).toEqual([
    [2, "colour"],
    [3, "radius"],
    [5, "text size"],
    [7, "colour"],
  ]);
});
