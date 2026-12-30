import { afterEach, describe, expect, test } from "bun:test";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";

import { extract } from "./extract";
import { bodyLinksOf, clearParseCache, parseFragment, parseInPieces, parseWhole } from "./parse";
import type { ParseResult } from "./parse";

afterEach(clearParseCache);

const view = (result: ParseResult) => ({
  doc: result.doc.toJSON(),
  body: result.body,
  fallbacks: result.fallbacks,
  links: bodyLinksOf.get(result),
  eol: result.eol,
});

// `toEqual` takes longer than all the parsing.
const same = (a: object, b: object) => {
  if (JSON.stringify(a) !== JSON.stringify(b)) expect(a).toEqual(b);
};

async function expectSame(text: string) {
  clearParseCache();
  const whole = view(parseWhole(text));
  same(view(parseFragment(text)), whole);
  const inPieces = await parseInPieces(text, async () => {});
  if (!inPieces.frontmatter) same(view(inPieces), whole);
}

const BLOCKS = [
  "Some words with a [[Link]] and **bold**.",
  "Two lines\nof one paragraph  \nand a hard break",
  "## Heading ^id",
  "Setext\n------",
  "- one\n- two\n\n  still two\n- three",
  "- loose\n\n- list",
  "1. first\n\n   ```js\n   code\n\n   more\n   ```\n2. second",
  "* other bullets",
  "- [ ] task\n- [x] done",
  "> quoted\nlazily\n>\n> - in a quote",
  "> [!note] Callout\n> text",
  "```md\n# not a heading\n\n- not a list\n\n```",
  "```\n\nnever closed",
  "~~~\ntildes\n\n~~~",
  "    indented code\n\n    more of it",
  "<div>\n\ntext in it\n\n</div>",
  "<!-- a comment\n\nover a blank line -->",
  "<!-- never closed",
  "<script>\n\nlet a;\n\n</script>",
  "$$\nx = 1\n\ny = 2\n$$",
  "$$\nnever closed",
  "%% a comment %%",
  "%%\nblock\n\ncomment\n%%",
  "%% never closed",
  "- %% in a list\n\n  going on %%",
  "text %%inline%% text",
  ':::table{widths="160 auto"}\n\n| a | b |\n| - | - |\n| 1 | 2 |\n\n:::',
  ":::note\n\nnever closed",
  "| a | b |\n| - | - |\n| [[x\\|y]] | 2 |",
  "---",
  "***",
  "- - -",
  "![[pic.png|300]]",
  "https://example.com and a@b.co",
  "\\# escaped &#64; &amp;",
  " indented by one",
  "",
  "\t\ttabs",
  "[one]: https://a.b 'title'",
  "[Two  words\nof it]:\nhttps://a.b",
  "> [in a quote]: <x y>\n> and text",
  "[esc\\]aped]: x",
  "[straße]: x\nSetext\n===",
  "[^1]: a note\n\n    going on\n\n    - [^2]: within",
  "- [^İi]: in a list",
  "[not a definition]: a b",
  "```\n[in code]: x\n```",
  "see [one], [ONE][], [text][one] and ![one]",
  "> a [two\n> words of it] and [in\n> a quote]",
  "[esc\\]aped] [STRASSE] [not a definition] [in code]",
  "words[^1] ![^1] ![ ^2 ] [^2] [^İi] [^i] [^none]",
  "[[Page]]: a page",
];

// A small generator of its own, so a failure is found again by its seed.
function random(seed: number) {
  let state = seed;
  return (below: number) => {
    state = (Math.imul(state, 1103515245) + 12345) & 0x7fffffff;
    return (state >> 8) % below;
  };
}

const SEEDS = Number(process.env.SEEDS ?? 60);

describe("a text parsed in pieces", () => {
  test("reads as it does in one go, whatever blocks it has in whatever order", async () => {
    for (let seed = 1; seed <= SEEDS; seed++) {
      const next = random(seed);
      const eol = ["\n", "\n", "\r\n", "\r"][next(4)]!;
      // A few that swallow what follows them are enough to make one piece of the rest.
      const usual = BLOCKS.filter((block) => !/never closed|%%/.test(block));
      // Not with what could be frontmatter.
      let text = "Start\n\n";
      while (text.length < 3_000 + next(3_000)) {
        const from = next(20) === 0 ? BLOCKS : usual;
        text += from[next(from.length)]! + ["\n\n", "\n\n", "\n \n", "\n", "\n\n\n"][next(5)]!;
      }
      try {
        await expectSame(text.replaceAll("\n", eol));
      } catch (error) {
        throw new Error(`seed ${seed}`, { cause: error });
      }
    }
  });

  test("reads as it does in one go, for the fixtures", async () => {
    const root = join(import.meta.dir, "../fixtures");
    const files = readdirSync(root, { recursive: true, encoding: "utf8" });
    const texts = files
      .filter((name) => name.endsWith(".md"))
      .map((name) => readFileSync(join(root, name), "utf8"));
    expect(texts.length).toBeGreaterThan(10);
    for (const text of texts) await expectSame(text);
    await expectSame(texts.filter((text) => !text.includes("%%")).join("\n\n"));
  });

  test("takes time in proportion to its length", () => {
    const quotes = (n: number) => {
      const text = `${"> quoted text\n\n".repeat(n)}[a]: b\n`;
      const started = performance.now();
      parseFragment(text);
      return performance.now() - started;
    };
    quotes(1_000);
    // In one go eight times the text takes some sixty times as long.
    expect(quotes(16_000)).toBeLessThan(25 * Math.max(5, quotes(2_000)));
  });

  test("lets others go first, and is there for whoever parses the text next", async () => {
    const text = `---\ntags: [a]\n---\n${"Words and a [[Link]].\n\n".repeat(200)}`;
    let pauses = 0;
    const result = await parseInPieces(text, async () => void pauses++);
    expect(pauses).toBeGreaterThan(5);
    expect(result.properties).toEqual({ tags: ["a"] });
    expect(await parseInPieces(text, () => Promise.reject(new Error("parsed again")))).toBe(result);
    expect(extract(text).links).toHaveLength(200);
  });
});
