// Pages by what they say: titles and texts on this device at once, then what a hosted workspace's
// server finds in the texts that are not here.
import type { Properties, SearchHit } from "../../entities.ts";
import { jumpList } from "../../recents.ts";
import type { PageHit } from "../schema.ts";
import type { Wait } from "../screen.ts";
import { faceOf } from "./kind.ts";
import { placeLine, placesOf } from "./places.ts";
import type { Place } from "./places.ts";
import type { PageReads, PathEntry } from "./reads.ts";
import type { PageTree } from "./tree.ts";

export type FoundPage = {
  id: string;
  title: string;
  snippet: string;
  properties: Properties;
  collection: boolean;
  // Null for a page the server found that is not on this device.
  place: Place<PathEntry> | null;
};

export type FindPorts = {
  reads: Pick<PageReads, "once">;
  tree: Pick<PageTree, "sectionOf" | "opened">;
  // Titles, and the texts this device has as Markdown.
  search(text: string, limit: number): Promise<SearchHit[]>;
  // Hosted: the texts of the pages that were opened here or fetched ahead.
  searchHere: ((text: string, limit: number) => Promise<SearchHit[]>) | null;
  // Hosted: every text, by the server.
  searchThere: ((text: string, limit: number, signal: AbortSignal) => Promise<SearchHit[]>) | null;
  wait: Wait;
};

const LIMIT = 50;
// Every letter typed is a search of its own: only the one the person stops at goes to the server.
const DELAY_MS = 200;
const MAX_QUERY = 500;

// Titles first, then text. A title that only resembles the words (which is found when none has them, and
// has a score above zero) comes after a text that has them.
function together(titles: readonly SearchHit[], texts: readonly SearchHit[]): SearchHit[] {
  const isGuess = (titles[0]?.score ?? 0) > 0;
  const seen = new Set<string>();
  return (isGuess ? [...texts, ...titles] : [...titles, ...texts]).filter(
    ({ id }) => !seen.has(id) && seen.add(id),
  );
}

async function describe(
  { reads, tree }: FindPorts,
  hits: readonly SearchHit[],
): Promise<FoundPage[]> {
  const places = placesOf(await reads.once("paths", { ids: hits.map((hit) => hit.id) }), tree);
  return hits.map(({ id, title, snippet }) => {
    const found = places.get(id);
    return {
      id,
      title,
      snippet,
      properties: found?.page.properties ?? {},
      collection: found?.page.collection ?? false,
      place: found?.place ?? null,
    };
  });
}

// `isDone` is false while the server may still add to it, so "nothing found" waits.
// `failed`: what could not be searched, and why.
export type Found = {
  text: string;
  pages: readonly FoundPage[];
  isDone: boolean;
  failed: string | null;
  // Whether this device was searched: only then is a page that is not found not here.
  searched: boolean;
};

export const RETRY = "Try again";
const because = (what: string, error: unknown) =>
  `${what} ${error instanceof Error ? error.message : String(error)}`;
export const searchFailed = (text: string, error: unknown): Found => ({
  text,
  pages: [],
  isDone: true,
  failed: because("The search did not work.", error),
  searched: false,
});

// Rows that show stay where they are: a later answer only adds rows under them.
export async function findPages(
  ports: FindPorts,
  text: string,
  signal: AbortSignal,
  onFound: (found: Found) => void,
  delayMs = DELAY_MS,
): Promise<void> {
  const { search, searchHere, searchThere, wait } = ports;
  const say = (pages: FoundPage[], isDone: boolean, failed: string | null = null) => {
    if (!signal.aborted) onFound({ text, pages, isDone, failed, searched: true });
  };
  const [titles, texts] = await Promise.all([
    search(text, LIMIT),
    // The titles stand without it.
    searchHere?.(text, LIMIT).catch(() => []) ?? [],
  ]);
  const here = together(titles, texts);
  const pages = await describe(ports, here);
  say(pages, searchThere === null);
  if (!searchThere || signal.aborted) return;
  await new Promise<void>((resolve) => {
    const cancel = wait(delayMs, resolve);
    signal.addEventListener("abort", () => {
      cancel();
      resolve();
    });
  });
  if (signal.aborted) return;
  let there: SearchHit[];
  try {
    there = await searchThere(text.trim().slice(0, MAX_QUERY), LIMIT, signal);
  } catch (error) {
    say(pages, true, because("Only what is on this device was searched.", error));
    return;
  }
  const known = new Set(here.map((hit) => hit.id));
  const more = there.filter((hit) => !known.has(hit.id));
  const all = more.length > 0 ? [...pages, ...(await describe(ports, more))] : pages;
  if (all !== pages) say(all, false);
  say(all, true);
}

// What search shows before anything is typed.
export async function pagesToJumpTo(
  { reads, tree }: Pick<FindPorts, "reads" | "tree">,
  limit = 20,
): Promise<FoundPage[]> {
  const opened = tree.opened();
  const changed = await reads.once("recent", { limit });
  const ids = jumpList(opened, changed, opened.length + limit);
  const places = placesOf(await reads.once("paths", { ids }), tree);
  return ids
    .flatMap((id) => {
      const found = places.get(id);
      if (!found || found.page.deletedAt) return [];
      const { title, properties, collection } = found.page;
      return [{ id, title, snippet: "", properties, collection, place: found.place }];
    })
    .slice(0, limit);
}

const oneLine = (text: string) => text.replace(/\s+/g, " ").trim();

// The store marks what matched with <mark></mark>. Where only the title matched, the snippet is the
// title again and says nothing.
function snippetOf({ title, snippet }: FoundPage): PageHit["snippet"] {
  const plain = oneLine(snippet.replace(/<\/?mark>/g, ""));
  if (plain === "" || plain === oneLine(title)) return [];
  return oneLine(snippet)
    .split(/<\/?mark>/)
    .flatMap((text, i) => (text ? [{ text, marked: i % 2 === 1 }] : []));
}

export const hitOf = (page: FoundPage): PageHit => ({
  ...faceOf(page),
  collection: page.collection,
  where: (page.place && placeLine(page.place)) || null,
  snippet: snippetOf(page),
  menu: null,
});
