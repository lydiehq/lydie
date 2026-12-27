// What the screens do, each through one contract operation.
import type { OutgoingLink } from "@lydie/contract";
import { uuid } from "@lydie/runtime";

import type { Core } from "./core";

export const UNTITLED = "Untitled";

// The id is minted here, so the page can open before the write has finished.
export function createPage(core: Core, parentId: string | null = null) {
  const id = uuid();
  const created = core.runtime.execute("doc.create", {
    workspaceId: core.workspaceId,
    id,
    parentId,
    title: UNTITLED,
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
