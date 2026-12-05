import type { Document } from "@lydie/contract";

import type { DbRead } from "./ports.ts";
import { linkKey } from "./text.ts";

const FALLBACK_TITLE = "Synced block";
const TITLE_LENGTH = 60;

// Characters a title cannot hold and stay a wiki-link target and a file name everywhere.
const UNSAFE = /[\\/:*?"<>|#^[\]]/;

// The synced block's title from its content: the first heading, else the first line, without its
// Markdown (list markers, checkboxes, emphasis, link brackets).
export function syncedBlockTitle(markdown: string): string {
  const lines = markdown
    .split("\n")
    .map((line) => line.trim())
    .filter((line) => line && !/^(```|~~~|---|\*\*\*|:::|\$\$|%%)/.test(line));
  const line = lines.find((l) => /^#{1,6}\s/.test(l)) ?? lines[0] ?? "";
  const text = line
    .replace(/^#{1,6}\s+/, "")
    .replace(/^>\s*(\[![^\]]*\][+-]?\s*)?/, "")
    .replace(/^([-*+]|\d+[.)])\s+(\[[ xX]\]\s+)?/, "")
    .replace(/!?\[\[([^\]|]*\|)?([^\]]*)\]\]/g, "$2")
    .replace(/\[([^\]]*)\]\([^)]*\)/g, "$1")
    .replace(/\s\^[A-Za-z0-9-]+$/, "")
    .replace(/[*_~=`]/g, "")
    .replace(new RegExp(UNSAFE, "g"), " ")
    .replace(/\s+/g, " ")
    .trim()
    .replace(/^\.+/, "");
  if (!text) return FALLBACK_TITLE;
  if (text.length <= TITLE_LENGTH) return text;
  const cut = text.slice(0, TITLE_LENGTH);
  const space = cut.lastIndexOf(" ");
  return (space > TITLE_LENGTH / 2 ? cut.slice(0, space) : cut).trim();
}

// `title`, or "title 1", "title 2", … when a sibling has it already (Obsidian's rule for names, so a
// folder can hold the files side by side).
export async function freeTitle(
  tx: DbRead,
  workspaceId: string,
  parentId: string,
  title: string,
): Promise<string> {
  const taken = new Set(
    (await tx.docs.children(workspaceId, parentId)).map((d) => linkKey(d.title)),
  );
  if (!taken.has(linkKey(title))) return title;
  for (let n = 1; ; n++) {
    const next = `${title} ${n}`;
    if (!taken.has(linkKey(next))) return next;
  }
}

// What the embed names: the title when no other live document has it, else the path of titles from
// the top (Obsidian resolves both); the id when a title on the way cannot be part of a path.
export async function embedTarget(tx: DbRead, doc: Document): Promise<string> {
  const same = tx.docs.findAllByLinkKey
    ? await tx.docs.findAllByLinkKey(doc.workspaceId, linkKey(doc.title))
    : [await tx.docs.findByLinkKey(doc.workspaceId, linkKey(doc.title))].filter(
        (d): d is Document => d !== null,
      );
  const writable = (title: string) => title.trim() !== "" && !UNSAFE.test(title);
  if (same.every((d) => d.id === doc.id) && writable(doc.title)) return doc.title;
  const path = [doc];
  for (let id = doc.parentId; id;) {
    const parent = await tx.docs.get(id);
    if (!parent) break;
    path.unshift(parent);
    id = parent.parentId;
  }
  const titles = path.map((d) => d.title);
  return titles.every(writable) ? titles.join("/") : doc.id;
}
