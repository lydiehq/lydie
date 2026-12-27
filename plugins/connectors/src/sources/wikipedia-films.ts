// Films from Wikipedia and Wikidata: English Wikipedia's search, limited to articles with a film
// infobox, gives the title, poster and a line about the film; Wikidata gives director, genres,
// release year and running time. No key; both send CORS headers (`origin=*`), so it works
// everywhere. Posters are the article's lead image (often non-free, `pilicense=any`), linked from
// upload.wikimedia.org, not copied.
import { defineSource, markdownText } from "@lydie/plugin-api/sources";
import type { SourceItem } from "@lydie/plugin-api/sources";

import { joinBlocks, posterMarkdown } from "./http.ts";
import {
  articleLink,
  cleanImage,
  earliestYear,
  entities,
  itemIds,
  linkedLabels,
  searchPages,
  values,
} from "./wikipedia.ts";
import type { EntitiesAnswer, Entity, SearchAnswer } from "./wikipedia.ts";

const DIRECTOR = "P57";
const GENRE = "P136";
const DURATION = "P2047";
const MINUTE = "http://www.wikidata.org/entity/Q7727";

// "Dune (2021 film)", "Dragon (2011 Hong Kong film)" → "Dune", "Dragon".
export const filmTitle = (title: string) =>
  title.replace(/\s+\((?:\d{4} )?(?:[\w-]+ ){0,3}film\)$/i, "");

// "science fiction film" → "Science fiction".
export const genreName = (label: string) => {
  const s = label.replace(/\s+film$/i, "").trim();
  return s ? s[0]!.toUpperCase() + s.slice(1) : s;
};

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
      link: articleLink(page.title),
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
    const search = await searchPages(ctx, q, "Infobox film");
    const ids = (search.query?.pages ?? []).flatMap((p) => p.pageprops?.wikibase_item ?? []);
    const claims = await entities(ctx, ids, "claims");
    const labels = await linkedLabels(ctx, claims, (e) => [
      ...itemIds(e, DIRECTOR),
      ...itemIds(e, GENRE),
    ]);
    return wikipediaFilmItems(search, claims, labels);
  },
});
