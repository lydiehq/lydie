// Any RSS or Atom feed: a blog, a podcast, a Goodreads shelf, a YouTube channel. One page per
// entry, with its date, author and image; the entry's text becomes the page's text.
import {
  defineSource,
  entryLink,
  firstImage,
  htmlToText,
  parseFeed,
} from "@lydie/plugin-api/sources";
import type { FeedEntry, SourceItem } from "@lydie/plugin-api/sources";

import { getText, isoDate, joinBlocks, posterMarkdown, SourceError } from "./http.ts";

function imageOf(entry: FeedEntry): string | null {
  for (const [tag, attr] of [
    ["media:thumbnail", "url"],
    ["media:content", "url"],
    ["enclosure", "url"],
    ["itunes:image", "href"],
  ] as const) {
    const url = entry.attr(tag, attr);
    if (url && /^https:\/\//.test(url)) {
      // An enclosure may be the episode's audio.
      const type = tag === "enclosure" ? entry.attr(tag, "type") : "image/";
      if (!type || type.startsWith("image/")) return url;
    }
  }
  return firstImage(
    entry.get("content:encoded") ?? entry.get("description") ?? entry.get("content"),
  );
}

export function feedItems(xml: string): SourceItem[] {
  const items: SourceItem[] = [];
  for (const entry of parseFeed(xml)) {
    const link = entryLink(entry);
    const title = htmlToText(entry.get("title"));
    if (!link || !title) continue;
    const image = imageOf(entry);
    const published = isoDate(
      entry.get("pubDate") ??
        entry.get("published") ??
        entry.get("updated") ??
        entry.get("dc:date"),
    );
    const author =
      entry.get("dc:creator") ??
      entry
        .get("author")
        ?.replace(/<[^>]+>/g, " ")
        .trim() ??
      null;
    const text = htmlToText(
      entry.get("content:encoded") ??
        entry.get("description") ??
        entry.get("summary") ??
        entry.get("content"),
    );
    items.push({
      link,
      title,
      values: {
        Published: published,
        Author: author ? author.replace(/\s+/g, " ").slice(0, 200) : null,
        Image: image ? [image] : null,
      },
      markdown: joinBlocks(posterMarkdown(image, title), text.slice(0, 20_000)),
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
  homepage: (s) => s.url ?? null,
  async pull(settings, ctx) {
    const url = (settings.url ?? "").trim();
    if (!/^https:\/\//.test(url)) throw new SourceError("A feed address starts with https://.");
    const xml = await getText(ctx, url, "The feed");
    try {
      return feedItems(xml);
    } catch {
      throw new SourceError("That address is not an RSS or Atom feed.");
    }
  },
});
