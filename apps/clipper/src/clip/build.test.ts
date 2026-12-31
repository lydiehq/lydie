import { afterEach, describe, expect, it } from "bun:test";

import { CAPTURE_MARKDOWN_MAX } from "@lydie/contract";
import { htmlToMarkdown } from "@lydie/editor/html";
import { extract, parse } from "@lydie/markdown";

import type { PageData } from "../page/extract.ts";
import { buildClip, dateOf, typesFor } from "./build.ts";

function page(over: Partial<PageData> = {}): PageData {
  return {
    url: "https://www.example.com/post",
    title: "A post",
    site: "",
    author: "Sam",
    published: "2026-11-03T10:00:00Z",
    description: "What it is about.",
    image: "",
    contentHtml: "<h2>Part</h2><p>Some <strong>text</strong>.</p>",
    wordCount: 400,
    partial: false,
    selectionHtml: "",
    jsonLd: [],
    video: null,
    ...over,
  };
}

const recipeLd = {
  "@type": "Recipe",
  name: "Pancakes",
  recipeIngredient: ["Flour"],
  recipeInstructions: ["Mix."],
  recipeYield: "2",
};

const zone = process.env.TZ;
afterEach(() => {
  if (zone === undefined) delete process.env.TZ;
  else process.env.TZ = zone;
});

// Parsing takes time by the word: long ones fill a clip with fewer.
const WORD = "antidisestablishmentarianism ";

describe("typesFor", () => {
  it("puts the selection first, then a recipe, then the article", () => {
    expect(typesFor(page())).toEqual(["article", "bookmark"]);
    expect(typesFor(page({ selectionHtml: "<p>x</p>" }))).toEqual([
      "selection",
      "article",
      "bookmark",
    ]);
    expect(typesFor(page({ jsonLd: [recipeLd] }))).toEqual(["recipe", "article", "bookmark"]);
  });

  it("makes a short page a bookmark first", () => {
    expect(typesFor(page({ wordCount: 30 }))).toEqual(["bookmark", "article"]);
    expect(typesFor(page({ contentHtml: "" }))).toEqual(["bookmark"]);
  });
});

