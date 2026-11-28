import { describe, expect, test } from "bun:test";

import {
  decodeXml,
  entryLink,
  firstImage,
  htmlToText,
  parseFeed,
  sourceAvailable,
} from "./feeds.ts";
import { defineSource } from "./types.ts";

const RSS = `<?xml version="1.0"?>
<rss version="2.0" xmlns:letterboxd="https://letterboxd.com">
  <channel><title>Feed</title><link>https://example.com/</link>
    <item>
      <title>Fish &amp; Chips, 2020 - ★★★½</title>
      <link>https://example.com/film/fish-chips/</link>
      <letterboxd:filmTitle>Fish &amp; Chips</letterboxd:filmTitle>
      <description><![CDATA[ <p><img src="https://img.example.com/p.jpg?v=1&amp;x=2"/></p> <p>Great.<br/>Really &amp; truly.</p> ]]></description>
    </item>
    <item><title>Second</title><guid>https://example.com/2</guid></item>
  </channel>
</rss>`;

const ATOM = `<feed xmlns="http://www.w3.org/2005/Atom">
  <entry><title type="html">A &lt;b&gt;post&lt;/b&gt;</title>
    <link rel="self" href="https://example.com/self"/>
    <link href="https://example.com/post"/>
  </entry>
</feed>`;

describe("parseFeed", () => {
  test("reads RSS items by qualified name, with entities and CDATA", () => {
    const [first, second] = parseFeed(RSS);
    expect(first!.get("letterboxd:filmTitle")).toBe("Fish & Chips");
    expect(first!.get("title")).toBe("Fish & Chips, 2020 - ★★★½");
    expect(entryLink(first!)).toBe("https://example.com/film/fish-chips/");
    expect(entryLink(second!)).toBe("https://example.com/2");
    expect(first!.get("nothing")).toBeNull();
  });

  test("reads Atom entries and their alternate link", () => {
    const [e] = parseFeed(ATOM);
    expect(e!.get("title")).toBe("A <b>post</b>");
    expect(entryLink(e!)).toBe("https://example.com/post");
  });

  test("refuses what is not a feed", () => {
    expect(() => parseFeed("<html><body>Sign in</body></html>")).toThrow(/not an RSS/);
  });
});

test("firstImage and htmlToText read a feed description", () => {
  const description = parseFeed(RSS)[0]!.get("description");
  expect(firstImage(description)).toBe("https://img.example.com/p.jpg?v=1&x=2");
  expect(htmlToText(description)).toBe("Great.\nReally & truly.");
  expect(firstImage('<img src="http://insecure/p.jpg">')).toBeNull();
});

test("decodeXml leaves unknown entities and keeps CDATA literal", () => {
  expect(decodeXml("&nbsp; &#233; &#x1F600;")).toBe("&nbsp; é 😀");
  expect(decodeXml("<![CDATA[&lt;]]>")).toBe("&lt;");
});

test("a source that needs the shell's fetch is offered only where there is one", () => {
  const feed = defineSource({
    id: "x",
    name: "X",
    description: "",
    kind: "feed",
    settings: [],
    fields: [],
    needsNet: true,
    pull: async () => [],
  });
  expect(sourceAvailable({}, feed)).toBe(false);
  expect(
    sourceAvailable(
      { net: { getText: async () => ({ status: 200, contentType: null, text: "", url: "" }) } },
      feed,
    ),
  ).toBe(true);
  expect(() => defineSource({ ...feed, id: "Bad Id" })).toThrow();
});
