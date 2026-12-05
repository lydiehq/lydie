import { describe, expect, it } from "bun:test";

import { htmlToMarkdown } from "@lydie/editor/html";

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
      "![](https://example.com/a.png)\n\nWhat it is about.\n\n[https://www.example.com/post](https://www.example.com/post)\n",
    );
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
  });
});
