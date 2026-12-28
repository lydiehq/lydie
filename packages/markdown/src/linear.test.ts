import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";

import type { Paragraph } from "mdast";
import { fromMarkdown } from "mdast-util-from-markdown";
import { gfmFromMarkdown } from "mdast-util-gfm";
import { gfm } from "micromark-extension-gfm";

import { DEFINED, SHAPES } from "../test/shapes";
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

  test("take time in proportion, without a JIT as on the phone", async () => {
    const sweep = Bun.spawn([process.execPath, "scripts/sweep.ts", "--few", "--max", "1024"], {
      cwd: root,
      env: { ...process.env, BUN_JSC_useJIT: "0" },
      stdout: "pipe",
      stderr: "pipe",
    });
    const [said, error, code] = await Promise.all([
      new Response(sweep.stdout).text(),
      new Response(sweep.stderr).text(),
      sweep.exited,
    ]);
    expect(said + error).toContain(": 0 not in proportion");
    expect(code).toBe(0);
  }, 120_000);
});
