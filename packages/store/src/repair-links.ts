import { isUuid } from "@lydie/contract";
import { targetKey, uuid } from "@lydie/runtime";
import type { LockContext } from "@powersync/common";

type Wanted = {
  source: string;
  workspace: string;
  key: string;
  ref: string;
  target: string | null;
};
type Held = { id: string; source: string; key: string; ref: string; target: string | null };

const identity = (l: Pick<Wanted, "source" | "key" | "ref" | "target">) =>
  [l.source, l.key, l.ref, l.target ?? ""].join("\u0000");

// Makes the links of relations what the rows say: before version 14 they kept a renamed key,
// stayed with a row moved out of its collection, and led nowhere after some undos. For a local
// workspace; a cloud workspace's links are the server's.
export async function repairRelationLinks(tx: LockContext): Promise<void> {
  const wanted = await tx.getAll<Wanted>(
    `SELECT DISTINCT d.id AS source, d.workspace_id AS workspace, p.key AS key, v.value AS ref,
            t.id AS target
     FROM database_properties p
     JOIN databases b ON b.id = p.database_id AND b.deleted_at IS NULL
     JOIN documents d ON d.parent_id = p.database_id
     JOIN json_each(d.properties, '$.' || json_quote(p.key)) v ON v.type = 'text'
     LEFT JOIN documents t ON t.id = v.value AND t.workspace_id = d.workspace_id
     WHERE p.type = 'relation' AND p.deleted_at IS NULL`,
  );
  const missing = new Map(wanted.filter((l) => isUuid(l.ref)).map((l) => [identity(l), l]));
  const held = await tx.getAll<Held>(
    `SELECT id, source_id AS source, source_property AS key, target_ref AS ref, target_id AS target
     FROM links WHERE source_property <> ''`,
  );
  // One that is right is taken out of `missing`, so a second one like it is wrong.
  const wrong = held.filter((l) => isUuid(l.ref) && !missing.delete(identity(l)));
  if (wrong.length > 0)
    await tx.execute("DELETE FROM links WHERE id IN (SELECT value FROM json_each(?))", [
      JSON.stringify(wrong.map((l) => l.id)),
    ]);
  if (missing.size > 0)
    await tx.execute(
      `INSERT INTO links
         (id, workspace_id, source_id, target_id, target_ref, target_key, kind, syntax, source_property)
       SELECT value ->> 'id', value ->> 'workspace', value ->> 'source', value ->> 'target',
              value ->> 'ref', value ->> 'targetKey', 'link', 'wikilink', value ->> 'key'
       FROM json_each(?)`,
      [
        JSON.stringify(
          [...missing.values()].map((l) => ({ ...l, id: uuid(), targetKey: targetKey(l.ref) })),
        ),
      ],
    );
}
