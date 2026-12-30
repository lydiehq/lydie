// What the screens do, each through one contract operation.
import type { OutgoingLink, SearchHit } from "@lydie/contract";
import * as screens from "@lydie/contract/screens";
import { uuid } from "@lydie/runtime";
import { pageReads } from "@lydie/store";

import type { Core } from "./core-host.ts";
import { bodiesBlocked } from "./hosted-workspace.ts";

export { UNTITLED } from "@lydie/contract/screens";

export const createPage = (
  {
    store,
    runtime,
    workspaceId,
    hosted,
  }: Pick<Core, "store" | "runtime" | "workspaceId" | "hosted">,
  parentId: string | null = null,
) =>
  screens.createPage(
    {
      reads: pageReads(store, workspaceId),
      writer: runtime,
      newId: uuid,
      workspaceId,
      hosted: hosted !== null,
    },
    parentId,
  );

export const renamePage = ({ runtime }: Pick<Core, "runtime">, id: string, title: string) =>
  screens.renamePage({ writer: runtime }, id, title);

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