describe("buildClip", () => {
  it("an article: its Markdown, the site, author and date", () => {
    expect(buildClip(page(), "article", htmlToMarkdown)).toEqual({
      type: "article",
      title: "A post",
      url: "https://www.example.com/post",
      markdown: "## Part\n\nSome **text**.\n",
      properties: { Site: "example.com", Author: "Sam", Published: "2026-11-03" },
      partial: false,
    });
  });

  it("a selection is just what was selected", () => {
    const clip = buildClip(
      page({ selectionHtml: "<p>Quoted <em>bit</em></p>" }),
      "selection",
      htmlToMarkdown,
    );
    expect(clip.markdown).toBe("Quoted *bit*\n");
  });

  it("a bookmark is the description and the link", () => {
    const clip = buildClip(
      page({ image: "https://example.com/a.png" }),
      "bookmark",
      htmlToMarkdown,
    );
    expect(clip.markdown).toBe(
      "![](https://example.com/a.png)\n\nWhat it is about.\n\nhttps://www.example.com/post\n",
    );
  });

  it("a bookmark's description and addresses are text, never Markdown", () => {
    const description = "# Big\n\n![[secret]] [[x]]\n---\nend";
    const image = "https://e.com/a)b (1).png";
    const { markdown } = buildClip(page({ description, image }), "bookmark", htmlToMarkdown);
    const read = extract(markdown);
    expect(read.headings).toEqual([]);
    expect(read.links.filter((l) => l.kind === "wikilink" || l.kind === "embed")).toEqual([]);
    expect(parse(markdown).doc.firstChild?.firstChild?.attrs.src).toBe(image);

    const front = page({ description: "---\nType: evil\n---\nhi" });
    expect(parse(buildClip(front, "bookmark", htmlToMarkdown).markdown).frontmatter).toBeNull();
  });

  it("cuts a property value a capture would refuse", () => {
    const clip = buildClip(page({ author: "a".repeat(5000) }), "bookmark", htmlToMarkdown);
    expect(clip.properties.Author).toHaveLength(2000);
  });

  it("a page that can't be converted is a bookmark", () => {
    const clip = buildClip(page(), "article", () => {
      throw new RangeError("Maximum call stack size exceeded.");
    });
    expect(clip).toMatchObject({ type: "bookmark", title: "A post" });
    expect(clip.markdown).toStartWith("What it is about.");
  });

  it("cuts a long article between blocks and says where the rest is", () => {
    const contentHtml = Array.from(
      { length: 250 },
      (_, i) => `<p>Paragraph ${i} ${WORD.repeat(30)}end.</p>`,
    ).join("");
    const { markdown } = buildClip(page({ contentHtml }), "article", htmlToMarkdown);
    expect(markdown.length).toBeLessThanOrEqual(CAPTURE_MARKDOWN_MAX);
    expect(markdown.length).toBeGreaterThan(CAPTURE_MARKDOWN_MAX * 0.95);
    const [last, note] = markdown.trimEnd().split("\n\n").slice(-2);
    expect(last).toMatch(/^Paragraph \d+ (?:antidis\w+ ){30}end\.$/);
    expect(note).toContain("[on the page](https://www.example.com/post)");
  });

  it.each([
    [
      "list",
      `<ul>${`<li>${WORD.repeat(30)}end</li>`.repeat(250)}</ul>`,
      /^- (?:antidis\w+ ){30}end$/,
    ],
    ["paragraph", `<p>${WORD.repeat(7_500)}</p>`, /^(?:antidis\w+ ?)+$/],
  ])("cuts inside a %s longer than a clip", (_, contentHtml, lastLine) => {
    const { markdown } = buildClip(page({ contentHtml }), "article", htmlToMarkdown);
    expect(markdown.length).toBeLessThanOrEqual(CAPTURE_MARKDOWN_MAX);
    expect(markdown.length).toBeGreaterThan(CAPTURE_MARKDOWN_MAX * 0.7);
    expect(markdown.trimEnd().split("\n").at(-3)).toMatch(lastLine);
  });

  it("a page's hashtags and colours are no tags of the workspace", () => {
    const contentHtml =
      '<p>#food <b>#love</b> set <code>#fff</code> to #000abc, see <a href="https://x.test/#part">#part</a></p>';
    const { markdown } = buildClip(page({ contentHtml }), "article", htmlToMarkdown);
    expect(markdown).toBe(
      "\\#food **\\#love** set `#fff` to \\#000abc, see [\\#part](https://x.test/#part)\n",
    );
    expect(extract(markdown).tags).toEqual([]);
  });

  it("a recipe takes its name and its own properties", () => {
    const clip = buildClip(page({ jsonLd: [recipeLd] }), "recipe", htmlToMarkdown);
    expect(clip.title).toBe("Pancakes");
    expect(clip.properties).toMatchObject({ Servings: "2", Site: "example.com" });
    expect(clip.markdown).toContain("- [ ] Flour");
  });

  it("reads dates", () => {
    expect(dateOf("2026-01-02")).toBe("2026-01-02");
    expect(dateOf("March 4, 2025 12:00 UTC")).toBe("2025-03-04");
    expect(dateOf("")).toBeNull();
    expect(dateOf("someday")).toBeNull();
    expect(dateOf("5")).toBeNull();
    expect(dateOf("2024-13-45")).toBeNull();
    expect(dateOf("2024-02-30")).toBeNull();
  });

  it.each(["Asia/Tokyo", "America/Los_Angeles"])("keeps a zoneless date's day in %s", (tz) => {
    process.env.TZ = tz;
    expect(new Date(2024, 2, 5).getTimezoneOffset()).toBe(tz === "Asia/Tokyo" ? -540 : 480);
    expect(dateOf("March 5, 2024")).toBe("2024-03-05");
    expect(dateOf("Tue, 05 Mar 2024 00:30:00 GMT")).toBe("2024-03-05");
  });
});
