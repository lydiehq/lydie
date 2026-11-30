import { describe, expect, test } from "bun:test";

import { context, fixture } from "./fixtures/index.ts";
import { feedItems, rss } from "./rss.ts";

const RSS2 = await fixture("rss2.xml");
const ATOM = await fixture("atom.xml");
const YOUTUBE = await fixture("youtube.xml");

describe("RSS 2.0 (a news site's feed)", () => {
  const items = feedItems(RSS2, "https://news.example.com/technology/rss.xml");

  test("reads the entries with a title and a link, in feed order, duplicates kept", () => {
    // The sync keeps the first of two entries with the same link (the newest, in a news feed).
    expect(items.map((i) => i.title)).toEqual([
      "Pensions service still down after 'cyber incident'",
      'Tom & Jerry’s "AI" remake & more',
      "No date on this one",
      "Relative link",
      "Episode 12: Old links",
      "Pensions service still down after 'cyber incident'",
    ]);
    expect(items[0]!.link).toBe(items[5]!.link);
  });

  test("CDATA titles and descriptions, media:thumbnail, an escaped & in the link", () => {
    expect(items[0]).toEqual({
      link: "https://news.example.com/articles/cm1wrgqyq4d8o?at_medium=RSS&at_campaign=rss",
      title: "Pensions service still down after 'cyber incident'",
      values: {
        Published: "2026-11-28",
        Author: null,
        Image: ["https://img.example.com/240/cpsprodpb/1a2b/live/pensions.jpg"],
      },
      markdown:
        "![Pensions service still down after 'cyber incident'](https://img.example.com/240/cpsprodpb/1a2b/live/pensions.jpg)\n\n" +
        "A former chief technology officer says the department may have been hit by hackers.",
      subtitle: "2026-11-28",
      image: "https://img.example.com/240/cpsprodpb/1a2b/live/pensions.jpg",
    });
  });

  test("numeric and double-escaped entities, dc:creator, content:encoded over description", () => {
    const item = items[1]!;
    expect(item.values).toEqual({
      Published: "2026-11-27",
      Author: "Ana Writer",
      Image: ["https://img.example.com/tom-jerry.jpg"],
    });
    expect(item.markdown).toBe(
      '![Tom & Jerry’s "AI" remake & more](https://img.example.com/tom-jerry.jpg)\n\n' +
        "First paragraph with a link.\n\nSecond paragraph & the end.",
    );
  });

  test("an entry without a date has no Published and no subtitle", () => {
    expect(items[2]!.values.Published).toBeNull();
    expect(items[2]!.subtitle).toBeUndefined();
    expect(items[2]!.markdown).toBe("Plain text, no markup.");
  });

  test("a relative link is resolved against the feed's address", () => {
    expect(items[3]!.link).toBe("https://news.example.com/articles/relative");
    expect(items[3]!.markdown).toBe("");
  });

  test("an unreadable date is none; a podcast's audio enclosure is not its image", () => {
    expect(items[4]!.values.Published).toBeNull();
    expect(items[4]!.values.Image).toEqual(["https://cdn.example.com/podcast/12.jpg"]);
  });

  test("without the feed's address, relative links are left out", () => {
    expect(feedItems(RSS2).map((i) => i.title)).not.toContain("Relative link");
  });
});

describe("Atom", () => {
  const items = feedItems(ATOM, "https://code.example.com/feed.atom");

  test("link rel=alternate, escaped HTML content, the author's name", () => {
    expect(items[0]).toMatchObject({
      link: "https://code.example.com/acme/tool/releases/tag/v1.4.5",
      title: "Tool v1.4.5",
      values: {
        Published: "2026-11-19",
        Author: "octo-cat",
        Image: ["https://avatars.example.com/u/709451?s=60&v=4"],
      },
    });
    // The body is Markdown that reads as the text: the pipe is escaped, not a table.
    expect(items[0]!.markdown).toContain("curl -fsSL https://tool.example.com/install \\| bash");
    expect(items[0]!.markdown).toContain("Read v1.4.5's release notes");
    expect(items[0]!.markdown).not.toContain("<");
  });

  test("a link without rel, published over updated, an html title, author without email", () => {
    expect(items[1]).toEqual({
      link: "https://code.example.com/posts/q-and-a",
      title: "Q&A: feeds",
      values: { Published: "2026-11-10", Author: "Ana Writer", Image: null },
      markdown: "A summary only.",
      subtitle: "2026-11-10",
    });
  });

  test("an entry with a relative link and no dates", () => {
    expect(items[2]).toEqual({
      link: "https://code.example.com/posts/no-dates",
      title: "No dates, relative link",
      values: { Published: null, Author: null, Image: null },
      markdown: "",
    });
  });

  test("an entry with only an id address, and inline XHTML content", () => {
    expect(items[3]!.link).toBe("https://code.example.com/posts/id-only");
    expect(items[3]!.markdown).toBe("Inline XHTML content.");
  });
});

