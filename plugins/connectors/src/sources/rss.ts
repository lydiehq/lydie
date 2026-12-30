// Any RSS or Atom feed: a blog, a podcast, a Goodreads shelf, a YouTube channel. One page per
// entry, with its date, author and image; the entry's text becomes the page's text.
import { cutText } from "@lydie/plugin-api";
import {
  decodeXml,
  defineSource,
  entryLink,
  firstImage,
  htmlToText,
  markdownText,
  parseFeed,
  safeUrl,
} from "@lydie/plugin-api/sources";
import type { FeedEntry, SourceItem } from "@lydie/plugin-api/sources";

import { getText, htmlEntities, isoDate, joinBlocks, posterMarkdown, SourceError } from "./http.ts";

function imageOf(entry: FeedEntry): string | null {
  for (const [tag, attr] of [
    ["media:thumbnail", "url"],
    ["media:content", "url"],
    ["enclosure", "url"],
    ["itunes:image", "href"],
  ] as const) {
    // It goes into the page's Markdown: https, and nothing that could end `![](…)` early.
    const url = safeUrl(entry.attr(tag, attr), { httpsOnly: true, inMarkdown: true });
    if (url) {
      // An enclosure may be the episode's audio, media:content a video (YouTube's is Flash).
      const type =
        tag === "enclosure" || tag === "media:content"
          ? (entry.attr(tag, "type") ??
            (entry.attr(tag, "medium") === "image" ? "image/" : entry.attr(tag, "medium")))
          : "image/";
      if (!type || type.startsWith("image/")) return url;
    }
  }
  return firstImage(
    entry.get("content:encoded") ?? entry.get("description") ?? entry.get("content"),
  );
}

// The entry's address, a relative one ("/posts/1", RSS <link> or Atom <link href>) resolved
// against `base` (the feed's address); null without one, so no page gets a Link that leads nowhere.
function linkOf(entry: FeedEntry, base: string | undefined): string | null {
  const link = entryLink(entry);
  if (link && /^https?:\/\//i.test(link)) return link;
  if (!base) return null;
  const candidates = [link, entry.get("link")];
  for (const m of entry.xml.matchAll(/<link\b([^<>]*)>/g)) {
    const rel = /\srel\s*=\s*["']([^"']*)["']/.exec(m[1]!)?.[1] ?? "alternate";
    const href = /\shref\s*=\s*["']([^"']*)["']/.exec(m[1]!)?.[1];
    if (href && rel === "alternate") candidates.push(decodeXml(href));
  }
  for (const candidate of candidates) {
    if (!candidate) continue;
    try {
      const url = new URL(candidate.trim(), base);
      const safe = safeUrl(url.href);
      if (safe) return safe;
    } catch {
      // Not an address; try the next.
    }
  }
  return null;
}

// An Atom <author> is <name>, <email>, <uri>; the name is the author.
function authorOf(entry: FeedEntry): string | null {
  const creator = entry.get("dc:creator");
  if (creator) return creator;
  const author = entry.get("author");
  if (!author) return null;
  const open = author.indexOf("<name>");
  const close = open < 0 ? -1 : author.indexOf("</name>", open + 6);
  const name = close < 0 ? author : author.slice(open + 6, close);
  return name.replace(/<[^<>]*>/g, " ").trim() || null;
}

// `base`: the feed's own address, for entries whose links are relative.
export function feedItems(xml: string, base?: string): SourceItem[] {
  const items: SourceItem[] = [];
  for (const entry of parseFeed(xml)) {
    const link = linkOf(entry, base);
    const title = htmlEntities(htmlToText(entry.get("title")));
    if (!link || !title) continue;
    const image = imageOf(entry);
    const published = isoDate(
      entry.get("pubDate") ??
        entry.get("published") ??
        entry.get("updated") ??
        entry.get("dc:date"),
    );
    const author = authorOf(entry);
    const text = htmlToText(
      entry.get("content:encoded") ??
        entry.get("description") ??
        entry.get("summary") ??
        entry.get("content"),
    )
      // Indented HTML would be indented (code) in Markdown.
      .replace(/^[ \t]+/gm, "");
    items.push({
      link,
      title,
      values: {
        Published: published,
        Author: author ? cutText(author.replace(/\s+/g, " "), 200) : null,
        Image: image ? [image] : null,
      },
      markdown: joinBlocks(
        posterMarkdown(image, title),
        markdownText(cutText(htmlEntities(text), 20_000)),
      ),
      ...(published ? { subtitle: published } : {}),
      ...(image ? { image } : {}),
    });
  }
  return items;
}

export const rss = defineSource({
  id: "rss",
  name: "RSS feed",
  description: "Any RSS or Atom feed: a page for every post or episode.",
  kind: "feed",
  needsNet: true,
  settings: [
    {
      key: "url",
      label: "Feed address",
      placeholder: "https://example.com/feed.xml",
      required: true,
    },
  ],
  fields: [
    { key: "Published", name: "Published", type: "date" },
    { key: "Author", name: "Author", type: "text" },
    { key: "Image", name: "Image", type: "files", card: false },
  ],
  cover: "Image",
  board: { name: "By month", groupBy: "Published", direction: "desc" },
  describe: (s) => {
    try {
      return `Feed from ${new URL(s.url ?? "").hostname}`;
    } catch {
      return "RSS feed";
    }
  },
  // Shown as a link: only an https address.
  homepage: (s) => safeUrl(s.url, { httpsOnly: true }),
  async pull(settings, ctx) {
    const url = (settings.url ?? "").trim();
    if (!url.startsWith("https://")) throw new SourceError("A feed address starts with https://.");
    const xml = await getText(ctx, url, "The feed");
    try {
      return feedItems(xml, url);
    } catch {
      throw new SourceError("That address is not an RSS or Atom feed.");
    }
  },
});
