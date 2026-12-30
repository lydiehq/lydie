import { describe, expect, test } from "bun:test";

import {
  decodeXml,
  entryLink,
  firstImage,
  htmlToText,
  markdownText,
  MAX_FEED_ENTRIES,
  parseFeed,
  safeUrl,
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

describe("markdownText", () => {
  test("keeps feed text from becoming links, images, embeds or HTML", () => {
    const text = htmlToText(
      "<p>&lt;script&gt;alert(1)&lt;/script&gt; [x](https://evil.example) ![t](https://t.example/p.gif) ![[Secret]] &amp;lt;</p>",
    );
    expect(text).toContain("<script>");
    const md = markdownText(text);
    expect(md).toBe(
      "\\<script\\>alert(1)\\</script\\> \\[x\\](https://evil.example) !\\[t\\](https://t.example/p.gif) !\\[\\[Secret\\]\\] \\&lt;",
    );
    expect(md).not.toMatch(/(^|[^\\])[<[]/);
  });

  test("escapes block starts, code, emphasis, tags and doubled marks, and leaves prose alone", () => {
    expect(markdownText("# Heading\n> quote\n- item\n+ item\n1. one\n    code\n===\n~~~")).toBe(
      "\\# Heading\n\\> quote\n\\- item\n\\+ item\n1\\. one\ncode\n\\=\\=\\=\n\\~\\~\\~",
    );
    expect(markdownText("`x` *a* _b_ ==hi== ~~no~~ %%c%% $x$ #tag a|b")).toBe(
      "\\`x\\` \\*a\\* \\_b\\_ \\=\\=hi\\=\\= \\~\\~no\\~\\~ \\%\\%c\\%\\% \\$x\\$ \\#tag a\\|b",
    );
    expect(markdownText("Fish & Chips: 5 = 5, 3 - 1, see https://example.com.")).toBe(
      "Fish & Chips: 5 = 5, 3 - 1, see https://example.com.",
    );
    expect(markdownText("a\r# b")).toBe("a\n\\# b");
  });
});

describe("addresses", () => {
  test("firstImage takes only an https address that cannot leave ![](…)", () => {
    expect(
      firstImage('<img src="https://x.example/a.jpg)![](https://t.example/p.gif">'),
    ).toBeNull();
    expect(firstImage('<img src="https://x.example/a b.jpg">')).toBeNull();
    expect(firstImage('<img src="https://x.example/a\n.jpg">')).toBeNull();
    expect(firstImage('<img src="https://x.example/&lt;b&gt;.jpg">')).toBeNull();
    expect(firstImage('<img src="javascript:alert(1)">')).toBeNull();
    expect(firstImage("<IMG alt=\"a\" SRC='https://x.example/a.jpg'>")).toBe(
      "https://x.example/a.jpg",
    );
  });

  test("safeUrl", () => {
    expect(safeUrl("http://x.example/a")).toBe("http://x.example/a");
    expect(safeUrl("http://x.example/a", { httpsOnly: true })).toBeNull();
    expect(safeUrl("https://en.wikipedia.org/wiki/Heat_(1995_film)")).not.toBeNull();
    expect(
      safeUrl("https://en.wikipedia.org/wiki/Heat_(1995_film)", { inMarkdown: true }),
    ).toBeNull();
    expect(safeUrl("data:text/html,hi")).toBeNull();
    expect(safeUrl("/relative")).toBeNull();
  });

  test("an Atom link must be http(s), like an RSS link", () => {
    const [e] = parseFeed(`<feed><entry>
      <link href="javascript:alert(1)"/><link rel="alternate" href="https://example.com/ok"/>
    </entry><entry><link href="data:text/html,x"/></entry></feed>`);
    expect(entryLink(e!)).toBe("https://example.com/ok");
    expect(
      entryLink(parseFeed(`<feed><entry><link href="data:text/html,x"/></entry></feed>`)[0]!),
    ).toBeNull();
    expect(
      entryLink(parseFeed("<rss><item><link>javascript:alert(1)</link></item></rss>")[0]!),
    ).toBeNull();
  });
});

describe("large and broken feeds", () => {
  const fast = (xml: string) => {
    const started = cpuMs();
    const entries = parseFeed(xml);
    for (const e of entries) {
      e.get("title");
      e.get("description");
      e.attr("enclosure", "url");
      entryLink(e);
      htmlToText(e.get("description"));
      firstImage(e.get("description"));
    }
    return cpuMs() - started;
  };
  const twoMb = (unit: string) => unit.repeat(Math.ceil((2 * 1024 * 1024) / unit.length));

  // Tens of milliseconds each on an idle machine. The limit is for backtracking, which takes
  // far longer on this much. Of processor time, which a busy machine does not add to.
  const LINEAR_MS = 3000;

  test("2 MB of unterminated tags parse in linear time", () => {
    expect(fast("<rss>" + twoMb("<item>"))).toBeLessThan(LINEAR_MS);
    expect(fast("<rss>" + twoMb("<item><title>"))).toBeLessThan(LINEAR_MS);
    expect(fast("<rss><item>" + twoMb('<title <link <enclosure url="') + "</item>")).toBeLessThan(
      LINEAR_MS,
    );
    expect(fast("<rss><item>" + twoMb('<![CDATA[<img src="&amp') + "</item>")).toBeLessThan(
      LINEAR_MS,
    );
    expect(htmlBench("<p>" + twoMb("<a <script x   ") + "</p>")).toBeLessThan(LINEAR_MS);
  }, 20_000);

  test("reads at most MAX_FEED_ENTRIES entries", () => {
    const xml = "<rss>" + "<item><title>t</title></item>".repeat(MAX_FEED_ENTRIES + 10) + "</rss>";
    expect(parseFeed(xml)).toHaveLength(MAX_FEED_ENTRIES);
  });

  test("an unterminated item does not hide the ones after it", () => {
    const entries = parseFeed(
      "<rss><entry><item><title>a</title></item><item><title>b</title></item></rss>",
    );
    expect(entries.map((e) => e.get("title"))).toEqual(["a", "b"]);
  });
});

function htmlBench(html: string) {
  const started = cpuMs();
  markdownText(htmlToText(html));
  return cpuMs() - started;
}

function cpuMs() {
  const { user, system } = process.cpuUsage();
  return (user + system) / 1000;
}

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
