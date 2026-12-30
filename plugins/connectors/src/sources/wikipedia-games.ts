// Games from Wikipedia and Wikidata: English Wikipedia's search, limited to articles with a video
// game infobox, gives the title, cover and a line about the game; Wikidata gives developer,
// genres, platforms and release year. Covers are the article's lead image, linked not copied.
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
} from "./wikipedia.ts";
import type { EntitiesAnswer, SearchAnswer } from "./wikipedia.ts";

const DEVELOPER = "P178";
const GENRE = "P136";
const PLATFORM = "P400";

// "Hades (video game)", "Prey (2017 video game)" → "Hades", "Prey".
export const gameTitle = (title: string) => title.replace(/\s+\((?:\d{4} )?video game\)$/i, "");

// "role-playing video game", "action-adventure game" → "Role-playing", "Action-adventure".
export const gameGenre = (label: string) => {
  const s = label.replace(/\s+(?:video )?game$/i, "").trim();
  return s ? s[0]!.toUpperCase() + s.slice(1) : s;
};

export function wikipediaGameItems(
  search: SearchAnswer,
  claims: EntitiesAnswer,
  labels: EntitiesAnswer,
): SourceItem[] {
  const pages = [...(search.query?.pages ?? [])].sort((a, b) => (a.index ?? 0) - (b.index ?? 0));
  const label = (id: string) => labels.entities?.[id]?.labels?.en?.value ?? null;
  const named = (ids: readonly string[], max: number, name = (s: string) => s) =>
    [...new Set(ids.flatMap((id) => (label(id) ? [name(label(id)!)] : [])))].slice(0, max);
  return pages.map((page) => {
    const entity = page.pageprops?.wikibase_item
      ? claims.entities?.[page.pageprops.wikibase_item]
      : undefined;
    const title = gameTitle(page.title);
    const cover = cleanImage(page.thumbnail?.source);
    // Wikidata lists every port and re-release, so Wikipedia's own line says the year first.
    const described = /\b((?:19|20)\d{2})\b.*\bgames?\b/i.exec(page.description ?? "");
    const year = described ? Number(described[1]) : earliestYear(entity);
    const developers = named(itemIds(entity, DEVELOPER), 2);
    const genres = named(itemIds(entity, GENRE), 4, gameGenre);
    const platforms = named(itemIds(entity, PLATFORM), 6);
    const developer = developers.length ? developers.join(", ") : null;
    return {
      link: articleLink(page.title),
      title,
      values: {
        Cover: cover ? [cover] : null,
        Year: year,
        Genres: genres.length ? genres : null,
        Developer: developer,
        Platforms: platforms.length ? platforms : null,
      },
      markdown: joinBlocks(
        posterMarkdown(cover, title),
        page.description ? markdownText(page.description) : null,
      ),
      subtitle: [year, developer].filter(Boolean).join(" · ") || (page.description ?? ""),
      ...(cover ? { image: cover } : {}),
    };
  });
}

export const wikipediaGames = defineSource({
  id: "wikipedia-games",
  name: "Games (Wikipedia)",
  description: "Games: look them up by title to add cover, year, genres and developer.",
  kind: "lookup",
  settings: [],
  fields: [
    { key: "Cover", name: "Cover", type: "files", card: false },
    { key: "Year", name: "Year", type: "number" },
    { key: "Genres", name: "Genres", type: "multiSelect" },
    { key: "Developer", name: "Developer", type: "text" },
    { key: "Platforms", name: "Platforms", type: "multiSelect", card: false },
  ],
  cover: "Cover",
  board: {
    name: "Backlog",
    groupBy: "Status",
    options: ["Want to play", "Playing", "Played"],
    coverStyle: "book",
  },
  list: { name: "Shelf" },
  defaults: { Status: "Want to play" },
  describe: () => "Games from Wikipedia",
  homepage: () => null,
  async search(query, _settings, ctx) {
    const q = query.trim();
    if (!q) return [];
    const search = await searchPages(ctx, q, "Infobox video game");
    const ids = (search.query?.pages ?? []).flatMap((p) => p.pageprops?.wikibase_item ?? []);
    const claims = await entities(ctx, ids, "claims");
    const labels = await linkedLabels(ctx, claims, (e) => [
      ...itemIds(e, DEVELOPER),
      ...itemIds(e, GENRE),
      ...itemIds(e, PLATFORM),
    ]);
    return wikipediaGameItems(search, claims, labels);
  },
});
