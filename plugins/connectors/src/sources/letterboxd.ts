// Letterboxd: a member's diary from their public RSS feed (letterboxd.com/<username>/rss/), the
// latest 50 or so entries. Letterboxd's API is invite-only and the feed sends no CORS headers, so
// this runs where the shell fetches for the page (the desktop app).
import {
  defineSource,
  entryLink,
  firstImage,
  htmlToText,
  markdownText,
  parseFeed,
} from "@lydie/plugin-api/sources";
import type { SourceItem } from "@lydie/plugin-api/sources";

import { getText, htmlEntities, joinBlocks, posterMarkdown, SourceError } from "./http.ts";

const USERNAME = /^[A-Za-z0-9_]{1,40}$/;

// A film's diary link: rewatches add "/1/", "/2/"; one page per film.
export function filmLink(link: string): string {
  return link.replace(/(\/film\/[^/]+)\/\d+\/?$/, "$1/");
}

const yes = (text: string | null) => (text === null ? null : text.trim().toLowerCase() === "yes");

export function letterboxdItems(xml: string): SourceItem[] {
  const items: SourceItem[] = [];
  for (const entry of parseFeed(xml)) {
    // Lists and other posts in the feed have no film.
    const title = entry.get("letterboxd:filmTitle");
    const link = entryLink(entry);
    if (!title || !link) continue;
    const description = entry.get("description");
    const poster = firstImage(description);
    const year = Number(entry.get("letterboxd:filmYear"));
    const rating = Number(entry.get("letterboxd:memberRating"));
    // The description is the poster, the review if there is one (after "This review may contain
    // spoilers."), and "Watched on …".
    const review = htmlEntities(htmlToText(description))
      .split("\n")
      .map((line) => line.trim())
      .filter((line) => !/^(Watched on |This review may contain spoilers\.$)/.test(line))
      .join("\n")
      .replace(/\n{3,}/g, "\n\n")
      .trim();
    items.push({
      link: filmLink(link),
      title,
      values: {
        Poster: poster ? [poster] : null,
        Year: Number.isFinite(year) && year > 0 ? year : null,
        Rating: Number.isFinite(rating) && rating > 0 ? rating : null,
        Watched: entry.get("letterboxd:watchedDate"),
        Liked: yes(entry.get("letterboxd:memberLike")),
        Rewatch: yes(entry.get("letterboxd:rewatch")),
      },
      markdown: joinBlocks(posterMarkdown(poster, title), markdownText(review)),
      ...(Number.isFinite(year) && year > 0 ? { subtitle: String(year) } : {}),
      ...(poster ? { image: poster } : {}),
    });
  }
  return items;
}

export const letterboxd = defineSource({
  id: "letterboxd",
  name: "Letterboxd",
  description: "Your diary: films you log, with poster, rating and watch date.",
  kind: "feed",
  needsNet: true,
  settings: [
    {
      key: "username",
      label: "Letterboxd username",
      placeholder: "username",
      description: "From your profile’s address, letterboxd.com/username.",
      required: true,
    },
  ],
  fields: [
    { key: "Poster", name: "Poster", type: "files", card: false },
    { key: "Year", name: "Year", type: "number" },
    { key: "Rating", name: "Rating", type: "number" },
    { key: "Watched", name: "Watched", type: "date" },
    { key: "Liked", name: "Liked", type: "checkbox", card: false },
    { key: "Rewatch", name: "Rewatch", type: "checkbox", card: false },
  ],
  cover: "Poster",
  board: { name: "By rating", groupBy: "Rating", direction: "desc", coverStyle: "cassette" },
  list: { name: "Diary" },
  describe: (s) => `${s.username}’s diary on Letterboxd`,
  homepage: (s) => (s.username ? `https://letterboxd.com/${s.username}/films/diary/` : null),
  async pull(settings, ctx) {
    const username = (settings.username ?? "").trim().replace(/^@/, "");
    if (!USERNAME.test(username)) {
      throw new SourceError("A Letterboxd username has only letters, numbers and underscores.");
    }
    const xml = await getText(ctx, `https://letterboxd.com/${username}/rss/`, "Letterboxd");
    try {
      return letterboxdItems(xml);
    } catch {
      throw new SourceError(`Letterboxd has no public diary for “${username}”.`);
    }
  },
});
