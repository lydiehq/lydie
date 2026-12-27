// What a page offers, and what each choice does. The operations keep their own rules (a page cannot go
// into its own subtree); here is what can be said before one is tried.
import type { AccessLevelValue, WorkspaceRow } from "../../access.ts";
import type { Favorite } from "../../favorite.ts";
import { spaceName, teamspacesShown } from "../../spaces.ts";
import { hasContent } from "../../trash-rule.ts";
import { webDocUrl } from "../../web-url.ts";
import { createRow } from "../collection/writes.ts";
import type { PageAction } from "../page-menu/contract.ts";
import type { PageKind } from "../schema.ts";
import type { Wait, Writer } from "../screen.ts";
import { audienceChange } from "./arrange.ts";
import type { Audience, Beside, Space } from "./arrange.ts";
import type { PageReads } from "./reads.ts";
import type { PageTree, TreeItem } from "./tree.ts";

export const UNTITLED = "Untitled";

// What the screens over the page tree are given.
export type PagePorts = {
  workspaceId: string;
  // Other people are in it, and a server.
  hosted: boolean;
  // Who is signed in; null on the notes on this device.
  me(): string | null;
  reads: PageReads;
  writer: Pick<Writer, "execute">;
  // One for the workspace: Home shows it, and every screen says to it what it moves and makes.
  tree: PageTree;
  // The view a collection was last open in here.
  keptView(databaseId: string): Promise<string | null>;
  // Has the server put a page at the top level of another section, beside a neighbour or last. Null
  // where there is no server.
  sendToSection: ((id: string, teamspaceId: string | null, beside: Beside) => Promise<void>) | null;
  newId(): string;
  wait: Wait;
  // For the log: nobody is told.
  report(what: string, error: unknown): void;
};

export type PageSituation = {
  kind: PageKind;
  hosted: boolean;
  // Hosted: this person's level. Undefined until it is read; null while the server has not said yet,
  // as for a page made a moment ago.
  level: AccessLevelValue | null | undefined;
  favorite: boolean;
  // The page has an address someone else could open.
  link: boolean;
};

export const onlyReads = (level: AccessLevelValue | null | undefined) =>
  level === "view" || level === "comment";

export function pageActions(page: PageSituation): PageAction[] {
  const { kind, hosted, level } = page;
  const edits = !hosted || (level !== undefined && !onlyReads(level));
  const actions: (PageAction | false)[] = [
    { id: "open", title: "Open" },
    edits && kind !== "record" && { id: "new-inside", title: "New page inside" },
    edits && { id: "rename", title: "Rename" },
    // A hosted page's text is not in this database, so a copy would lack it. A record has none.
    edits &&
      (kind === "record" || (kind === "row" && !hosted)) && { id: "duplicate", title: "Duplicate" },
    { id: "favorite", title: page.favorite ? "Remove from favorites" : "Add to favorites" },
    edits && kind !== "record" && { id: "move", title: "Move to…" },
    page.link && { id: "copy-link", title: "Copy link" },
    edits && { id: "trash", title: "Move to trash" },
  ];
  return actions.filter((action) => action !== false);
}

export const isFavorite = (favorites: readonly Favorite[], id: string): boolean =>
  favorites.some((favorite) => favorite.documentId === id);

export async function setFavorite(
  { writer }: Pick<PagePorts, "writer">,
  id: string,
  on: boolean,
): Promise<void> {
  await writer.execute(on ? "favorite.add" : "favorite.remove", { documentId: id });
}

const titleOf = (text: string) => text.trim().slice(0, 255) || UNTITLED;

export async function renamePage(
  { writer }: Pick<PagePorts, "writer">,
  id: string,
  title: string,
): Promise<void> {
  await writer.execute("doc.rename", { id, title: titleOf(title) }, { coalesce: `title:${id}` });
}

type Making = Pick<PagePorts, "writer" | "newId" | "workspaceId" | "hosted">;

