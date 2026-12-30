import { normalizeId } from "@lydie/contract";
import type { Document } from "@lydie/contract";

import type { DbRead } from "./ports.ts";
import { linkKey } from "./text.ts";
import type { ExtractedLink } from "./text.ts";

// Link resolution, following Obsidian (help.obsidian.md/links): a target is a title or a path of
// titles ("Folder/Note"), matched case-insensitively, `.md` optional. When several documents
// match, prefer one in the source's own folder, then the shortest path, then tree order. Markdown
// links starting with ./ or ../ are relative to the source. An id resolves by id (in the older ULID spelling too),
// with `.base` after it too. Folders are parent documents, so a document's path is its ancestors'
// titles.

// Path keys from the top level down, e.g. ["projects", "lydie"] for Projects/Lydie/<doc>.
async function folderKeys(tx: DbRead, doc: Document): Promise<string[]> {
  return (await tx.docs.ancestors(doc.id)).map((d) => linkKey(d.title)).reverse();
}

const BASE = /\.base$/i;

// The title key a link target points at. `X.base` (an embedded database, as in Obsidian's
// `![[Tasks.base#View]]`) points at the database document titled X.
export function targetKey(target: string): string {
  return linkKey(target.replace(BASE, ""));
}

function segments(target: string): string[] {
  return target
    .replace(/\\/g, "/")
    .split("/")
    .map((s) => s.trim())
    .filter((s) => s !== "" && s !== ".");
}

export async function resolveLink(
  tx: DbRead,
  source: Document,
  link: Pick<ExtractedLink, "target" | "syntax">,
): Promise<string | null> {
  return (await resolveLinks(tx, source, [link]))[0] ?? null;
}

// Whether a link resolves relative to its source's folder (Markdown `./x`, `../x`).
export function isRelativeLink(link: Pick<ExtractedLink, "target" | "syntax">): boolean {
  return link.syntax === "markdown" && /^\.\.?\//.test(link.target);
}

// resolveLink for every link of a document at once: the ids and the title keys are each looked
// up in one round trip, each distinct key once.
export async function resolveLinks(
  tx: DbRead,
  source: Document,
  links: readonly Pick<ExtractedLink, "target" | "syntax">[],
): Promise<(string | null)[]> {
  if (links.length === 0) return [];
  const ids = links.map((l) => normalizeId(l.target.replace(BASE, "")));
  const byId = await getDocs(
    tx,
    ids.filter((id) => id !== null),
  );
  type Parsed =
    { resolved: string | null } | { link: (typeof links)[number]; parts: string[]; key: string };
  const parsed = links.map((link, i): Parsed => {
    const id = ids[i];
    const found = id ? byId.get(id) : undefined;
    if (found && found.workspaceId === source.workspaceId && !found.deletedAt) {
      return { resolved: found.id };
    }
    const parts = segments(link.target);
    const name = parts.pop();
    return name ? { link, parts, key: targetKey(name) } : { resolved: null };
  });
  const keys = [...new Set(parsed.flatMap((p) => ("key" in p ? [p.key] : [])))];
  const candidatesOf =
    keys.length > 0 ? await tx.docs.findAllByLinkKeys(source.workspaceId, keys) : new Map();
  const folderOf = folderCache(tx);
  const out: (string | null)[] = [];
  for (const p of parsed) {
    if ("resolved" in p) out.push(p.resolved);
    else out.push(await pick(folderOf, source, p.link, p.parts, candidatesOf.get(p.key) ?? []));
  }
  return out;
}

async function getDocs(tx: DbRead, ids: readonly string[]): Promise<Map<string, Document>> {
  const unique = [...new Set(ids)];
  if (unique.length === 0) return new Map();
  return new Map((await tx.docs.getMany(unique)).map((d) => [d.id, d]));
}

// Folder keys by document, for one resolution pass (documents under one folder share a lookup).
function folderCache(tx: DbRead) {
  const byParent = new Map<string | null, Promise<string[]>>();
  return (doc: Document): Promise<string[]> => {
    let keys = byParent.get(doc.parentId);
    if (!keys) {
      keys = folderKeys(tx, doc);
      byParent.set(doc.parentId, keys);
    }
    return keys;
  };
}

async function pick(
  folderOf: (doc: Document) => Promise<string[]>,
  source: Document,
  link: Pick<ExtractedLink, "target" | "syntax">,
  parts: string[],
  candidates: readonly Document[],
): Promise<string | null> {
  if (candidates.length === 0) return null;
  if (candidates.length === 1 && parts.length === 0) return candidates[0]!.id;

  const dirKeys = parts.filter((p) => p !== "..").map(linkKey);
  // A collection's file is inside its own folder, so a path to it (as the folder bridge and Obsidian
  // write one: `Books/Books.base`) names the collection twice.
  const namesOwnFolder =
    BASE.test(link.target) &&
    dirKeys.length > 0 &&
    dirKeys.at(-1) === targetKey(link.target.split("/").at(-1)!);
  const sourceFolder = await folderOf(source);
  let wanted: string[] | null = null;
  if (isRelativeLink(link)) {
    wanted = [...sourceFolder];
    for (const part of parts) {
      if (part === "..") wanted.pop();
      else wanted.push(linkKey(part));
    }
  }
  const scored: { doc: Document; folder: string[] }[] = [];
  for (const doc of candidates) scored.push({ doc, folder: await folderOf(doc) });

  const same = (a: string[], b: string[]) => a.length === b.length && a.every((k, i) => k === b[i]);
  if (wanted) {
    const inFolder = (folder: string[]) => scored.find((c) => same(c.folder, folder));
    const exact = inFolder(wanted) ?? (namesOwnFolder ? inFolder(wanted.slice(0, -1)) : undefined);
    if (exact) return exact.doc.id;
  }
  const under = (dirs: string[]) =>
    scored.filter((c) => dirs.length === 0 || same(c.folder.slice(-dirs.length), dirs));
  let matching = under(dirKeys);
  if (matching.length === 0 && namesOwnFolder) matching = under(dirKeys.slice(0, -1));
  if (matching.length === 0) return null;
  const inSourceFolder = matching.find((c) => same(c.folder, sourceFolder));
  if (inSourceFolder) return inSourceFolder.doc.id;
  // Candidates arrive in tree order, and sort is stable, so ties keep it.
  return matching.sort((a, b) => a.folder.length - b.folder.length)[0]!.doc.id;
}
