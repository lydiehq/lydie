import type { SourceDef } from "@lydie/plugin-api/sources";

import { itunesAlbums } from "./itunes-albums.ts";
import { letterboxd } from "./letterboxd.ts";
import { openLibrary } from "./open-library.ts";
import { rss } from "./rss.ts";
import { wikipediaFilms } from "./wikipedia-films.ts";
import { wikipediaGames } from "./wikipedia-games.ts";
import { zotero } from "./zotero.ts";

// The built-in connectors, in the order the connect dialog lists them.
export const SOURCES: readonly SourceDef[] = [
  openLibrary,
  wikipediaFilms,
  wikipediaGames,
  itunesAlbums,
  zotero,
  letterboxd,
  rss,
];

export const sourceById = (id: string | null | undefined) =>
  SOURCES.find((s) => s.id === id) ?? null;
