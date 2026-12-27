// Pages as search, "Jump back in" and the breadcrumbs list them: with their icon and where they are.
import { jumpList } from "@lydie/contract";
import type { Properties, SearchHit } from "@lydie/contract";
import { queries } from "@lydie/store";
import type { PathEntry } from "@lydie/store";

import type { Core } from "./core-host";
import type { PageTree } from "./page-tree";
import { searchPages } from "./pages";

export type Crumb = Pick<PathEntry, "id" | "title" | "properties" | "collection">;

export type Place = {
  // "Private", a teamspace, "Shared with you"; null on the notes on this phone.
  section: string | null;
  // From the top down, without the page.
  above: Crumb[];
};

export type FoundPage = {
  id: string;
  title: string;
  snippet: string;
  properties: Properties;
  collection: boolean;
  // Null for a page the server found that is not on this phone.
  place: Place | null;
};

export function placesOf(
  entries: readonly PathEntry[],
  tree: Pick<PageTree, "sectionOf">,
): Map<string, { page: PathEntry; place: Place }> {
  const paths = new Map<string, PathEntry[]>();
  for (const entry of entries) {
    const path = paths.get(entry.of);
    if (path) path.push(entry);
    else paths.set(entry.of, [entry]);
  }
  return new Map(
    [...paths].map(([id, path]) => {
      const [page] = path;
      const section = tree.sectionOf({
        topId: path.at(-1)!.id,
        teamspaceId: page!.teamspaceId,
        privateOwnerId: page!.privateOwnerId,
      });
      return [id, { page: page!, place: { section, above: path.slice(1).toReversed() } }];
    }),
  );
}

// Where a page is in one line; empty for a top page of a list without sections.
export const placeLine = ({ section, above }: Place): string =>
  above.length > 0 ? above.map((crumb) => crumb.title).join(" / ") : (section ?? "");

type FindCore = Pick<Core, "store" | "workspaceId" | "hosted"> & {
  tree: Pick<PageTree, "sectionOf" | "opened">;
};

async function describe(core: FindCore, hits: readonly SearchHit[]): Promise<FoundPage[]> {
  const entries = await core.store.query(queries.paths(hits.map((hit) => hit.id)));
  const places = placesOf(entries, core.tree);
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

// As `searchPages`: called again when the server adds to what the phone found.
export async function findPages(
  core: FindCore,
  text: string,
  onPages: (pages: FoundPage[]) => void,
): Promise<void> {
  const described: Promise<void>[] = [];
  await searchPages(core, text, (hits) => {
    // One after the other: the second list has the first one in it.
    const before = described.at(-1) ?? Promise.resolve();
    described.push(before.then(async () => onPages(await describe(core, hits))));
  });
  await Promise.all(described);
}

// What search shows before anything is typed.
export async function pagesToJumpTo(core: FindCore, limit = 20): Promise<FoundPage[]> {
  const opened = core.tree.opened();
  const changed = await core.store.query(queries.recent(core.workspaceId, { limit }));
  const ids = jumpList(opened, changed, opened.length + limit);
  const places = placesOf(await core.store.query(queries.paths(ids)), core.tree);
  return ids
    .flatMap((id) => {
      const found = places.get(id);
      if (!found || found.page.deletedAt) return [];
      const { title, properties, collection } = found.page;
      return [{ id, title, snippet: "", properties, collection, place: found.place }];
    })
    .slice(0, limit);
}

type Route = { name: string; params?: object };

// How many screens to go back to one that shows the page; null when none does.
export function screensBack(routes: readonly Route[], id: string): number | null {
  const at = routes.findLastIndex(
    ({ params }) => params !== undefined && "id" in params && params.id === id,
  );
  return at < 0 ? null : routes.length - 1 - at;
}
