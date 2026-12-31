import { describe, expect, it } from "bun:test";

import { htmlToMarkdown } from "@lydie/editor/html";

import type { PageData } from "../page/extract.ts";
import type { PostData } from "../page/post.ts";
import { buildClip, typesFor } from "./build.ts";
import { postTitle } from "./post.ts";

function post(over: Partial<PostData> = {}): PostData {
  return {
    site: "Instagram",
    id: "CAR0usel1",
    kind: "carousel",
    url: "https://www.instagram.com/p/CAR0usel1/",
    handle: "mossandfern",
    name: "Moss & Fern",
    published: "2026-10-04T12:00:00.000Z",
    caption: "Spring in the *greenhouse*\n\nRepotted the ferns\nwith moss\n\n#ferns #moss",
    hashtags: ["ferns", "moss"],
    images: [
      { src: "https://cdn.example.com/1.jpg?sig=a", alt: "" },
      { src: "https://cdn.example.com/2.jpg?sig=b", alt: "A fern" },
    ],
    incomplete: false,
    video: false,
    ...over,
  };
}

function page(over: Partial<PostData> = {}, rest: Partial<PageData> = {}): PageData {
  return {
    url: "https://www.instagram.com/p/CAR0usel1/?img_index=1",
    title: 'Moss & Fern on Instagram: "Spring in the greenhouse"',
    site: "Instagram",
    author: "",
    published: "",
    description: "12 likes, 3 comments - mossandfern on October 4, 2026",
    image: "https://cdn.example.com/og.jpg",
    contentHtml: "",
    wordCount: 0,
    partial: false,
    selectionHtml: "",
    jsonLd: [],
    video: null,
    post: post(over),
    ...rest,
  };
}

describe("a post clip", () => {
  it("is offered first, after a selection, with the bookmark still there", () => {
    expect(typesFor(page())).toEqual(["post", "bookmark"]);
    expect(typesFor(page({}, { selectionHtml: "<p>x</p>" }))).toEqual([
      "selection",
      "post",
      "bookmark",
    ]);
    expect(typesFor(page({}, { post: undefined }))).toEqual(["bookmark"]);
  });

  it("has the pictures, the caption as paragraphs and the link", () => {
    const clip = buildClip(page(), "post", htmlToMarkdown);
    expect(clip).toEqual({
      type: "post",
      title: "Spring in the *greenhouse*",
      url: "https://www.instagram.com/p/CAR0usel1/",
      properties: { Site: "Instagram", Author: "@mossandfern", Published: "2026-10-04" },
      imagePrefix: "mossandfern-CAR0usel1",
      partial: false,
      markdown:
        "![](https://cdn.example.com/1.jpg?sig=a)\n\n" +
        "![A fern](https://cdn.example.com/2.jpg?sig=b)\n\n" +
        "Spring in the \\*greenhouse\\*\n\n" +
        "Repotted the ferns\\\nwith moss\n\n" +
        "\\#ferns \\#moss\n\n" +
        "https://www.instagram.com/p/CAR0usel1/\n",
    });
  });

  it("says what was not saved: the video, and slides that were not loaded", () => {
    const reel = buildClip(page({ video: true, kind: "video" }), "post", htmlToMarkdown);
    expect(reel.markdown).toContain(
      "Video: [watch on Instagram](https://www.instagram.com/p/CAR0usel1/)",
    );
    const partial = buildClip(page({ incomplete: true }), "post", htmlToMarkdown);
    expect(partial.markdown).toContain("More slides: [see them on Instagram]");
  });

  it("a bookmark of the same page is still the plain bookmark", () => {
    const clip = buildClip(page(), "bookmark", htmlToMarkdown);
    expect(clip.type).toBe("bookmark");
    expect(clip.markdown).toContain("https://cdn.example.com/og.jpg");
  });
});

describe("postTitle", () => {
  it("is the first line that says something, cut at a word", () => {
    expect(postTitle(post({ caption: "#ferns #moss @fernfriend\nNew leaves today" }))).toBe(
      "New leaves today",
    );
    const long =
      "The greenhouse in October, when the ferns have finally settled in and the moss covers every pot";
    expect(postTitle(post({ caption: long }))).toBe(
      "The greenhouse in October, when the ferns have finally settled in and the moss…",
    );
  });

  it("without a caption, names the author", () => {
    expect(postTitle(post({ caption: "" }))).toBe("@mossandfern on Instagram");
    expect(postTitle(post({ caption: "#ferns" }))).toBe("@mossandfern on Instagram");
    expect(postTitle(post({ caption: "", handle: "" }))).toBe("");
  });
});
