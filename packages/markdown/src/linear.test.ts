import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";

import type { Paragraph } from "mdast";
import { fromMarkdown } from "mdast-util-from-markdown";
import { gfmFromMarkdown } from "mdast-util-gfm";
import { gfm } from "micromark-extension-gfm";

import { countingParsers } from "../test/counting";
import type { Parser } from "../test/counting";
import { DEFINED, FEW, SHAPES } from "../test/shapes";
import { linearCore, linearGfm } from "./linear";
import { parseMdast } from "./syntax";

const root = join(import.meta.dir, "..");
const theirs = [gfm({ singleTilde: false })];
const ours = [linearCore, linearGfm(gfm({ singleTilde: false }))];
const mdastExtensions = [gfmFromMarkdown()];

function expectSame(text: string) {
  const expected = fromMarkdown(text, { extensions: theirs, mdastExtensions });
  const got = fromMarkdown(text, { extensions: ours, mdastExtensions });
  if (JSON.stringify(got) === JSON.stringify(expected)) return;
  expect(got, JSON.stringify(text)).toEqual(expected);
}

const PARTS = [
  ..."*_~[]<>`\\&:!()|^\"'a b1-.=",
  ...["**", "***", "__", "~~", "``", "```", "![", "[^a]", "![^a]", "[a]", "](b)", '](b "t")'],
  ...[
    "[a](b (",
    "[a](<b",
    "[a](b '",
    "(c)",
    "\\)",
    "\\`",
    "\\\\",
    "<!--",
    "-->",
    "<!-->",
    "<?",
    "?>",
  ],
  ...["<!A", "<![CDATA[", "]]>", '<a b="', "<a>", "<http://a.b>", "www.a", "http://a.b", "a@b.c"],
  ...["&amp;", "&#64;", "  \n", "\n", "\\\n", "\n> ", "\t", "é", "\u0000", " ", " ", "word"],
];

// For four times the text. The square is 16 times, and backticks in growing runs 6.
const MOST_GROWTH = 5;

const SEEDS = Number(process.env.SEEDS ?? 3000);

describe("constructs in proportional time", () => {
  test("read what micromark's own do", () => {
    for (let seed = 1; seed <= SEEDS; seed++) {
      let state = Math.imul(seed, 7919);
      const next = (below: number) => {
        state = (Math.imul(state, 1664525) + 1013904223) >>> 0;
        return (state >>> 8) % below;
      };
      // From a few parts, so that they meet.
      const parts = Array.from({ length: 2 + next(8) }, () => PARTS[next(PARTS.length)]!);
      const length = 3 + next(next(4) === 0 ? 100 : 25);
      const text = Array.from({ length }, () => parts[next(parts.length)]!).join("");
      expectSame(next(4) === 0 ? text + DEFINED : text);
    }
  });

  test("read what micromark's own do, for the specifications and the shapes of the sweep", () => {
    for (const name of ["commonmark", "gfm"]) {
      const file = readFileSync(join(root, `fixtures/spec/${name}.json`), "utf8");
      for (const { markdown } of JSON.parse(file) as { markdown: string }[]) expectSame(markdown);
    }
    for (const [, shape] of SHAPES) for (const end of ["", DEFINED]) expectSame(shape(7) + end);
  });

  test("math that is not closed says nothing of the next line, or of the other kind", () => {
    const math = (text: string) =>
      parseMdast(text)
        .children.flatMap((block) => (block as Paragraph).children)
        .flatMap((child) => (child.type === "lydieMathText" ? [child.value] : []));
    expect(math("$a $b\n$c$ d")).toEqual(["c"]);
    expect(math("$a $$b$$ c")).toEqual(["b"]);
    expect(math("$$a $b$ c")).toEqual(["b"]);
    expect(math("$a$1 $b$")).toEqual(["a$1 $b"]);
    expect(math("$a \\$b $c$")).toEqual(["a \\$b $c"]);
  });

  // Turns of loops, not time: the same on every machine.
  test("take work in proportion", async () => {
    const { parseMdast, parseAsMicromark, turnsOf } = await countingParsers();
    const growth = (parser: Parser, text: (n: number) => string) =>
      turnsOf(parser, text(1024)) / turnsOf(parser, text(256));
    const few = SHAPES.filter(([name]) => FEW.has(name));
    expect(few).toHaveLength(FEW.size);

    const over: string[] = [];
    for (const [name, shape] of few)
      for (const end of ["", DEFINED]) {
        const times = growth(parseMdast, (n) => shape(n) + end);
        if (times > MOST_GROWTH) over.push(`${name}${end && ", with definitions"}: ${times}`);
      }
    expect(over).toEqual([]);

    // That the count tells: micromark's own constructs are not in proportion. It has no `$` or `==`.
    const missed = few
      .filter(([name]) => !/\$|==/.test(name))
      .filter(([, shape]) => growth(parseAsMicromark, shape) <= MOST_GROWTH)
      .map(([name]) => name);
    expect(missed).toEqual([]);
  }, 60_000);
});
