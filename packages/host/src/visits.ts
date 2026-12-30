import { queries } from "@lydie/store";

import type { Core } from "./core-host.ts";

// The slide to the page is over by then: Home, under it, draws its list again.
const SETTLED_MS = 700;

export type Visits = {
  // The page on screen, however it was reached; null for a screen that is no page.
  shown(pageId: string | null): void;
  close(): void;
};

// Remembers the pages that are opened, for "Jump back in" and the widgets.
export function createVisits({ tree }: { tree: Pick<Core["tree"], "visited"> }): Visits {
  let page: string | null = null;
  let timer: ReturnType<typeof setTimeout> | undefined;
  return {
    shown(pageId) {
      if (pageId === page) return;
      page = pageId;
      clearTimeout(timer);
      if (pageId) timer = setTimeout(() => tree.visited(pageId), SETTLED_MS);
    },
    close: () => clearTimeout(timer),
  };
}

// How many of the pages in a page are fetched as it opens.
const NEXT = 20;

// While a page is open, the text of the first pages in it is fetched ahead. Not for a collection, whose
// rows can be thousands and belong to its views.
export function prefetchInside(
  { hosted, live, workspaceId }: Pick<Core, "hosted" | "live" | "workspaceId">,
  pageId: string,
): () => void {
  if (!hosted) return () => {};
  const definition = live.definition(pageId);
  let offPages: (() => void) | null = null;
  const start = () => {
    const { data, isLoading } = definition.getSnapshot();
    if (isLoading || data.length > 0) {
      offPages?.();
      offPages = null;
      return;
    }
    if (offPages) return;
    const pages = live.get(queries.children(workspaceId, pageId));
    let last: unknown = null;
    const fetch = () => {
      const { data: inside } = pages.getSnapshot();
      if (inside === last) return;
      last = inside;
      if (inside.length > 0) hosted.prefetch(inside.slice(0, NEXT).map(({ id }) => id));
    };
    offPages = pages.subscribe(fetch);
    fetch();
  };
  const off = definition.subscribe(start);
  start();
  return () => {
    off();
    offPages?.();
  };
}
