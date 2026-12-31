import { deriveId, readContent } from "@lydie/bridge-fs/browser";
import type { PeerDocument, VaultFiles } from "@lydie/bridge-fs/browser";
import { baseFileFor, compareNames, fileNameFor, uniqueName } from "@lydie/contract";
import { toBase } from "@lydie/contract/files";
import { treePlacement } from "@lydie/relay";
import type { Placement, SyncClient } from "@lydie/relay";

import { Workspace } from "./workspace.ts";

// Each document as the folder and the workspace last agreed on it.
export type Agreed = Map<string, PeerDocument>;

const json = (value: unknown) => `${JSON.stringify(value, null, 2)}\n`;

// Writes the workspace a device holds into an empty folder, in one pass and without opening a
// page, as the file bridge keeps a folder: opening it as a vault then indexes every document
// under its own id and in its order. Resolves what it wrote, for `FolderPeer`.
export async function materialise(options: {
  client: SyncClient;
  files: VaultFiles;
  workspaceId: string;
  placement?: Placement;
}): Promise<Agreed> {
  const { client, files, workspaceId } = options;
  const workspace = new Workspace(client, options.placement ?? treePlacement(client));
  const agreed: Agreed = new Map();
  for (const id of workspace.places().keys()) agreed.set(id, workspace.document(id)!);

  const keys = new Map<string, string>();
  const keyOf = (d: PeerDocument): string => {
    let key = keys.get(d.id);
    if (key === undefined) {
      key = d.parentId === null ? d.title : `${keyOf(agreed.get(d.parentId)!)}/${d.title}`;
      keys.set(d.id, key);
    }
    return key;
  };
  const live = [...agreed.values()].filter((d) => !d.trashed);
  const trashed = [...agreed.values()].filter((d) => d.trashed);
  for (const d of live) keyOf(d);
  const taken = new Set<string>();
  for (const d of trashed) {
    const name = uniqueName(fileNameFor(d.title), taken);
    taken.add(name);
    keys.set(d.id, `.trash/${name}`);
  }

  // What was trashed with its folder comes back with it, which the time says.
  const now = Date.now();
  const rootOf = (d: PeerDocument, depth = 0): PeerDocument => {
    const parent = d.parentId === null ? undefined : agreed.get(d.parentId);
    return parent?.trashed && depth < agreed.size ? rootOf(parent, depth + 1) : d;
  };
  const times = new Map<string, string>();
  const deletedAt = (d: PeerDocument) => {
    const root = rootOf(d).id;
    if (!times.has(root)) times.set(root, new Date(now + times.size).toISOString());
    return times.get(root)!;
  };

  const properties = new Map(
    [...agreed.values()].flatMap((d) => d.database?.properties ?? []).map((p) => [p.id, p]),
  );
  const ids: Record<string, string> = {};
  const trash: Record<string, unknown> = {};
  const writes: [path: string, text: string][] = [];
  const folders: string[] = [];
  for (const d of agreed.values()) {
    const key = keys.get(d.id)!;
    if (d.text === null) folders.push(key);
    else writes.push([`${key}.md`, d.text]);
    if (d.database) {
      const text = toBase(
        { id: d.id, ...d.database },
        {
          folder: key,
          linkFor: (id) => keys.get(id) ?? null,
          resolveProperty: (id) => properties.get(id) ?? null,
        },
      );
      writes.push([`${key}/${baseFileFor(key)}`, text]);
    }
    if (d.trashed) {
      const { title, parentId, sortKey } = d;
      trash[d.id] = { key, title, deletedAt: deletedAt(d), parentId, sortKey };
    } else {
      const own = d.text === null ? null : readContent(d.text).id;
      if ((own ?? deriveId(workspaceId, key)) !== d.id) ids[key] = d.id;
    }
  }

  const children = new Map<string | null, PeerDocument[]>();
  for (const d of live) {
    const siblings = children.get(d.parentId);
    if (siblings) siblings.push(d);
    else children.set(d.parentId, [d]);
  }
  const order: Record<string, string[]> = {};
  for (const [parent, siblings] of children) {
    const names = siblings
      .sort((a, b) =>
        a.sortKey !== b.sortKey ? (a.sortKey < b.sortKey ? -1 : 1) : a.id < b.id ? -1 : 1,
      )
      .map((d) => d.title);
    const byName = [...names].sort(compareNames);
    if (names.some((name, i) => name !== byName[i])) {
      order[parent === null ? "" : keys.get(parent)!] = names;
    }
  }

  for (const folder of folders) await files.mkdir(folder);
  writes.push([".lydie/workspace.json", json({ version: 1, workspaceId })]);
  for (const [name, record] of Object.entries({ ids, order, trash })) {
    if (Object.keys(record).length) writes.push([`.lydie/${name}.json`, json(record)]);
  }
  for (let i = 0; i < writes.length; i += 32) {
    await Promise.all(writes.slice(i, i + 32).map(([path, text]) => files.write(path, text)));
  }
  return agreed;
}
