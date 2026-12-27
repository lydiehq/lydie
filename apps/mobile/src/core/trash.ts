// The trash: what is in it, and what this person may do with each item. Free of React Native.
import { hasContent } from "@lydie/contract";
import type { AccessLevelValue, TrashItem } from "@lydie/contract";
import { queries, queryDefinition } from "@lydie/store";

import type { Core } from "./core-host";

export type TrashEntry = TrashItem & { canRestore: boolean; canDelete: boolean };

export async function listTrash(
  core: Pick<Core, "store" | "runtime" | "workspaceId" | "hosted">,
): Promise<TrashEntry[]> {
  const { items } = await core.runtime.execute("trash.list", { workspaceId: core.workspaceId });
  if (!core.hosted) return items.map((item) => ({ ...item, canRestore: true, canDelete: true }));
  return Promise.all(
    items.map(async (item) => {
      const attachment = item.kind === "attachment";
      const page = attachment ? item.parentId : item.id;
      const [access] = page ? await core.store.query(queries.myAccess(page)) : [];
      // Null: the server has not said yet, as for a page made a moment ago.
      const level: AccessLevelValue | null = access?.level ?? null;
      const edits = level !== "view" && level !== "comment";
      // Deleting a page for good takes full access; a file goes with the right to edit its page.
      return { ...item, canRestore: edits, canDelete: edits && (attachment || level !== "edit") };
    }),
  );
}

export async function restoreItem(
  core: Pick<Core, "runtime">,
  { kind, id }: Pick<TrashItem, "kind" | "id">,
): Promise<void> {
  await core.runtime.execute(kind === "document" ? "doc.restore" : "attachment.restore", { id });
}

export async function deleteForever(
  core: Pick<Core, "runtime">,
  { kind, id }: Pick<TrashItem, "kind" | "id">,
): Promise<void> {
  await core.runtime.execute(kind === "document" ? "doc.purge" : "attachment.purge", { id });
}

export async function emptyTrash(core: Pick<Core, "runtime" | "workspaceId">): Promise<void> {
  await core.runtime.execute("trash.empty", { workspaceId: core.workspaceId });
}

// A hosted page's text is not in this database, so there only pages inside and collections ask.
export async function asksBeforeTrash(
  core: Pick<Core, "store" | "workspaceId">,
  id: string,
): Promise<boolean> {
  const { store, workspaceId } = core;
  const [page, children, definition] = await Promise.all([
    store.getDoc(id),
    store.query(queries.firstChildren(workspaceId, id, { limit: 1 })),
    queryDefinition(store, id),
  ]);
  return hasContent({
    markdown: page?.body?.markdown,
    children: children.length,
    database: definition.length > 0,
  });
}
