// What of a workspace is for one person: what others said to them, and the rows they are on.
import type { ActorRef } from "@lydie/contract";

import type { StoreQuery } from "./queries.ts";

export type SaidToMe = {
  id: string;
  // The thread itself, also when the row is one of its replies.
  threadId: string;
  isReply: boolean;
  documentId: string;
  title: string;
  body: string;
  createdAt: string;
  createdBy: ActorRef | null;
};

// Newest first: replies in threads the person started, wrote in before, or that are on a page they made,
// and comments on pages they made. Not what they wrote themselves; what an agent wrote for them is
// said to them too. Notes ask for no answer, so a new one is left out.
export function saidTo(
  workspaceId: string,
  userId: string,
  options: { limit: number },
): StoreQuery<SaidToMe> {
  return {
    name: "saidTo",
    sql: `SELECT t.id, coalesce(t.parent_id, t.id) AS thread_id, t.parent_id IS NOT NULL AS is_reply,
                 t.document_id, d.title, t.body, t.created_at, t.created_by
          FROM threads t
          JOIN documents d ON d.id = t.document_id AND d.deleted_at IS NULL
          LEFT JOIN threads r ON r.id = t.parent_id
          WHERE t.workspace_id = ? AND t.deleted_at IS NULL AND t.created_by IS NOT ?
            AND CASE WHEN t.parent_id IS NULL THEN t.kind = 'comment' AND d.created_by = ?
                ELSE r.deleted_at IS NULL AND r.kind != 'edit' AND (r.created_by = ? OR d.created_by = ?
                  OR EXISTS (SELECT 1 FROM threads mine
                             WHERE mine.document_id = t.document_id AND mine.parent_id = t.parent_id
                               AND mine.created_by = ? AND mine.deleted_at IS NULL
                               AND mine.created_at <= t.created_at))
                END
          ORDER BY t.created_at DESC, t.id LIMIT ?`,
    parameters: [workspaceId, userId, userId, userId, userId, userId, options.limit],
    map: (row) => ({
      id: String(row.id),
      threadId: String(row.thread_id),
      isReply: Boolean(row.is_reply),
      documentId: String(row.document_id),
      title: String(row.title ?? ""),
      body: String(row.body ?? ""),
      createdAt: String(row.created_at),
      createdBy: (row.created_by as string | null) ?? null,
    }),
    key: (row) => row.id,
  };
}

export type AssignedToMe = {
  documentId: string;
  propertyId: string;
  // "Assignee", "Owner": what the person is on the row.
  property: string;
  title: string;
  updatedAt: string;
  updatedBy: ActorRef | null;
};

// The rows of collections that name the person in a person property. Not when or by whom they were
// put there: nothing stored says that. CROSS JOIN: from the properties to their rows, where SQLite
// would go through every page.
export function assignedTo(workspaceId: string, userId: string): StoreQuery<AssignedToMe> {
  return {
    name: "assignedTo",
    sql: `SELECT d.id AS document_id, p.id AS property_id, p.name AS property, d.title,
                 d.updated_at, d.updated_by
          FROM database_properties p
          JOIN databases b ON b.id = p.database_id AND b.deleted_at IS NULL
          CROSS JOIN doc_props d ON d.parent_id = p.database_id
          WHERE p.workspace_id = ? AND p.type = 'person' AND p.deleted_at IS NULL
            AND d.deleted_at IS NULL
            AND EXISTS (SELECT 1 FROM json_each(
                  d.props, '$.' || json_quote(p.key)) v
                WHERE v.value = ?)
          ORDER BY d.id, p.id`,
    parameters: [workspaceId, userId],
    map: (row) => ({
      documentId: String(row.document_id),
      propertyId: String(row.property_id),
      property: String(row.property ?? ""),
      title: String(row.title ?? ""),
      updatedAt: String(row.updated_at),
      updatedBy: (row.updated_by as string | null) ?? null,
    }),
    key: (row) => `${row.documentId}:${row.propertyId}`,
    // doc_props is written by triggers, which report no changes of their own.
    tables: ["documents", "databases", "database_properties"],
  };
}
