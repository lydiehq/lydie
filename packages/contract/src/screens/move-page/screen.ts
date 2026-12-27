import { isSheet } from "../../database/index.ts";
import type { PagePorts } from "../pages/actions.ts";
import { findPages, hitOf, RETRY, searchFailed } from "../pages/find.ts";
import type { FindPorts, Found, FoundPage } from "../pages/find.ts";
import { faceOf } from "../pages/kind.ts";
import { createMover, createQuestions } from "../pages/questions.ts";
import { createAsker } from "../pages/reads.ts";
import { createPageTree } from "../pages/tree.ts";
import type { TreeItem } from "../pages/tree.ts";
import { createScreen } from "../screen.ts";
import type { Screen } from "../screen.ts";
import type { MovePageAction, MovePageEffect, MovePageSection, MovePageState } from "./contract.ts";

export type MovePagePorts = PagePorts & Pick<FindPorts, "search">;
export type MovePageScreen = Screen<MovePageState, MovePageAction, MovePageEffect>;

const ALONE = "documents";

export function movePageScreen(id: string, ports: MovePagePorts): MovePageScreen {
  const { reads, hosted, report } = ports;
  return createScreen<MovePageState, MovePageAction, MovePageEffect>(({ send, changed }) => {
    const asker = createAsker(reads, changed);
    const questions = createQuestions(send);
    const move = createMover(ports, send, questions);
    // Open where Home is, but its own: what is opened to look around does not stay open there.
    const tree = createPageTree(reads, {
      favorites: false,
      expanded: ports.tree
        .getSnapshot()
        .rows.filter((row) => row.expanded && row.id !== id)
        .map((row) => row.id),
    });
    const me = ports.me();
    if (hosted && me !== null) tree.signedInAs(me);

    let text = "";
    // A second tap while a move is on its way would make two.
    let moving = false;
    let found: Found | null = null;
    let searching = new AbortController();

    const page = () => asker.ask("page", { id }).data[0]?.document;
    const access = () => asker.ask("access", { id }).data[0];
    // A sheet's rows have no text, so a page put there would lose sight of its own.
    const isSheetPage = (other: string) =>
      asker.ask("collections", {}).data.some((c) => c.id === other && isSheet(c.config));

    const isInSection = (teamspaceId: string | null) => {
      const of = access();
      return (
        of !== undefined &&
        of.teamspaceId === teamspaceId &&
        // Not in someone else's private section. Without an owner it is not sent yet.
        (teamspaceId !== null || !of.privateOwnerId || of.privateOwnerId === ports.me())
      );
    };
    // `teamspaceId`: with the top level, of which section.
    const pick = (parentId: string | null, teamspaceId?: string | null) => {
      if (moving) return;
      const read = asker.ask("page", { id });
      const now = read.data[0]?.document;
      const stays = teamspaceId === undefined || isInSection(teamspaceId);
      // Not known yet where it is.
      if (read.isLoading) return;
      if (!now || (now.parentId === parentId && stays)) {
        send({ type: "close" });
        return;
      }
      move(
        id,
        { parentId, ...(stays ? {} : { teamspaceId }) },
        {
          onMoved: () => send({ type: "close" }),
          onBusy(busy) {
            moving = busy;
            changed();
          },
        },
      );
    };

    // Not into the page itself, what is in it, or a sheet and its rows.
    const isRefused = ({ id: other, place }: FoundPage) =>
      other === id ||
      isSheetPage(other) ||
      (place?.above.some((crumb) => crumb.id === id || isSheetPage(crumb.id)) ?? false);

    const search = () => {
      searching.abort();
      searching = new AbortController();
      const asked = text;
      const { signal } = searching;
      if (asked === "") found = null;
      else
        findPages(
          // Only pages on this device can be moved to.
          { ...ports, searchHere: null, searchThere: null },
          asked,
          signal,
          (next) => {
            found = next;
            changed();
          },
        ).catch((error: unknown) => {
          if (signal.aborted) return;
          report("Search", error);
          found = searchFailed(asked, error);
          changed();
        });
      changed();
    };

    const sectionsOf = (items: readonly TreeItem[]): MovePageSection[] => {
      const top = (isHere: boolean) => ({ label: "Top level", selected: isHere });
      const isTop = page()?.parentId === null;
      const sections: MovePageSection[] = hosted
        ? []
        : [
            {
              id: ALONE,
              title: null,
              collapsed: false,
              top: top(isTop),
              entries: [],
            },
          ];
      for (const item of items) {
        if (item.kind === "section") {
          const { key, title, collapsed, teamspaceId } = item.section;
          const offers = teamspaceId !== undefined && !collapsed;
          sections.push({
            id: key,
            title,
            collapsed,
            top: offers ? top(isTop && isInSection(teamspaceId)) : null,
            entries: [],
          });
          continue;
        }
        // An empty section has its top level to pick.
        if (item.kind === "empty" || item.kind === "jump") continue;
        const entries = sections.at(-1)?.entries;
        if (item.kind === "more") entries?.push({ kind: "more", id: item.key, depth: item.depth });
        else {
          const { row } = item;
          entries?.push({
            kind: "page",
            ...faceOf(row.page),
            collection: row.collection,
            depth: row.depth,
            // The page itself stays closed: it cannot go into what is in it.
            expanded: row.expandable && row.id !== id ? row.expanded : null,
            disabled: row.id === id || row.sheet,
          });
        }
      }
      return sections;
    };

    const sections = () => (text ? [] : sectionsOf(tree.getSnapshot().items));
    const entry = (page: string) =>
      sections()
        .flatMap(({ entries }) => entries)
        .find(
          (each): each is Extract<typeof each, { kind: "page" }> =>
            each.kind === "page" && each.id === page,
        );
    const hits = () => (text ? (found?.pages.filter((each) => !isRefused(each)) ?? []) : []);

    return {
      state() {
        const { isLoading, error } = tree.getSnapshot();
        const phase = isLoading ? "loading" : error && sections().length === 0 ? "failed" : "ready";
        const shown = hits();
        const now = text && found?.text === text ? found : null;
        return {
          phase,
          moving,
          search: text,
          sections: sections(),
          found: shown.map(hitOf),
          message:
            now?.failed ??
            (now && shown.length === 0
              ? `No pages match “${text}”`
              : phase === "failed" && !text
                ? `Your pages could not be read. ${error?.message}`
                : null),
          retry: now?.failed ? RETRY : null,
        };
      },
      dispatch(action) {
        switch (action.type) {
          case "search":
            if (action.text.trim() === text) return;
            text = action.text.trim();
            search();
            return;
          case "retry":
            if (found?.failed) search();
            return;
          case "toggleSection":
            if (sections().some(({ id: key, title }) => key === action.section && title !== null))
              tree.toggleSection(action.section);
            return;
          case "togglePage":
            if (entry(action.page)?.expanded != null) tree.toggle(action.page);
            return;
          case "showMore": {
            if (text) return;
            const more = tree.getSnapshot().items.find((item) => item.key === action.entry);
            if (more?.kind === "more") tree.showMore(more.level);
            return;
          }
          case "pickPage": {
            const offered = text
              ? hits().some((page) => page.id === action.page)
              : entry(action.page)?.disabled === false;
            if (offered) pick(action.page);
            return;
          }
          case "pickTop": {
            if (!sections().some(({ id: key, top }) => key === action.section && top !== null))
              return;
            const section = tree
              .getSnapshot()
              .items.find((item) => item.kind === "section" && item.section.key === action.section);
            if (section?.kind === "section") pick(null, section.section.teamspaceId);
            else pick(null);
            return;
          }
          case "answer":
            questions.answer(action.ask, action.yes);
        }
      },
      connect() {
        asker.follow();
        const off = tree.subscribe(changed);
        return () => {
          off();
          asker.leave();
        };
      },
      close() {
        searching.abort();
        tree.close();
      },
    };
  });
}
