// Open Library (openlibrary.org): books by title or author, with cover, author, first publication
// year, subjects as genres and page count. No key; it sends CORS headers, so it works everywhere.
import { defineSource } from "@lydie/plugin-api/sources";
import type { SourceItem } from "@lydie/plugin-api/sources";

import { getJson, posterMarkdown } from "./http.ts";

type Doc = {
  key?: string;
  title?: string;
  author_name?: string[];
  first_publish_year?: number;
  cover_i?: number;
  subject?: string[];
  number_of_pages_median?: number;
};

// Subjects that are about the edition or the shelf, not the book.
const NOT_GENRES = [
  "accessible",
  "award",
  "bestseller",
  "daisy",
  "in library",
  "large type",
  "lending",
  "new york times",
  "open library",
  "overdrive",
  "reading level",
  "reviewed",
  "translations",
];

// Subjects as a few genres: short, plain ones ("Science fiction"), not "Dune (Imaginary place)",
// "Fiction, science fiction, general" or "nyt:hardcover-fiction=2008-01-01".
export function genresOf(subjects: readonly string[] | undefined, max = 4): string[] {
  const out: string[] = [];
  const seen = new Set<string>();
  for (const raw of subjects ?? []) {
    const s = raw.trim();
    if (!s || s.length > 24 || /[,():=\d/]/.test(s)) continue;
    const key = s.toLowerCase().replace(/-/g, " ");
    if (seen.has(key) || NOT_GENRES.some((word) => key.includes(word))) continue;
    seen.add(key);
    out.push(s[0]!.toUpperCase() + s.slice(1));
    if (out.length >= max) break;
  }
  return out;
}

export function openLibraryItems(docs: readonly Doc[]): SourceItem[] {
  return docs.flatMap((d) => {
    if (!d.key || !d.title) return [];
    // Open Library answers -1 for "no cover" in some results.
    const cover =
      d.cover_i && d.cover_i > 0 ? `https://covers.openlibrary.org/b/id/${d.cover_i}-L.jpg` : null;
    const author =
      (d.author_name ?? [])
        .map((name) => name.trim())
        .filter(Boolean)
        .slice(0, 3)
        .join(", ") || null;
    const genres = genresOf(d.subject);
    return [
      {
        link: `https://openlibrary.org${d.key}`,
        title: d.title,
        values: {
          Cover: cover ? [cover] : null,
          Author: author,
          Year: d.first_publish_year ?? null,
          Genres: genres.length ? genres : null,
          Pages: d.number_of_pages_median ?? null,
        },
        markdown: posterMarkdown(cover, d.title),
        subtitle: [author, d.first_publish_year].filter(Boolean).join(" · "),
        ...(cover ? { image: cover.replace("-L.jpg", "-M.jpg") } : {}),
      },
    ];
  });
}

export const openLibrary = defineSource({
  id: "open-library",
  name: "Open Library",
  description: "Books: look them up by title to add cover, author, year and genres.",
  kind: "lookup",
  settings: [],
  fields: [
    { key: "Cover", name: "Cover", type: "files", card: false },
    { key: "Author", name: "Author", type: "text" },
    { key: "Year", name: "Year", type: "number" },
    { key: "Genres", name: "Genres", type: "multiSelect" },
    { key: "Pages", name: "Pages", type: "number", card: false },
  ],
  cover: "Cover",
  board: {
    name: "Shelf",
    groupBy: "Status",
    options: ["To read", "Reading", "Read"],
    coverStyle: "book",
  },
  list: { name: "Bookshelf" },
  defaults: { Status: "To read" },
  describe: () => "Books from Open Library",
  homepage: () => "https://openlibrary.org",
  async search(query, _settings, ctx) {
    const q = query.trim();
    if (!q) return [];
    const fields =
      "key,title,author_name,first_publish_year,cover_i,subject,number_of_pages_median";
    const url = `https://openlibrary.org/search.json?q=${encodeURIComponent(q)}&limit=10&fields=${fields}`;
    const { docs } = await getJson<{ docs?: Doc[] }>(ctx, url, "Open Library");
    return openLibraryItems(docs ?? []);
  },
});
