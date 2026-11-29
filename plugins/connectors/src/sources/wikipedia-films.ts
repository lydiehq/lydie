// Films from Wikipedia and Wikidata: English Wikipedia's search, limited to articles with a film
// infobox, gives the title, poster and a line about the film; Wikidata gives director, genres,
// release year and running time. No key; both send CORS headers (`origin=*`), so it works
// everywhere. Posters are the article's lead image (often non-free, `pilicense=any`), linked from
// upload.wikimedia.org, not copied.
import { defineSource, markdownText } from "@lydie/plugin-api/sources";
import type { SourceContext, SourceItem } from "@lydie/plugin-api/sources";

import { getJson, joinBlocks, posterMarkdown } from "./http.ts";

type Page = {
  pageid: number;
  title: string;
  index?: number;
  description?: string;
  thumbnail?: { source: string };
  pageprops?: { wikibase_item?: string };
};
type SearchAnswer = { query?: { pages?: Page[] } };

type Claim = { mainsnak: { datavalue?: { value: unknown } | null } };
type Entity = {
  id: string;
  claims?: Record<string, Claim[]>;
  labels?: Record<string, { value: string }>;
};
type EntitiesAnswer = { entities?: Record<string, Entity> };

const DIRECTOR = "P57";
const GENRE = "P136";
const PUBLISHED = "P577";
const DURATION = "P2047";
const MINUTE = "http://www.wikidata.org/entity/Q7727";

const values = (e: Entity | undefined, p: string) =>
  (e?.claims?.[p] ?? []).map((c) => c.mainsnak.datavalue?.value).filter((v) => v != null);

const itemIds = (e: Entity | undefined, p: string) =>
  values(e, p).flatMap((v) => {
    const id = (v as { id?: unknown }).id;
    return typeof id === "string" ? [id] : [];
  });

// "Dune (2021 film)", "Dragon (2011 Hong Kong film)" → "Dune", "Dragon".
export const filmTitle = (title: string) =>
  title.replace(/\s+\((?:\d{4} )?(?:[\w-]+ ){0,3}film\)$/i, "");

// "science fiction film" → "Science fiction".
export const genreName = (label: string) => {
  const s = label.replace(/\s+film$/i, "").trim();
  return s ? s[0]!.toUpperCase() + s.slice(1) : s;
};

function earliestYear(e: Entity | undefined): number | null {
  const years = values(e, PUBLISHED).flatMap((v) => {
    const time = (v as { time?: unknown }).time;
    const m = typeof time === "string" ? /^\+?(\d{4})-/.exec(time) : null;
    return m ? [Number(m[1])] : [];
  });
  return years.length ? Math.min(...years) : null;
}

function minutes(e: Entity | undefined): number | null {
  for (const v of values(e, DURATION)) {
    const q = v as { amount?: string; unit?: string };
    if (q.unit === MINUTE && q.amount) {
      const n = Math.round(Number(q.amount));
      if (Number.isFinite(n) && n > 0) return n;
    }
  }
  return null;
}

// A thumbnail address without Wikimedia's tracking query.
const cleanImage = (url: string | undefined) =>
  url?.startsWith("https://") ? url.replace(/\?utm_[^#]*$/, "") : null;

export function wikipediaFilmItems(
  search: SearchAnswer,
  claims: EntitiesAnswer,
  labels: EntitiesAnswer,
): SourceItem[] {
  const pages = [...(search.query?.pages ?? [])].sort((a, b) => (a.index ?? 0) - (b.index ?? 0));
  const label = (id: string) => labels.entities?.[id]?.labels?.en?.value ?? null;
  return pages.map((page) => {
    const entity = page.pageprops?.wikibase_item
      ? claims.entities?.[page.pageprops.wikibase_item]
      : undefined;
    const title = filmTitle(page.title);
    const poster = cleanImage(page.thumbnail?.source);
    // Wikipedia's own line ("2024 film by …") says the release year; Wikidata lists every
    // premiere and festival date, so its earliest is the fallback.
    const described = /\b((?:18|19|20)\d{2})\b.*\bfilm\b/i.exec(page.description ?? "");
    const year = described ? Number(described[1]) : earliestYear(entity);
    const directors = itemIds(entity, DIRECTOR).flatMap((id) => label(id) ?? []);
    const genres = [
      ...new Set(
        itemIds(entity, GENRE).flatMap((id) => (label(id) ? [genreName(label(id)!)] : [])),
      ),
    ].slice(0, 5);
    const director = directors.length ? directors.slice(0, 3).join(", ") : null;
    return {
      link: `https://en.wikipedia.org/wiki/${encodeURIComponent(page.title.replace(/ /g, "_"))}`,
      title,
      values: {
        Poster: poster ? [poster] : null,
        Year: year,
        Genres: genres.length ? genres : null,
        Director: director,
        Runtime: minutes(entity),
      },
      markdown: joinBlocks(
        posterMarkdown(poster, title),
        page.description ? markdownText(page.description) : null,
      ),
      subtitle: [year, director].filter(Boolean).join(" · ") || (page.description ?? ""),
      ...(poster ? { image: poster } : {}),
    };
  });
}

const WIKIPEDIA = "https://en.wikipedia.org/w/api.php";
const WIKIDATA = "https://www.wikidata.org/w/api.php";

async function entities(ctx: SourceContext, ids: readonly string[], props: string) {
  if (ids.length === 0) return {};
  const url =
    `${WIKIDATA}?action=wbgetentities&format=json&origin=*&props=${props}&languages=en` +
    `&ids=${ids.slice(0, 50).map(encodeURIComponent).join("%7C")}`;
  return getJson<EntitiesAnswer>(ctx, url, "Wikidata");
}

export const wikipediaFilms = defineSource({
  id: "wikipedia-films",
  name: "Films (Wikipedia)",
  description: "Films: look them up by title to add poster, year, genres and director.",
  kind: "lookup",
  settings: [],
  fields: [
    { key: "Poster", name: "Poster", type: "files", card: false },
    { key: "Year", name: "Year", type: "number" },
    { key: "Genres", name: "Genres", type: "multiSelect" },
    { key: "Director", name: "Director", type: "text" },
    { key: "Runtime", name: "Runtime", type: "number", card: false },
  ],
  cover: "Poster",
  board: {
    name: "Watchlist",
    groupBy: "Status",
    options: ["Want to watch", "Watched"],
    coverStyle: "cassette",
  },
  list: { name: "Tapes" },
  defaults: { Status: "Want to watch" },
  describe: () => "Films from Wikipedia",
  homepage: () => null,
  async search(query, _settings, ctx) {
    const q = query.trim();
    if (!q) return [];
    const search = await getJson<SearchAnswer>(
      ctx,
      `${WIKIPEDIA}?action=query&format=json&formatversion=2&origin=*&generator=search` +
        `&gsrsearch=${encodeURIComponent(`${q} hastemplate:"Infobox film"`)}&gsrlimit=8` +
        "&prop=pageimages%7Cpageprops%7Cdescription&piprop=thumbnail&pithumbsize=600" +
        "&pilicense=any&ppprop=wikibase_item",
      "Wikipedia",
    );
    const ids = (search.query?.pages ?? []).flatMap((p) => p.pageprops?.wikibase_item ?? []);
    const claims = await entities(ctx, ids, "claims");
    const linked = new Set<string>();
    for (const e of Object.values(claims.entities ?? {})) {
      for (const id of [...itemIds(e, DIRECTOR), ...itemIds(e, GENRE)]) linked.add(id);
    }
    const labels = await entities(ctx, [...linked], "labels");
    return wikipediaFilmItems(search, claims, labels);
  },
});