describe("YouTube channel (Atom with media:group)", () => {
  const items = feedItems(YOUTUBE);

  test("the thumbnail is the image, the channel's name the author", () => {
    expect(items[0]!.values).toEqual({
      Published: "2026-11-27",
      Author: "Example Channel",
      Image: ["https://i4.ytimg.com/vi/aaaaaaaaaaa/hqdefault.jpg"],
    });
  });

  test("the video itself (media:content, Flash) is never the image", () => {
    expect(items[1]!.values.Image).toBeNull();
    expect(items[1]!.image).toBeUndefined();
  });
});

describe("feedItems edge cases", () => {
  test("an empty RSS or Atom feed has no entries", () => {
    expect(feedItems("<rss version='2.0'><channel><title>x</title></channel></rss>")).toEqual([]);
    expect(feedItems('<feed xmlns="http://www.w3.org/2005/Atom"><title>x</title></feed>')).toEqual(
      [],
    );
  });

  test("RSS 1.0 (rdf:RDF) is read too", () => {
    const xml = `<rdf:RDF xmlns:rdf="http://www.w3.org/1999/02/22-rdf-syntax-ns#" xmlns="http://purl.org/rss/1.0/" xmlns:dc="http://purl.org/dc/elements/1.1/">
      <item rdf:about="https://a.example.com/1"><title>One</title><link>https://a.example.com/1</link><dc:date>2026-01-05T10:00:00Z</dc:date></item>
    </rdf:RDF>`;
    expect(feedItems(xml)).toMatchObject([{ title: "One", values: { Published: "2026-01-05" } }]);
  });

  test("media:content images count; other media and http-only images do not", () => {
    const one = (inner: string) =>
      feedItems(
        `<rss><channel><item><title>x</title><link>https://a.example.com/x</link>${inner}</item></channel></rss>`,
      )[0]!.values.Image;
    expect(one('<media:content url="https://i.example.com/a.jpg" medium="image"/>')).toEqual([
      "https://i.example.com/a.jpg",
    ]);
    expect(one('<media:content url="https://i.example.com/a.jpg" type="image/jpeg"/>')).toEqual([
      "https://i.example.com/a.jpg",
    ]);
    expect(one('<media:content url="https://i.example.com/a.jpg"/>')).toEqual([
      "https://i.example.com/a.jpg",
    ]);
    expect(one('<media:content url="https://v.example.com/a.mp4" type="video/mp4"/>')).toBeNull();
    expect(one('<media:content url="https://v.example.com/a.mp4" medium="video"/>')).toBeNull();
    expect(one('<enclosure url="http://i.example.com/a.jpg" type="image/jpeg"/>')).toBeNull();
    expect(one('<enclosure url="https://i.example.com/a.png" type="image/png"/>')).toEqual([
      "https://i.example.com/a.png",
    ]);
  });

  test("links that are not web addresses are left out, even with a base", () => {
    const xml = `<rss><channel>
      <item><title>Script</title><link>javascript:alert(1)</link></item>
      <item><title>Mail</title><link>mailto:a@example.com</link></item>
      <item><title>None</title></item>
    </channel></rss>`;
    expect(feedItems(xml, "https://a.example.com/feed")).toEqual([]);
  });

  test("named HTML entities in content are decoded; long text is cut", () => {
    const body = "word ".repeat(5000);
    const [item] = feedItems(`<rss><channel><item><title>Caf&amp;eacute;&amp;nbsp;notes</title>
      <link>https://a.example.com/x</link>
      <content:encoded><![CDATA[<p>Wait&hellip; it&rsquo;s&nbsp;done &mdash; ok.</p><p>${body}</p>]]></content:encoded>
    </item></channel></rss>`);
    expect(item!.title).toBe("Caf&eacute; notes");
    expect(item!.markdown!.startsWith("Wait… it’s done — ok.\n\n")).toBe(true);
    expect(item!.markdown!.length).toBe(20_000);
  });

  test("malformed XML does not throw past the feed check: broken entries are skipped", () => {
    const xml = `<rss><channel>
      <item><title>Good</title><link>https://a.example.com/good</link></item>
      <item><title>Unclosed<link>https://a.example.com/bad</link>
    </channel>`;
    expect(feedItems(xml).map((i) => i.title)).toEqual(["Good"]);
    expect(() => feedItems('{"not":"xml"}')).toThrow();
  });
});

