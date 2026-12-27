// Pages as search and the breadcrumbs list them (@lydie/contract/screens), over what is open here.
import * as screens from "@lydie/contract/screens";
import type { FindPorts, FoundPage } from "@lydie/contract/screens";

import type { Core } from "./core-host";
import { searchPorts } from "./page-ports";
import { pageReads } from "./page-reads";
import type { PageTree } from "./page-tree";

export { placeLine, placesOf } from "@lydie/contract/screens";
export type { FoundPage, Place } from "@lydie/contract/screens";

export type FindCore = Pick<Core, "store" | "workspaceId" | "hosted"> & {
  tree: Pick<PageTree, "sectionOf" | "opened">;
};

export const findPorts = (core: FindCore): FindPorts => ({
  ...searchPorts(core),
  reads: pageReads(core.store, core.workspaceId),
  tree: core.tree,
  wait: screens.timeout,
});

// `onPages` is called again when the server adds to what the phone found.
export async function findPages(
  core: FindCore,
  text: string,
  onPages: (pages: readonly FoundPage[]) => void,
): Promise<void> {
  let count = -1;
  await screens.findPages(
    { ...findPorts(core), searchHere: null },
    text,
    new AbortController().signal,
    ({ pages }) => {
      if (pages.length !== count) onPages(pages);
      count = pages.length;
    },
    0,
  );
}

export const pagesToJumpTo = (core: FindCore, limit?: number): Promise<FoundPage[]> =>
  screens.pagesToJumpTo(findPorts(core), limit);

type Route = { name: string; params?: object };

// How many screens to go back to one that shows the page; null when none does.
export function screensBack(routes: readonly Route[], id: string): number | null {
  const at = routes.findLastIndex(
    ({ params }) => params !== undefined && "id" in params && params.id === id,
  );
  return at < 0 ? null : routes.length - 1 - at;
}
