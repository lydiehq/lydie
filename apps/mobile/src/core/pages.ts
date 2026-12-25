// What the screens do, each through one contract operation.
import type { OutgoingLink, SearchHit } from "@lydie/contract";
import { uuid } from "@lydie/runtime";

import type { Core } from "./core-host";
import { bodiesBlocked } from "./hosted-workspace";

export const UNTITLED = "Untitled";

// The id is minted here, so the page can open before the write has finished. A hosted top-level page
// goes into the person's private section: without `teamspaceId` every member would see it.
export function createPage(core: Core, parentId: string | null = null) {
  const id = uuid();
  const created = core.runtime.execute("doc.create", {
    workspaceId: core.workspaceId,
    id,
    parentId,
    title: UNTITLED,
    ...(core.hosted && parentId === null ? { teamspaceId: null } : {}),
  });
  return { id, created };
}

export async function renamePage(core: Core, id: string, title: string): Promise<void> {
  await core.runtime.execute(
    "doc.rename",
    { id, title: title.trim().slice(0, 255) || UNTITLED },
    { coalesce: `title:${id}` },
  );
}

// Not on the undo stack: the editor has its own text history.
export async function saveBody(core: Core, id: string, markdown: string): Promise<void> {
  if (core.hosted) throw bodiesBlocked();
  await core.runtime.execute("doc.updateBody", { id, markdown }, { history: false });
}

// The page a link in a body leads to, from the links indexed when that body was saved. `written` is
// the link's target as the text has it (`Title`, `../Folder/Note.md#Heading`).
export function linkedPage(links: readonly OutgoingLink[], written: string): string | null {
  const spellings = new Set([written, written.split("#")[0]!]);
  try {
    for (const text of [...spellings]) spellings.add(decodeURI(text));
  } catch {
    // Not an encoded address.
  }
  return links.find((link) => link.target && spellings.has(link.targetRef))?.target?.id ?? null;
}

const SEARCH_LIMIT = 50;

// Calls `onHits` with what this phone finds, and again when a hosted workspace's server adds the
// pages whose text matches. Offline the first answer stands.
export async function searchPages(
  core: Pick<Core, "store" | "workspaceId" | "hosted">,
  text: string,
  onHits: (hits: SearchHit[]) => void,
): Promise<void> {
  const here = await core.store.search(core.workspaceId, text, { limit: SEARCH_LIMIT });
  onHits(here);
  if (!core.hosted) return;
  const there = await core.hosted.search(text, SEARCH_LIMIT).catch(() => []);
  const known = new Set(here.map((hit) => hit.id));
  const more = there.filter((hit) => !known.has(hit.id));
  if (more.length > 0) onHits([...here, ...more]);
}
