import { deriveId, readContent } from "@lydie/bridge-fs/browser";
import type { PeerDocument, VaultFiles } from "@lydie/bridge-fs/browser";
import { baseFileFor, compareNames, fileNameFor, uniqueName } from "@lydie/contract";
import { toBase } from "@lydie/contract/files";

import type { Pages } from "./pages.ts";
import { keepFirst } from "./rows.ts";
import { Workspace } from "./workspace.ts";

export class FolderNotEmptyError extends Error {
  override readonly name = "FolderNotEmptyError";
  constructor() {
    super("Choose an empty folder: what is in this one could be taken for the workspace's pages");
  }
}

const json = (value: unknown) => `${JSON.stringify(value, null, 2)}\n`;

// There from before the first file is written until what was written is stored.
const UNFINISHED = ".lydie/first-copy";

// Makes a folder the workspace's: an empty one is filled, in one pass, as the file bridge keeps a folder, so
// that opening it as a vault indexes every document under its own id and in its order. One that is the
// workspace's already stays as it is, unless the run that filled it ended before it was done.
export async function materialise(options: {
  pages: Pages;
  files: VaultFiles;
  workspaceId: string;
}): Promise<void> {
  const { pages, files, workspaceId } = options;
  if (await files.stat(UNFINISHED)) await clear(files, pages);
  else {
    const config = await files.readText(".lydie/workspace.json");
    if (config && (JSON.parse(config) as { workspaceId?: unknown }).workspaceId === workspaceId)
      return;
    if ((await files.list(""))?.some((entry) => entry.name !== ".DS_Store")) {
      throw new FolderNotEmptyError();
    }
  }
  await pages.whenComplete();
  await files.write(UNFINISHED, "");
  const agreed = await fill(pages, files, workspaceId);
  keepFirst(pages, agreed);
  await pages.save();
  await files.remove(UNFINISHED);
}

// What an unfinished copy wrote. A file of the person's own, put there meanwhile, stays.
async function clear(files: VaultFiles, pages: Pages): Promise<void> {
  const walk = async (at: string): Promise<void> => {
    for (const { name, kind } of (await files.list(at)) ?? []) {
      const path = at ? `${at}/${name}` : name;
      if (path === ".lydie") continue;
      if (kind === "dir") {
        await walk(path);
        await files.removeIfEmpty(path);
        continue;
      }
      const text = name.endsWith(".md") ? await files.readText(path) : null;
      const id = text === null ? null : readContent(text).id;
      if (name.endsWith(".base") || (id !== null && pages.knows(id))) await files.remove(path);
    }
  };
  await walk("");
  for (const name of ["ids", "order", "trash"]) await files.remove(`.lydie/${name}.json`);
}

async function fill(pages: Pages, files: VaultFiles, workspaceId: string) {
  const agreed = new Map<string, PeerDocument>();
  const workspace = new Workspace(pages);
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
