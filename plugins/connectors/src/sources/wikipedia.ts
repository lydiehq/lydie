// English Wikipedia's search limited to articles with one infobox, and Wikidata's claims and
// labels for what it finds: what the film and game lookups share. No key; both send CORS headers
// (`origin=*`).
import type { SourceContext } from "@lydie/plugin-api/sources";

import { getJson } from "./http.ts";

export type Page = {
  pageid: number;
  title: string;
  index?: number;
  description?: string;
  thumbnail?: { source: string };
  pageprops?: { wikibase_item?: string };
};
export type SearchAnswer = { query?: { pages?: Page[] } };

type Claim = { mainsnak: { datavalue?: { value: unknown } | null } };
export type Entity = {
  id: string;
  claims?: Record<string, Claim[]>;
  labels?: Record<string, { value: string }>;
};
export type EntitiesAnswer = { entities?: Record<string, Entity> };

const PUBLISHED = "P577";

export const values = (e: Entity | undefined, p: string) =>
  (e?.claims?.[p] ?? []).map((c) => c.mainsnak.datavalue?.value).filter((v) => v != null);

export const itemIds = (e: Entity | undefined, p: string) =>
  values(e, p).flatMap((v) => {
    const id = (v as { id?: unknown }).id;
    return typeof id === "string" ? [id] : [];
  });

export function earliestYear(e: Entity | undefined): number | null {
  const years = values(e, PUBLISHED).flatMap((v) => {
    const time = (v as { time?: unknown }).time;
    const m = typeof time === "string" ? /^\+?(\d{4})-/.exec(time) : null;
    return m ? [Number(m[1])] : [];
  });
  return years.length ? Math.min(...years) : null;
}

// A thumbnail address without Wikimedia's tracking query.
export const cleanImage = (url: string | undefined) =>
  url?.startsWith("https://") ? url.replace(/\?utm_[^#]*$/, "") : null;

const WIKIPEDIA = "https://en.wikipedia.org/w/api.php";
const WIKIDATA = "https://www.wikidata.org/w/api.php";

export async function entities(ctx: SourceContext, ids: readonly string[], props: string) {
  if (ids.length === 0) return {};
  const url =
    `${WIKIDATA}?action=wbgetentities&format=json&origin=*&props=${props}&languages=en` +
    `&ids=${ids.slice(0, 50).map(encodeURIComponent).join("%7C")}`;
  return getJson<EntitiesAnswer>(ctx, url, "Wikidata");
}

// The articles with `template` that match `query`, best first as `index` says.
export function searchPages(ctx: SourceContext, query: string, template: string) {
  return getJson<SearchAnswer>(
    ctx,
    `${WIKIPEDIA}?action=query&format=json&formatversion=2&origin=*&generator=search` +
      `&gsrsearch=${encodeURIComponent(`${query} hastemplate:"${template}"`)}&gsrlimit=8` +
      "&prop=pageimages%7Cpageprops%7Cdescription&piprop=thumbnail&pithumbsize=600" +
      "&pilicense=any&ppprop=wikibase_item",
    "Wikipedia",
  );
}

export const articleLink = (title: string) =>
  `https://en.wikipedia.org/wiki/${encodeURIComponent(title.replace(/ /g, "_"))}`;

// The labels of the entities `linked` picks out of each found entity's claims.
export async function linkedLabels(
  ctx: SourceContext,
  claims: EntitiesAnswer,
  linked: (e: Entity) => readonly string[],
) {
  const ids = new Set<string>();
  for (const e of Object.values(claims.entities ?? {})) for (const id of linked(e)) ids.add(id);
  return entities(ctx, [...ids], "labels");
}
