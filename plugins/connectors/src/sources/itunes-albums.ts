// Albums from Apple's catalogue search (itunes.apple.com/search): by title or artist, with cover,
// artist, release year, genre and track count. No key; it sends CORS headers, so it works
// everywhere. Covers are linked from Apple's image server, not copied.
import { defineSource, safeUrl } from "@lydie/plugin-api/sources";
import type { SourceItem } from "@lydie/plugin-api/sources";

import { getJson, posterMarkdown } from "./http.ts";

type Album = {
  collectionId?: number;
  collectionName?: string;
  artistName?: string;
  releaseDate?: string;
  primaryGenreName?: string;
  trackCount?: number;
  collectionViewUrl?: string;
  artworkUrl100?: string;
};

// The image server draws any size asked for in the address.
const sized = (url: string | undefined, size: number) =>
  url && /\/100x100bb\.(jpg|png)$/.test(url)
    ? safeUrl(url.replace(/\/100x100bb\./, `/${size}x${size}bb.`), { httpsOnly: true })
    : null;

// "Blue - Single", "Kid A - EP" → "Blue", "Kid A": the kind goes in the line under the title.
const KIND = /\s+-\s+(Single|EP)$/;

export function itunesAlbumItems(albums: readonly Album[]): SourceItem[] {
  return albums.flatMap((a) => {
    // Without the affiliate marker Apple appends.
    const link = safeUrl(a.collectionViewUrl?.replace(/\?.*$/, ""), { httpsOnly: true });
    if (!link || !a.collectionName) return [];
    const kind = KIND.exec(a.collectionName)?.[1];
    const title = a.collectionName.replace(KIND, "");
    const artist = a.artistName?.trim() || null;
    const year = /^(\d{4})/.exec(a.releaseDate ?? "")?.[1];
    const cover = sized(a.artworkUrl100, 600);
    const thumbnail = sized(a.artworkUrl100, 200);
    return [
      {
        link,
        title,
        values: {
          Cover: cover ? [cover] : null,
          Artist: artist,
          Year: year ? Number(year) : null,
          Genres: a.primaryGenreName ? [a.primaryGenreName] : null,
          Tracks: a.trackCount ?? null,
        },
        markdown: posterMarkdown(cover, title),
        subtitle: [artist, year, kind].filter(Boolean).join(" · "),
        ...(thumbnail ? { image: thumbnail } : {}),
      },
    ];
  });
}

export const itunesAlbums = defineSource({
  id: "itunes-albums",
  name: "Albums (Apple Music)",
  description: "Albums: look them up by title or artist to add cover, artist, year and genre.",
  kind: "lookup",
  settings: [],
  fields: [
    { key: "Cover", name: "Cover", type: "files", card: false },
    { key: "Artist", name: "Artist", type: "text" },
    { key: "Year", name: "Year", type: "number" },
    { key: "Genres", name: "Genres", type: "multiSelect" },
    { key: "Tracks", name: "Tracks", type: "number", card: false },
  ],
  cover: "Cover",
  board: { name: "Listening", groupBy: "Status", options: ["Want to hear", "Heard"] },
  list: { name: "Records" },
  defaults: { Status: "Want to hear" },
  describe: () => "Albums from Apple Music",
  homepage: () => null,
  async search(query, _settings, ctx) {
    const q = query.trim();
    if (!q) return [];
    const url = `https://itunes.apple.com/search?term=${encodeURIComponent(q)}&entity=album&limit=8`;
    const { results } = await getJson<{ results?: Album[] }>(ctx, url, "Apple Music");
    return itunesAlbumItems(results ?? []);
  },
});