describe("rss.pull", () => {
  test("reads the feed and resolves its relative links against it", async () => {
    const url = "https://news.example.com/technology/rss.xml";
    const { ctx, asked } = context({ [url]: RSS2 });
    const items = await rss.pull!({ url: ` ${url} ` }, ctx);
    expect(asked).toEqual([url]);
    expect(items.find((i) => i.title === "Relative link")!.link).toBe(
      "https://news.example.com/articles/relative",
    );
  });

  test("fails gracefully: not https, not found, a web page, a server error", async () => {
    const { ctx } = context({
      "https://a.example.com/page": "<!DOCTYPE html><html><head><title>Blog</title></head></html>",
      "https://a.example.com/down": 500,
    });
    await expect(rss.pull!({}, ctx)).rejects.toThrow(/https/);
    await expect(rss.pull!({ url: "ftp://a.example.com/feed" }, ctx)).rejects.toThrow(/https/);
    await expect(rss.pull!({ url: "https://a.example.com/none" }, ctx)).rejects.toThrow(/nothing/);
    await expect(rss.pull!({ url: "https://a.example.com/page" }, ctx)).rejects.toThrow(
      /not an RSS or Atom feed/,
    );
    await expect(rss.pull!({ url: "https://a.example.com/down" }, ctx)).rejects.toThrow("(500)");
  });

  test("describe names the feed's host, or says RSS feed", () => {
    expect(rss.describe!({ url: "https://news.example.com/rss.xml" })).toBe(
      "Feed from news.example.com",
    );
    expect(rss.describe!({ url: "not a url" })).toBe("RSS feed");
  });
});

describe("what a feed cannot put in a page", () => {
  const one = (inner: string) =>
    feedItems(
      `<rss><channel><item><title>T</title><link>https://a.example.com/x</link>${inner}</item></channel></rss>`,
    )[0]!;

  test("text that looks like Markdown or HTML stays text", () => {
    const item = one(
      "<description><![CDATA[<p>[click](javascript:alert(1)) ![[Secret]] &lt;script&gt;x&lt;/script&gt;</p>]]></description>",
    );
    expect(item.markdown).toBe(
      "\\[click\\](javascript:alert(1)) !\\[\\[Secret\\]\\] \\<script\\>x\\</script\\>",
    );
  });

  test("an image address that could end the Markdown image early is not used", () => {
    expect(one('<media:thumbnail url="https://i.example.com/a).jpg"/>').image).toBeUndefined();
    expect(
      one('<media:thumbnail url="https://i.example.com/a&quot;b.jpg"/>').image,
    ).toBeUndefined();
    expect(one('<itunes:image href="https://i.example.com/a b.jpg"/>').image).toBeUndefined();
    expect(one('<itunes:image href="https://i.example.com/ok.jpg"/>').image).toBe(
      "https://i.example.com/ok.jpg",
    );
  });

  test("titles stay plain in properties, escaped only in the image's alt text", () => {
    const item = feedItems(
      `<rss><channel><item><title>*Big* news_today #1</title><link>https://a.example.com/x</link>
        <media:thumbnail url="https://i.example.com/a.jpg"/></item></channel></rss>`,
    )[0]!;
    expect(item.title).toBe("*Big* news_today #1");
    expect(item.markdown).toBe("![\\*Big\\* news\\_today \\#1](https://i.example.com/a.jpg)");
  });

  test("homepage is the feed's address only when it is https", () => {
    expect(rss.homepage!({ url: "https://a.example.com/feed" })).toBe("https://a.example.com/feed");
    expect(rss.homepage!({ url: "javascript:alert(1)" })).toBeNull();
    expect(rss.homepage!({ url: "http://a.example.com/feed" })).toBeNull();
    expect(rss.homepage!({})).toBeNull();
  });
});
