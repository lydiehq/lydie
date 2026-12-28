import type { Core } from "../src/core-host.ts";

// As sync writes it once the server has a page made here: its text is not asked for before that.
export async function markKnown({ store, workspaceId }: Core, pageId: string): Promise<void> {
  await store.db.execute("UPDATE documents SET scope_id = ? WHERE id = ?", [pageId, pageId]);
  await store.db.execute(
    "INSERT INTO access_scope_members (id, scope_id, workspace_id, level) VALUES (?, ?, ?, 'edit')",
    [`member-${pageId}`, pageId, workspaceId],
  );
}
