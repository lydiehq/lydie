import type { ArrangeItem, ArrangeRow, HomePage, HomeSection } from "@lydie/contract/screens";

export { homeNotice, newPageSpace } from "@lydie/contract/screens";

// Home, Search, Inbox and New in a bar at the bottom, in place of the search field and the button there.
// Search is then `/?tab=search`, a face of Home and not a screen of its own: pages open over both, the
// bar goes with them, and Back returns to the one the page was opened from.
export const TABS: boolean = false;

export type HomeTab = "home" | "search";

export const homeTab = (param: unknown, tabs = TABS): HomeTab =>
  tabs && param === "search" ? "search" : "home";

// A page of the tree with what a drag asks of it: its parent is the page above it one level out.
export type HomeRow = ArrangeRow & { entry: HomePage };

export type HomeItem =
  | Extract<ArrangeItem<HomeRow>, { kind: "page" }>
  | { kind: "section"; key: string; section: { key: string; teamspaceId?: null }; of: HomeSection }
  | { kind: "empty"; key: string; message: string }
  | { kind: "jump"; key: string; rows: readonly HomePage[] }
  | { kind: "more"; key: string; depth: number };

const pagesOf = ({ entries }: HomeSection) => entries.filter((entry) => entry.kind === "page");

// Home's sections as the one list it draws. The page of a tree goes by its id; the same page can stand
// among the favorites too.
export function homeItems(sections: readonly HomeSection[]): HomeItem[] {
  return sections.flatMap((section): HomeItem[] => {
    const { id, kind, title, message, entries } = section;
    const head: HomeItem[] =
      title === null
        ? []
        : [
            {
              kind: "section",
              key: `section:${id}`,
              section: { key: id, ...(kind === "pages" ? { teamspaceId: null } : {}) },
              of: section,
            },
          ];
    if (message !== null) return [...head, { kind: "empty", key: `empty:${id}`, message }];
    if (kind === "jump")
      return entries.length > 0
        ? [...head, { kind: "jump", key: id, rows: pagesOf(section) }]
        : head;
    const above: string[] = [];
    return [
      ...head,
      ...entries.map((entry): HomeItem => {
        if (entry.kind === "more") return { kind: "more", key: entry.id, depth: entry.depth };
        const { id: page, depth, sheet } = entry;
        above[depth] = page;
        const parentId = depth === 0 ? null : above[depth - 1]!;
        return {
          kind: "page",
          key: kind === "favorites" ? `favorite:${page}` : page,
          row: { id: page, depth, sheet, page: { parentId }, entry },
        };
      }),
    ];
  });
}
