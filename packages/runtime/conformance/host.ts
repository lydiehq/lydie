import type {
  Attachment,
  Block,
  Database,
  DatabaseProperty,
  DatabaseView,
  Document,
  DocumentBody,
  Favorite,
} from "@lydie/contract";

import { createMemoryPorts } from "../src/memory/index.ts";
import type { Db, LinkRow, Search, ThreadRow } from "../src/ports.ts";
import type { VersionRecord, VersionStore } from "../src/versions.ts";
import type { Recording, Row, State } from "./recording.ts";

// What a store gives to be tested: its ports, and its rows as they are.
export type Host = {
  db: Db;
  search: Search;
  versions: VersionStore;
  dump(): Promise<State>;
  // The rest of a seed goes in through the ports; a workspace's own row has no insert there.
  addWorkspace(row: Row): Promise<void>;
};

type Body = DocumentBody & { id: string; workspaceId: string; updatedAt: string };

export type OpenHost = (mode: Recording["mode"]) => Promise<Host>;

function groupBy<T>(items: readonly T[], key: (item: T) => string): Map<string, T[]> {
  const groups = new Map<string, T[]>();
  for (const item of items) groups.set(key(item), [...(groups.get(key(item)) ?? []), item]);
  return groups;
}

// Seeds hold no journal, activity or uploads: a recording makes those with its first steps.
export async function load(host: Host, state: State): Promise<void> {
  for (const row of state.workspaces ?? []) await host.addWorkspace(row);
  const rows = <T>(table: keyof State, nulls: readonly string[]) =>
    (state[table] ?? []).map(
      (row) => ({ ...Object.fromEntries(nulls.map((key) => [key, null])), ...row }) as T,
    );
  await host.db.write(async (tx) => {
    for (const doc of rows<Document>("documents", ["parentId", "deletedAt"]))
      await tx.docs.insert(doc);
    for (const { id, workspaceId, updatedAt, ...body } of rows<Body>("bodies", []))
      await tx.bodies.put(id, workspaceId, body, updatedAt);
    const links = groupBy(
      rows<LinkRow>("links", [
        "targetId",
        "targetHeading",
        "targetBlockId",
        "sourceBlockId",
        "sourceProperty",
      ]),
      (link) => link.sourceId,
    );
    for (const [sourceId, list] of links) await tx.links.replaceFrom(sourceId, list);
    const blocks = groupBy(rows<Block>("blocks", []), (block) => block.docId);
    for (const [docId, list] of blocks)
      await tx.blocks!.replaceFor(
        docId,
        (state.documents ?? []).find((d) => d.id === docId)!.workspaceId as string,
        list,
      );
    for (const row of rows<Attachment>("attachments", ["documentId", "deletedAt"]))
      await tx.attachments!.insert(row);
    const thread = ["parentId", "kind", "anchor", "resolvedAt", "resolvedBy", "sessionId"];
    for (const row of rows<ThreadRow>("threads", [...thread, "deletedAt"]))
      await tx.threads!.insert(row);
    for (const row of rows<Favorite>("favorites", [])) await tx.favorites!.insert(row);
    for (const row of rows<Database>("databases", ["deletedAt"])) await tx.databases!.insert(row);
    for (const row of rows<DatabaseProperty>("properties", ["deletedAt"]))
      await tx.databases!.insertProperty(row);
    for (const row of rows<DatabaseView>("views", ["deletedAt"]))
      await tx.databases!.insertView(row);
  });
  const versions = groupBy(
    rows<VersionRecord & { markdown: string }>("versions", ["restoredFrom"]),
    (version) => version.documentId,
  );
  for (const [documentId, list] of versions) {
    const texts: Record<string, string> = {};
    const records = list.map(({ markdown, ...record }) => {
      texts[record.id] = markdown;
      return record;
    });
    await host.versions.save(documentId, records, texts);
  }
}

type MemoryPorts = ReturnType<typeof createMemoryPorts>;

export function memoryHost(
  mode: Recording["mode"],
  ports: MemoryPorts = createMemoryPorts(),
): Host {
  return {
    db: ports.db,
    search: ports.search,
    versions: ports.versionStore,
    async dump() {
      const { state } = ports;
      return {
        workspaces: [...state.workspaces.values()],
        documents: [...state.docs.values()],
        bodies: [...state.bodies].map(([id, body]) => ({ id, ...body })),
        links: [...state.links.values()],
        blocks: [...state.blocks.values()].flat(),
        attachments: [...state.attachments.values()],
        threads: [...state.threads.values()],
        favorites: [...state.favorites.values()],
        databases: [...state.databases.values()],
        properties: [...state.properties.values()],
        views: [...state.views.values()],
        versions: [...state.versions.values()].flat().map((v) => ({
          ...v.record,
          markdown: v.markdown,
        })),
        history: state.history,
        activity: state.activity,
        uploads: mode === "hosted" ? state.oplog : [],
      } as State;
    },
    async addWorkspace(row) {
      ports.state.workspaces.set(row.id as string, { slug: null, image: null, ...row } as never);
    },
  };
}

export const openMemoryHost: OpenHost = (mode) => Promise.resolve(memoryHost(mode));
