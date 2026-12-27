// Whether a screen that has come to rest shows what is stored: the same as one that was just opened. What only
// the screen knows (what is open, searched for or being typed) is left out.
import type {
  CapturesState,
  CollectionState,
  CommentsState,
  EditPropertyState,
  HomeState,
  InboxState,
  MoveCardState,
  MovePageState,
  PageHeadState,
  TrashState,
} from "@lydie/contract/screens";

type Look = (state: never) => unknown;

const whole: Look = (state) => state;
const nothing: Look = () => null;
const top = (
  entries: HomeState["sections"][number]["entries"] | MovePageState["sections"][number]["entries"],
) =>
  entries.flatMap((entry) =>
    entry.kind === "page" && entry.depth === 0 ? [[entry.id, entry.title]] : [],
  );

const looks: Record<string, Look> = {
  // Spaces round a title stay in its field while it is typed.
  pageHead: (state: PageHeadState) => ({ ...state, titleText: state.titleText.trim() }),
  pageProperties: whole,
  collectionViews: whole,
  moveCard: ({ phase, groups }: MoveCardState) => [phase, groups.map(({ id }) => id)],
  // Read when it is looked at (`refresh`), so another device's changes are not in it.
  trash: ({ busy }: TrashState) => busy,
  inbox: ({ items, canReadAll }: InboxState) => [items, canReadAll],
  editProperty: ({ phase, title, editor }: EditPropertyState) =>
    editor?.kind === "date"
      ? [phase, title, editor.from, editor.to, editor.times]
      : editor?.kind === "text"
        ? [phase, title, editor.text]
        : [phase, title, editor?.kind],
  comments: ({ threads }: CommentsState) => threads.map(({ id, by, text }) => [id, by, text]),
  captures: ({ items, widgets }: CapturesState) => [items, widgets?.on],
  pageMenu: whole,
  home: ({ title, sections }: HomeState) => [
    title,
    sections.flatMap(({ id, kind, collapsed, entries }) =>
      kind === "pages" && !collapsed && !entries.some((entry) => entry.kind === "more")
        ? [[id, top(entries)]]
        : [],
    ),
  ],
};

// The rows both have read say the same.
function rowsApart(a: CollectionState, b: CollectionState): string | null {
  if (a.view !== b.view || a.search || a.body.kind !== b.body.kind) return null;
  const rowsOf = ({ body }: CollectionState) =>
    body.kind === "list" || body.kind === "table"
      ? body.rows.map(({ position: _, ...row }) => row)
      : body.kind === "board"
        ? body.columns.flatMap(({ id, cards }) => cards.map((card) => ({ ...card, column: id })))
        : [];
  // Keys are each screen's own.
  const said = (row: object) => JSON.stringify(row).replace(/"id":"[a-z0-9]{1,3}"/g, "");
  const others = new Map(rowsOf(b).map((row) => [row.id, said(row)]));
  const wrong = rowsOf(a).find((row) => others.has(row.id) && others.get(row.id) !== said(row));
  return wrong ? `${JSON.stringify(wrong)} is ${others.get(wrong.id)}` : null;
}

export function settled(screen: string, now: unknown, fresh: unknown): string | null {
  if (screen === "collection") return rowsApart(now as CollectionState, fresh as CollectionState);
  const look = looks[screen] ?? nothing;
  let [left, right] = [look(now as never), look(fresh as never)];
  if (screen === "home") {
    // A page can stand in a section that is folded in one of them.
    const isFolded = (of: unknown) =>
      (of as HomeState).sections.some((section) => section.collapsed);
    if (isFolded(now) || isFolded(fresh)) return null;
    // Which sections are folded is the screen's: only those both show are compared.
    const listed = (of: unknown) => (of as [string, [string][]])[1];
    const both = (of: unknown, other: unknown) =>
      listed(of).filter(([id]) => listed(other).some(([each]) => each === id));
    // Where a page made here stands is known to the tree that made it, until the server says so.
    const flat = (some: [string, unknown[]?][]) =>
      some
        .flatMap(([, pages]) => pages ?? [])
        .map(String)
        .sort();
    [left, right] = [flat(both(left, right)), flat(both(right, left))];
  }
  const [a, b] = [JSON.stringify(left), JSON.stringify(right)];
  if (a === b) return null;
  let at = 0;
  while (a[at] === b[at]) at++;
  const around = (text: string) => text.slice(Math.max(0, at - 60), at + 160);
  return `shows …${around(a)}…, stored …${around(b)}…`;
}
