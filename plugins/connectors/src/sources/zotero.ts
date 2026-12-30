// Zotero (zotero.org): the items of a public library, a group's or a person's, with authors, year,
// type, where it was published and tags; the abstract becomes the new page's text. No key, so
// private libraries answer 403; the API sends CORS headers, so it works everywhere.
import { defineSource, markdownText, safeUrl } from "@lydie/plugin-api/sources";
import type { SourceContext, SourceItem } from "@lydie/plugin-api/sources";

import { isoDate, SourceError } from "./http.ts";

type Creator = { creatorType?: string; firstName?: string; lastName?: string; name?: string };
type Item = {
  key?: string;
  links?: { alternate?: { href?: string } };
  data?: {
    itemType?: string;
    title?: string;
    creators?: Creator[];
    abstractNote?: string;
    publicationTitle?: string;
    bookTitle?: string;
    websiteTitle?: string;
    publisher?: string;
    date?: string;
    DOI?: string;
    url?: string;
    tags?: { tag?: string }[];
    dateAdded?: string;
  };
};

const PAGE = 100;
// Newest first; a library larger than this keeps its older items out until they are added here.
export const MAX_ITEMS = 500;
const NOT_REFERENCES = new Set(["attachment", "note", "annotation"]);

// "groups/2205533" from a group's address or number, "users/475425" from a user ID.
export function libraryOf(text: string): string | null {
  const t = text.trim();
  const group = /(?:^|\/)groups\/(\d+)/.exec(t) ?? /^group\s+(\d+)$/i.exec(t);
  if (group) return `groups/${group[1]}`;
  const user = /(?:^|\/)users\/(\d+)/.exec(t) ?? /^(\d+)$/.exec(t);
  return user ? `users/${user[1]}` : null;
}

// "journalArticle" → "Journal article".
export const typeName = (itemType: string) => {
  const words = itemType.replace(/([a-z])([A-Z])/g, "$1 $2").toLowerCase();
  return words[0]!.toUpperCase() + words.slice(1);
};

// Zotero keeps a little HTML in titles (<i>, <span class="nocase">).
const plain = (text: string) => text.replace(/<\/?[a-z][^>]*>/gi, "").trim();

function authorsOf(creators: readonly Creator[] | undefined): string | null {
  const all = creators ?? [];
  const authors = all.filter((c) => c.creatorType === "author");
  const names = (authors.length ? authors : all)
    .map((c) => (c.name ?? [c.firstName, c.lastName].filter(Boolean).join(" ")).trim())
    .filter(Boolean);
  if (names.length === 0) return null;
  return names.length > 3 ? `${names.slice(0, 3).join(", ")} et al.` : names.join(", ");
}

export function zoteroItems(items: readonly Item[]): SourceItem[] {
  return items.flatMap((item) => {
    const d = item.data;
    const link = safeUrl(item.links?.alternate?.href, { httpsOnly: true });
    if (!d || !link || !d.itemType || NOT_REFERENCES.has(d.itemType)) return [];
    const title = plain(d.title ?? "") || "Untitled";
    const authors = authorsOf(d.creators);
    const year = /\b(1[5-9]\d{2}|20\d{2})\b/.exec(d.date ?? "")?.[1];
    const doi = d.DOI?.trim().replace(/^https?:\/\/(?:dx\.)?doi\.org\//i, "");
    const url = safeUrl(doi ? `https://doi.org/${doi}` : d.url);
    const tags = [...new Set((d.tags ?? []).map((t) => (t.tag ?? "").trim()).filter(Boolean))];
    const abstract = d.abstractNote?.trim();
    return [
      {
        link,
        title,
        values: {
          Authors: authors,
          Year: year ? Number(year) : null,
          Type: typeName(d.itemType),
          Publication:
            plain(d.publicationTitle || d.bookTitle || d.websiteTitle || d.publisher || "") || null,
          URL: url,
          Tags: tags.length ? tags.slice(0, 8) : null,
          Added: isoDate(d.dateAdded),
        },
        ...(abstract ? { markdown: markdownText(abstract) } : {}),
        subtitle: [authors, year].filter(Boolean).join(" · "),
      },
    ];
  });
}

async function page(ctx: SourceContext, library: string, start: number): Promise<Item[]> {
  const url =
    `https://api.zotero.org/${library}/items/top?format=json&v=3&limit=${PAGE}&start=${start}` +
    "&sort=dateAdded&direction=desc";
  let res: Awaited<ReturnType<SourceContext["getText"]>>;
  try {
    res = await ctx.getText(url);
  } catch (error) {
    if (ctx.signal?.aborted) throw error;
    throw new SourceError("Could not reach Zotero. Check your connection and try again.");
  }
  if (res.status === 403) {
    throw new SourceError(
      "This Zotero library is private. Only public libraries can be connected for now.",
    );
  }
  if (res.status === 404) throw new SourceError("Zotero has no library with that number.");
  if (res.status === 429) throw new SourceError("Zotero asks to slow down. Try again in a minute.");
  if (res.status >= 400) throw new SourceError(`Zotero answered with an error (${res.status}).`);
  try {
    const items = JSON.parse(res.text) as unknown;
    if (Array.isArray(items)) return items as Item[];
  } catch {
    // falls through
  }
  throw new SourceError("Zotero sent something that is not a list of items.");
}

export const zotero = defineSource({
  id: "zotero",
  name: "Zotero",
  description: "A public library: its papers and books, with authors, year and tags.",
  kind: "feed",
  settings: [
    {
      key: "library",
      label: "Zotero library",
      placeholder: "zotero.org/groups/123456",
      description:
        "A group’s address or number, or your user ID (zotero.org/settings/security). " +
        "The library has to be public.",
      required: true,
    },
  ],
  fields: [
    { key: "Authors", name: "Authors", type: "text" },
    { key: "Year", name: "Year", type: "number" },
    { key: "Type", name: "Type", type: "select" },
    { key: "Publication", name: "Publication", type: "text", card: false },
    { key: "URL", name: "URL", type: "url", card: false },
    { key: "Tags", name: "Tags", type: "multiSelect", card: false },
    { key: "Added", name: "Added", type: "date", card: false },
  ],
  board: { name: "Reading list", groupBy: "Status", options: ["To read", "Reading", "Read"] },
  defaults: { Status: "To read" },
  describe: (s) => {
    const library = libraryOf(s.library ?? "");
    return library?.startsWith("groups/")
      ? `Zotero group ${library.slice("groups/".length)}`
      : "A Zotero library";
  },
  homepage: (s) => {
    const library = libraryOf(s.library ?? "");
    return library?.startsWith("groups/") ? `https://www.zotero.org/${library}` : null;
  },
  async pull(settings, ctx) {
    const library = libraryOf(settings.library ?? "");
    if (!library) {
      throw new SourceError(
        "Give a group’s address (zotero.org/groups/123456), its number, or your user ID.",
      );
    }
    const items: Item[] = [];
    for (let start = 0; start < MAX_ITEMS; start += PAGE) {
      const batch = await page(ctx, library, start);
      items.push(...batch);
      if (batch.length < PAGE) break;
    }
    return zoteroItems(items);
  },
});
