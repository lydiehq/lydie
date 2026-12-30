import type { Crumb } from "../schema.ts";
import { faceOf } from "./kind.ts";
import type { PathEntry } from "./reads.ts";
import type { PageTree } from "./tree.ts";

export type Place<E = PathEntry> = {
  // "Private", a teamspace, "Shared with you"; null on the notes on this device.
  section: string | null;
  // From the top down, without the page.
  above: E[];
};

export function placesOf<E extends PathEntry>(
  entries: readonly E[],
  tree: Pick<PageTree, "sectionOf">,
): Map<string, { page: E; place: Place<E> }> {
  const paths = new Map<string, E[]>();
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
      return [id, { page: page!, place: { section, above: path.slice(1).reverse() } }];
    }),
  );
}

// Where a page is in one line; empty for a top page of a list without sections.
export const placeLine = ({ section, above }: Place<{ title: string }>): string =>
  above.length > 0 ? above.map((crumb) => crumb.title).join(" / ") : (section ?? "");

export const crumbOf = (entry: PathEntry): Crumb => ({
  ...faceOf(entry),
  collection: entry.collection,
});
