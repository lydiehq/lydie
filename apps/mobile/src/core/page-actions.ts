// What a page offers in its menu, and what each choice does. The operations keep their own rules (a
// page cannot go into its own subtree); here is what a phone can say before it tries.
import { webDocUrl } from "@lydie/contract";
import type { AccessLevelValue, Favorite, WorkspaceRow } from "@lydie/contract";
import { uuid } from "@lydie/runtime";
import { queries, queryDefinition } from "@lydie/store";

import { createRow } from "./collection";
import type { CreatedRow } from "./collection";
import { rememberedView } from "./collection-view";
import type { Core } from "./core-host";
import type { PageKind } from "./page-kind";
import { createPage, UNTITLED } from "./pages";

export type { PageKind } from "./page-kind";

export type PageActionId =
  "open" | "new-inside" | "rename" | "duplicate" | "favorite" | "move" | "copy-link" | "trash";

export type PageAction = { id: PageActionId; title: string };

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

const reads = (level: AccessLevelValue | null | undefined) =>
  level === "view" || level === "comment";

export function pageActions(page: PageSituation): PageAction[] {
  const { kind, hosted, level } = page;
  const edits = !hosted || (level !== undefined && !reads(level));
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
  core: Pick<Core, "runtime">,
  id: string,
  on: boolean,
): Promise<void> {
  await core.runtime.execute(on ? "favorite.add" : "favorite.remove", { documentId: id });
}

// A top-level page in a section of the tree: a teamspace, or null for the private one.
export async function newPageInSection(
  core: Core,
  teamspaceId: string | null,
  title = UNTITLED,
): Promise<string> {
  const id = uuid();
  if (teamspaceId) core.tree.place(id, teamspaceId);
  await core.runtime.execute("doc.create", {
    workspaceId: core.workspaceId,
    id,
    parentId: null,
    title: title.trim().slice(0, 255) || UNTITLED,
    // Said also for the private section: without it every member would see the page.
    ...(core.hosted ? { teamspaceId } : {}),
  });
  return id;
}

// In a collection it is a row of the view last open there, made as its "New" makes one.
export async function newPageInside(core: Core, id: string): Promise<CreatedRow & { id: string }> {
  const [[definition], viewId] = await Promise.all([
    queryDefinition(core.store, id),
    rememberedView(core.store, id),
  ]);
  const view = definition?.views.find((v) => v.id === viewId) ?? definition?.views[0];
  // `me` matters to a view that was changed and not saved, which this one is not.
  const made =
    definition && view ? createRow(core, definition, { view, me: "" }) : createPage(core, id);
  const created = await made.created;
  const withoutText = "withoutText" in created && created.withoutText;
  // So it is there to see on the way back.
  const parent = core.tree.getSnapshot().rows.find((row) => row.id === id);
  if (parent && !parent.collection && !parent.expanded) core.tree.toggle(id);
  return { id: made.id, withoutText };
}

export async function duplicateRow(
  core: Pick<Core, "store" | "runtime">,
  id: string,
): Promise<void> {
  const databaseId = (await core.store.getDoc(id, { includeBody: false }))?.document.parentId;
  if (!databaseId) return;
  await core.runtime.execute("database.duplicateRows", { databaseId, rowIds: [id] });
}

// Why the server would turn a move down, so it is not shown here and then taken back.
export async function moveRefusal(
  core: Pick<Core, "store" | "hosted">,
  id: string,
  parentId: string | null,
): Promise<string | null> {
  if (!core.hosted || parentId === null) return null;
  const [[page], [target]] = await Promise.all([
    core.store.query(queries.myAccess(id)),
    core.store.query(queries.myAccess(parentId)),
  ]);
  if (!page || !target) return "That page is not on this device.";
  if (reads(target.level)) return "You can view that page but not add to it.";
  const sameSpace =
    page.teamspaceId === target.teamspaceId && page.privateOwnerId === target.privateOwnerId;
  // Another space means other people: that takes full access. A page not sent yet has no space here.
  if (!sameSpace && page.level === "edit") {
    return "Moving it there changes who can see it, which takes full access to the page.";
  }
  return null;
}

// Puts the page last in `parentId`, or at the top level for null.
export async function movePage(
  core: Pick<Core, "store" | "runtime" | "hosted">,
  id: string,
  parentId: string | null,
): Promise<void> {
  const refusal = await moveRefusal(core, id, parentId);
  if (refusal) throw new Error(refusal);
  await core.runtime.execute("doc.move", { id, parentId });
}

export async function trashPage(core: Pick<Core, "runtime">, id: string): Promise<void> {
  await core.runtime.execute("doc.delete", { id });
}

export async function restorePage(core: Pick<Core, "runtime">, id: string): Promise<void> {
  await core.runtime.execute("doc.restore", { id });
}

// The page in the web app; null where there is no web app to name.
export function pageLink(
  webUrl: string | null,
  workspace: Pick<WorkspaceRow, "id" | "slug">,
  page: { id: string; title: string },
): string | null {
  return webUrl ? webDocUrl(webUrl, workspace.slug ?? workspace.id, page) : null;
}