// The id is minted here, so the page can open before the write has finished. A hosted top-level page
// goes into the person's private section: without `teamspaceId` every member would see it.
export function createPage(
  { writer, newId, workspaceId, hosted }: Making,
  parentId: string | null = null,
) {
  const id = newId();
  const created = writer.execute("doc.create", {
    workspaceId,
    id,
    parentId,
    title: UNTITLED,
    ...(hosted && parentId === null ? { teamspaceId: null } : {}),
  });
  return { id, created };
}

// A top-level page in a section of the tree: a teamspace, or null for the private one.
export async function newPageInSection(
  { writer, newId, workspaceId, hosted, tree }: Making & { tree: Pick<PageTree, "place"> },
  teamspaceId: string | null,
  title = UNTITLED,
): Promise<string> {
  const id = newId();
  if (teamspaceId) tree.place(id, teamspaceId);
  await writer.execute("doc.create", {
    workspaceId,
    id,
    parentId: null,
    title: titleOf(title),
    // Said also for the private section: without it every member would see the page.
    ...(hosted ? { teamspaceId } : {}),
  });
  return id;
}

// Where a page goes that is made in no section: "private", or as the web app, "workspace" (the teamspace every
// member is in).
export const NEW_PAGES_GO: "private" | "workspace" = "private";

// A teamspace's id, or null for the private section.
export function newPageSpace(
  items: readonly TreeItem[],
  goes: "private" | "workspace" = NEW_PAGES_GO,
): string | null {
  if (goes === "private") return null;
  for (const item of items)
    if (item.kind === "section" && item.section.isDefault) return item.section.teamspaceId ?? null;
  return null;
}

// `withoutText`: it has its template's values only.
export type MadePage = { id: string; withoutText: boolean };

// In a collection it is a row of the view last open there, made as its "New" makes one.
export async function newPageInside(
  ports: Making & Pick<PagePorts, "reads" | "keptView" | "tree">,
  id: string,
): Promise<MadePage> {
  const { reads, keptView, tree, writer, newId, hosted } = ports;
  const [[definition], viewId] = await Promise.all([
    reads.once("definition", { id }),
    keptView(id),
  ]);
  const view = definition?.views.find((v) => v.id === viewId) ?? definition?.views[0];
  const made =
    definition && view
      ? createRow(
          {
            writer,
            newId,
            templates: () => reads.once("templates", { id }),
            templatesHaveNoText: hosted,
          },
          definition,
          // `me` matters to a view that was changed and not saved, which this one is not.
          { view, me: "" },
        )
      : createPage(ports, id);
  const created: unknown = await made.created;
  const withoutText = Boolean((created as { withoutText?: boolean }).withoutText);
  // So it is there to see on the way back.
  openInTree(tree, id);
  return { id: made.id, withoutText };
}

export function openInTree(tree: Pick<PageTree, "getSnapshot" | "toggle">, id: string | null) {
  const row = tree.getSnapshot().rows.find((each) => each.id === id);
  if (row && !row.collection && !row.expanded) tree.toggle(row.id);
}

export async function duplicateRow(
  { reads, writer }: Pick<PagePorts, "reads" | "writer">,
  id: string,
): Promise<void> {
  const databaseId = (await reads.once("page", { id }))[0]?.document.parentId;
  if (!databaseId) return;
  await writer.execute("database.duplicateRows", { databaseId, rowIds: [id] });
}

// Why the server would turn a move down, so it is not shown here and then taken back.
export async function moveRefusal(
  { reads, hosted }: Pick<PagePorts, "reads" | "hosted">,
  id: string,
  parentId: string | null,
): Promise<string | null> {
  if (!hosted || parentId === null) return null;
  const [[page], [target]] = await Promise.all([
    reads.once("access", { id }),
    reads.once("access", { id: parentId }),
  ]);
  if (!page || !target) return "That page is not on this device.";
  if (onlyReads(target.level)) return "You can view that page but not add to it.";
  const sameSpace =
    page.teamspaceId === target.teamspaceId && page.privateOwnerId === target.privateOwnerId;
  // Another space means other people: that takes full access. A page not sent yet has no space here.
  if (!sameSpace && page.level === "edit") return TAKES_FULL;
  return null;
}
const TAKES_FULL = "Moving it there changes who can see it, which takes full access to the page.";

