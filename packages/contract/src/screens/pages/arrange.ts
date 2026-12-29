// Putting a page elsewhere in the tree: which sections have a place for it, what a step up or down is,
// and who would see it there.

// As much of the tree's items as this takes.
export type ArrangeRow = {
  id: string;
  depth: number;
  page: { parentId: string | null };
};
export type ArrangeItem<R extends ArrangeRow = ArrangeRow> =
  | { kind: "section"; key: string; section: { key: string; teamspaceId?: string | null } }
  | { kind: "page"; key: string; row: R }
  | { kind: "more"; key: string; depth: number }
  | { kind: "empty" | "jump"; key: string };

// As `doc.move` takes it: without a neighbour, last.
export type Beside = { beforeId?: string | undefined; afterId?: string | undefined };
export type Placement = { parentId: string | null; beforeId?: string; afterId?: string };

export type Listed<R extends ArrangeRow = ArrangeRow> = {
  item: ArrangeItem<R>;
  section: string | null;
};

// Each item with the section it stands in. Favorites and the cards are pages that live elsewhere.
export function inSections<R extends ArrangeRow>(items: readonly ArrangeItem<R>[]): Listed<R>[] {
  let section: string | null = "";
  return items.map((item) => {
    if (item.kind === "section")
      section = "teamspaceId" in item.section || isTree(item.section.key) ? item.section.key : null;
    return { item, section };
  });
}
const isTree = (key: string) => key === "documents" || key === "shared";
// The top of someone else's space is not this person's to arrange.
export const isOpen = (section: string) => section !== "shared";

export function rowIn<R extends ArrangeRow>(
  items: readonly ArrangeItem<R>[],
  id: string,
): { row: R; section: string } | null {
  for (const { item, section } of inSections(items))
    if (item.kind === "page" && item.key === id && section !== null)
      return { row: item.row, section };
  return null;
}

// One place up or down among the pages beside it; null at the end.
export function stepMove(items: readonly ArrangeItem[], id: string, by: -1 | 1): Placement | null {
  const found = rowIn(items, id);
  if (!found || (found.row.page.parentId === null && !isOpen(found.section))) return null;
  const { parentId } = found.row.page;
  const beside = inSections(items).flatMap(({ item, section }) =>
    section === found.section && item.kind === "page" && item.row.page.parentId === parentId
      ? [item.row.id]
      : [],
  );
  const other = beside[beside.indexOf(id) + by];
  if (!other) return null;
  return by < 0 ? { parentId, beforeId: other } : { parentId, afterId: other };
}

// The page after it among those beside it; null for the last, and for one that is not listed.
export function nextBeside(items: readonly ArrangeItem[], id: string): string | null {
  const step = stepMove(items, id, 1);
  return step?.afterId ?? null;
}

export type Space = { teamspaceId: string | null; privateOwnerId: string | null };

export type Audience = { message: string; detail: string };

// What to ask before a move that changes who can see the page; null when it does not. `name`: of the
// teamspace it goes to.
export function audienceChange(
  from: Space,
  to: Space,
  me: string,
  name: string | null,
  count = 1,
): Audience | null {
  // A page in no space yet is the person's own.
  const owner = (space: Space) => (space.teamspaceId ? null : (space.privateOwnerId ?? me));
  if (from.teamspaceId === to.teamspaceId && owner(from) === owner(to)) return null;
  const pages = count === 1 ? "this page" : "these pages";
  const message = to.teamspaceId
    ? `Everyone in ${name ?? "the teamspace"} will see ${pages}`
    : owner(to) === me
      ? `Only you will see ${pages}`
      : `The people it is shared with there will see ${pages}`;
  return {
    message,
    detail:
      count === 1 ? "The pages inside it move with it." : "The pages inside them move with them.",
  };
}
