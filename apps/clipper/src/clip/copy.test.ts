import { describe, expect, it } from "bun:test";

import { htmlToMarkdown } from "@lydie/editor/html";
import { parse } from "@lydie/markdown";

import type { PageData } from "../page/extract.ts";
import type { VideoData } from "../page/video.ts";
import type { Clip } from "./build.ts";
import { buildClip } from "./build.ts";
import { clipText, localDate } from "./copy.ts";

const DAY = "2026-12-05";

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
    selectionHtml: "<p>Just <em>this</em>.</p>",
    jsonLd: [],
    video: null,
    ...over,
  };
}

const ID = "aircAruvnKk";
const video: VideoData = {
  provider: "youtube",
  id: ID,
  short: false,
  url: `https://www.youtube.com/watch?v=${ID}`,
  title: "But what is a neural network?",
  channel: "3Blue1Brown",
  published: "2017-10-05T08:11:25-07:00",
  duration: 1120,
  thumbnail: `https://i.ytimg.com/vi/${ID}/maxresdefault.jpg`,
  description: "What are the neurons?",
  chapters: [],
  live: false,
  transcript: null,
};

const recipe = {
  "@type": "Recipe",
  name: "Weeknight dal",
  recipeIngredient: ["200 g red lentils", "1 onion"],
  recipeInstructions: [{ "@type": "HowToStep", text: "Simmer." }],
  recipeYield: "4",
  prepTime: "PT10M",
  cookTime: "PT30M",
  nutrition: { calories: "320 kcal" },
  aggregateRating: { ratingValue: "4.8" },
};

function clip(over: Partial<Clip> = {}): Clip {
  return {
    type: "article",
    title: "A post",
    markdown: "Text\n",
    url: "https://example.com/post",
    properties: {},
    ...over,
  };
}

// The text reads back in Lydie as the same properties, title and body.
function roundTrip(text: string, expected: Clip) {
  const read = parse(text);
  expect(read.frontmatter?.error ?? null).toBeNull();
  expect(read.properties).toEqual({
    ...(expected.url ? { Link: expected.url } : {}),
    Type: expected.type,
    ...expected.properties,
    Captured: DAY,
  });
  const heading = read.doc.firstChild;
  expect(heading?.type.name).toBe("heading");
  expect(heading?.textContent).toBe(expected.title);
  const body = text.slice(read.body.from);
  expect(body.slice(body.indexOf("\n\n") + 2)).toBe(expected.markdown);
}

describe("clipText", () => {
  it("an article: Link, Type, its properties and Captured, then the title and body", () => {
    const article = buildClip(page(), "article", htmlToMarkdown);
    const text = clipText(article, DAY);
    expect(text).toBe(
      [
        "---",
        "Link: https://www.example.com/post",
        "Type: article",
        "Site: example.com",
        "Author: Sam",
        "Published: 2026-11-03",
        "Captured: 2026-12-05",
        "---",
        "# A post",
        "",
        "## Part",
        "",
        "Some **text**.",
        "",
      ].join("\n"),
    );
    roundTrip(text, article);
  });

  it("a selection and a bookmark", () => {
    const selection = buildClip(page(), "selection", htmlToMarkdown);
    expect(clipText(selection, DAY)).toContain("Type: selection\n");
    expect(clipText(selection, DAY)).toEndWith("# A post\n\nJust *this*.\n");
    roundTrip(clipText(selection, DAY), selection);

    const bookmark = buildClip(page(), "bookmark", htmlToMarkdown);
    expect(clipText(bookmark, DAY)).toEndWith(
      "# A post\n\nWhat it is about.\n\n[https://www.example.com/post](https://www.example.com/post)\n",
    );
    roundTrip(clipText(bookmark, DAY), bookmark);
  });

  it("a recipe: numbers stay numbers, text stays text", () => {
    const dal = buildClip(page({ jsonLd: [recipe] }), "recipe", htmlToMarkdown);
    const text = clipText(dal, DAY);
    expect(text).toStartWith(
      [
        "---",
        "Link: https://www.example.com/post",
        "Type: recipe",
        "Site: example.com",
        "Author: Sam",
        "Published: 2026-11-03",
        'Servings: "4"',
        "Prep time: 10 min",
        "Cook time: 30 min",
        "Total time: 40 min",
        "Calories: 320",
        "Rating: 4.8",
        "Captured: 2026-12-05",
        "---",
        "# Weeknight dal",
        "",
      ].join("\n"),
    );
    expect(parse(text).properties).toMatchObject({ Servings: "4", Calories: 320, Rating: 4.8 });
    roundTrip(text, dal);
  });

  it("a video: its Duration stays a string for every YAML reader", () => {
    const watch = buildClip(page({ url: video.url, video }), "video", htmlToMarkdown);
    const text = clipText(watch, DAY);
    expect(text).toContain('\nDuration: "18:40"\n');
    expect(text).toContain("\nAuthor: 3Blue1Brown\n");
    expect(parse(text).properties?.Duration).toBe("18:40");
    roundTrip(text, watch);
  });

  it("the edited title, however it is written", () => {
    for (const title of [
      "Rust: the good parts",
      "\"Quoted\" and 'single'",
      "# Not a heading",
      "🍕 Pizza night",
      "1. Not a list",
      "*stars* and [brackets]",
    ]) {
      const edited = clip({ title });
      roundTrip(clipText(edited, DAY), edited);
    }
  });

  it("values YAML could misread", () => {
    const properties = {
      Site: "Example: the site",
      Author: "#1 fan",
      Category: "yes",
      Cuisine: "'quoted'",
      Description: "Two\nlines",
      Count: 12,
      Emoji: "🥘",
    };
    const tricky = clip({ properties });
    const text = clipText(tricky, DAY);
    expect(text).toContain('\nSite: "Example: the site"\n');
    expect(text).toContain('\nAuthor: "#1 fan"\n');
    roundTrip(text, tricky);
  });

  it("no properties of its own: Link, Type and Captured only", () => {
    expect(clipText(clip(), DAY)).toBe(
      "---\nLink: https://example.com/post\nType: article\nCaptured: 2026-12-05\n---\n# A post\n\nText\n",
    );
  });

  it("the clip's own Link, Type or Captured never win over its own fields", () => {
    const text = clipText(
      clip({ properties: { Type: "x", Link: "y", Captured: "z", Site: "s" } }),
      DAY,
    );
    expect(parse(text).properties).toEqual({
      Link: "https://example.com/post",
      Type: "article",
      Site: "s",
      Captured: DAY,
    });
  });

  it("no url, title or body", () => {
    expect(clipText(clip({ url: "", title: "  ", markdown: "\n" }), DAY)).toBe(
      "---\nType: article\nCaptured: 2026-12-05\n---\n",
    );
  });

  it("a body that opens with the same heading keeps only one", () => {
    expect(clipText(clip({ markdown: "# A post\n\nText\n" }), DAY)).toEndWith(
      "---\n# A post\n\nText\n",
    );
  });

  it("a title spread over lines is one line", () => {
    expect(clipText(clip({ title: " A\n  post " }), DAY)).toContain("\n# A post\n");
  });
});

describe("localDate", () => {
  it("is the local day, zero-padded", () => {
    expect(localDate(new Date(2026, 0, 9, 23, 30))).toBe("2026-01-09");
  });
});
