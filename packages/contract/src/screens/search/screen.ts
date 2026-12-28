import type { PagePorts } from "../pages/actions.ts";
import { newPageInSection, newPageSpace } from "../pages/actions.ts";
import { findPages, hitOf, pagesToJumpTo, RETRY, searchFailed } from "../pages/find.ts";
import type { FindPorts, Found } from "../pages/find.ts";
import { failed } from "../pages/questions.ts";
import type { PageTree, TreeState } from "../pages/tree.ts";
import { createScreen } from "../screen.ts";
import type { Screen } from "../screen.ts";
import type { SearchAction, SearchEffect, SearchState } from "./contract.ts";

export type SearchPorts = Omit<PagePorts, "sendToSection" | "keptView" | "tree" | "me"> &
  FindPorts & {
    // Of the tree of pages, what search needs: a platform without a whole one gives these.
    tree: Pick<PageTree, "sectionOf" | "opened" | "place" | "subscribe"> & {
      getSnapshot(): Pick<TreeState, "isLoading" | "items">;
    };
    // Has the text of these pages fetched, before one is opened.
    prefetch(ids: readonly string[]): void;
  };

export type SearchScreen = Screen<SearchState, SearchAction, SearchEffect>;

// What stands above a phone's keyboard, once the person has stopped typing.
const ON_SCREEN = 5;
const SETTLED_MS = 500;

// `text`: what is searched for from the start.
export function searchScreen(ports: SearchPorts, first = ""): SearchScreen {
  const { hosted, tree, wait, prefetch, report } = ports;
  return createScreen<SearchState, SearchAction, SearchEffect>(({ send, changed }) => {
    let text = first;
    let found: Found | null = null;
    let searching = new AbortController();
    let cancel = () => {};
    let making = false;

    const find = () => {
      searching.abort();
      searching = new AbortController();
      const { signal } = searching;
      const asked = text;
      const show = (next: Found) => {
        if (signal.aborted) return;
        found = next;
        cancel();
        const ids = next.pages.filter((page) => !page.collection).slice(0, ON_SCREEN);
        if (hosted) cancel = wait(SETTLED_MS, () => prefetch(ids.map(({ id }) => id)));
        changed();
      };
      const finding = asked
        ? findPages(ports, asked, signal, show)
        : pagesToJumpTo(ports).then((pages) =>
            show({ text: asked, pages, isDone: true, failed: null, searched: true }),
          );
      finding.catch((error: unknown) => {
        if (signal.aborted) return;
        report("Search", error);
        show(searchFailed(asked, error));
      });
    };

    const isFound = (id: string) => found?.pages.some((page) => page.id === id) ?? false;
    // Only where this device was searched: else the page may be there.
    const canCreate = () =>
      text !== "" &&
      found?.text === text &&
      found.isDone &&
      found.searched &&
      found.pages.length === 0;
    const createPage = () => {
      if (making || !canCreate()) return;
      making = true;
      send({ type: "haptic", style: "selection" });
      newPageInSection(ports, newPageSpace(tree.getSnapshot().items), text)
        .then(
          (page) => send({ type: "openPage", page, isNew: true }),
          failed(send, "Could not make a page"),
        )
        .finally(() => {
          making = false;
        });
    };

    return {
      state() {
        const isDone = found?.text === text && found.isDone;
        const hits = found?.pages ?? [];
        const failed = isDone ? found!.failed : null;
        const isNone = isDone && hits.length === 0;
        return {
          text,
          phase: !isDone ? "loading" : failed ? "failed" : isNone ? "empty" : "ready",
          heading: found?.text === "" && hits.length > 0 ? "Jump back in" : null,
          hits: hits.map(hitOf),
          message: failed
            ? failed
            : !text
              ? null
              : isNone
                ? `No pages match “${text}”`
                : hosted && !isDone
                  ? "Searching text…"
                  : null,
          retry: failed ? RETRY : null,
          create: canCreate() ? `New page “${text}”` : null,
        };
      },
      dispatch(action) {
        switch (action.type) {
          case "search":
            if (action.text.trim() === text) return;
            text = action.text.trim();
            find();
            changed();
            return;
          case "retry":
            if (!found?.failed) return;
            found = { ...found, isDone: false, failed: null };
            find();
            changed();
            return;
          case "pressPage":
            if (isFound(action.page)) send({ type: "preparePage", page: action.page });
            return;
          case "openPage":
            if (isFound(action.page)) send({ type: "openPage", page: action.page, isNew: false });
            return;
          case "createPage":
            createPage();
        }
      },
      connect() {
        find();
        // Until the tree is read it cannot say which section a page is in.
        let isPlaced = !tree.getSnapshot().isLoading;
        const off = tree.subscribe(() => {
          if (isPlaced || tree.getSnapshot().isLoading) return;
          isPlaced = true;
          find();
        });
        return () => {
          off();
          searching.abort();
          cancel();
        };
      },
    };
  });
}