const only = ({ beforeId, afterId }: Beside) => ({
  ...(beforeId ? { beforeId } : {}),
  ...(afterId ? { afterId } : {}),
});

// Puts the page beside a neighbour in `parentId` (null: the top level of its section), or last.
export async function movePage(
  ports: Pick<PagePorts, "reads" | "hosted" | "writer">,
  id: string,
  parentId: string | null,
  beside: Beside = {},
): Promise<void> {
  const refusal = await moveRefusal(ports, id, parentId);
  if (refusal) throw new Error(refusal);
  await ports.writer.execute("doc.move", { id, parentId, ...only(beside) });
}

// To the top level of another section: a teamspace, or null for the private one. Only the server can, so
// it takes a connection; the tree shows the page there while sync brings it.
export async function moveToSection(
  { reads, tree, sendToSection }: Pick<PagePorts, "reads" | "tree" | "sendToSection">,
  id: string,
  teamspaceId: string | null,
  beside: Beside = {},
): Promise<void> {
  const [[access], [found]] = await Promise.all([
    reads.once("access", { id }),
    reads.once("page", { id }),
  ]);
  if (!access?.level || !found || !sendToSection)
    throw new Error("The page has not been sent yet. Try again in a moment.");
  if (access.level !== "full") throw new Error(TAKES_FULL);
  const takeBack = tree.send(found.document, { teamspaceId, ...only(beside) });
  try {
    await sendToSection(id, teamspaceId, only(beside));
  } catch (error) {
    takeBack();
    throw error;
  }
}

// What to ask before the page goes to a parent, or to the top of a section; null when the same people see it.
export async function moveQuestion(
  { reads, hosted }: Pick<PagePorts, "reads" | "hosted">,
  me: string,
  id: string,
  to: { parentId: string } | { teamspaceId: string | null },
): Promise<Audience | null> {
  if (!hosted) return null;
  const space = async (page: string): Promise<Space> => {
    const [access] = await reads.once("access", { id: page });
    return {
      teamspaceId: access?.teamspaceId ?? null,
      privateOwnerId: access?.privateOwnerId ?? null,
    };
  };
  const [from, target] = await Promise.all([
    space(id),
    "parentId" in to
      ? space(to.parentId)
      : { teamspaceId: to.teamspaceId, privateOwnerId: to.teamspaceId ? null : me },
  ]);
  return audienceChange(from, target, me, await teamspaceName({ reads }, target.teamspaceId));
}

export async function teamspaceName(
  { reads }: Pick<PagePorts, "reads">,
  id: string | null,
): Promise<string | null> {
  if (id === null) return null;
  const teamspaces = await reads.once("teamspaces", {});
  const found = teamspaces.find((each) => each.id === id);
  return found ? spaceName(found, teamspacesShown(teamspaces)) : null;
}

export async function trashPage({ writer }: Pick<PagePorts, "writer">, id: string): Promise<void> {
  await writer.execute("doc.delete", { id });
}

export async function restorePage(
  { writer }: Pick<PagePorts, "writer">,
  id: string,
): Promise<void> {
  await writer.execute("doc.restore", { id });
}

// A hosted page's text is not in this database, so there only pages inside and collections ask.
export async function asksBeforeTrash(
  { reads }: Pick<PagePorts, "reads">,
  id: string,
): Promise<boolean> {
  const [[page], children, definition] = await Promise.all([
    reads.once("page", { id, text: true }),
    reads.once("children", { parentId: id, limit: 1 }),
    reads.once("definition", { id }),
  ]);
  return hasContent({
    markdown: page?.body?.markdown,
    children: children.length,
    database: definition.length > 0,
  });
}

// The page in the web app; null where there is no web app to name.
export function pageLink(
  webUrl: string | null,
  workspace: Pick<WorkspaceRow, "id" | "slug">,
  page: { id: string; title: string },
): string | null {
  return webUrl ? webDocUrl(webUrl, workspace.slug ?? workspace.id, page) : null;
}
