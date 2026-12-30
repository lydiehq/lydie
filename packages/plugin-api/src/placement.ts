// New pages made from the UI go first among their siblings, as in Notion, where they are seen at
// once. `doc.create` itself appends, which is what the API, MCP and CLI want: an agent writing
// a list of pages expects them in the order it made them.
import { checkMove } from "@lydie/contract/screens";
import type { MoveTarget } from "@lydie/contract/screens";

import type { Backend } from "./backend.ts";
import type { AppCore, OpenOptions } from "./plugin-core.ts";

// Spread into `doc.create`: the first live sibling as `beforeId`, nothing when there is none.
export async function atTop(
  backend: Pick<Backend, "query">,
  workspaceId: string,
  parentId: string | null,
): Promise<{ beforeId?: string }> {
  const [first] = await backend.query("doc.children", { workspaceId, parentId });
  return first ? { beforeId: first.id } : {};
}

// Makes a page and opens it. The id comes first, so the open starts in the same task as the
// write: lists mark the new row (`TabInfo.opening`) in the frame it paints, not the page that was
// open, which has just moved down a row. `create` writes the page with that id; it must start
// the write before it awaits anything. Resolves with the id once the page exists.
export async function createAndOpen(
  app: Pick<AppCore, "backend" | "openDoc">,
  create: (id: string) => Promise<unknown>,
  options?: Omit<OpenOptions, "after">,
): Promise<string> {
  const id = app.backend.newId();
  const created = create(id);
  app.openDoc(id, { ...options, after: created });
  await created;
  return id;
}

// Whether the pages may go there: asks first when other people would see them, or fewer. Rejects with why
// when the server would turn it down.
export async function confirmMove(
  app: Pick<AppCore, "backend" | "confirm" | "services">,
  ids: readonly string[],
  to: MoveTarget,
): Promise<boolean> {
  const { backend, services } = app;
  const { mode, workspaceId } = backend.info;
  if (mode !== "synced") return true;
  const state = services?.account?.state.get();
  const found = await checkMove(
    {
      access: async (id) => (await backend.query("doc.access", { id }))[0],
      teamspaces: () => backend.query("workspace.teamspaces", { workspaceId }),
    },
    !state || state.status === "signed-out" ? "" : state.user.id,
    ids,
    to,
  );
  if (!found) return true;
  if ("refusal" in found) throw new Error(found.refusal);
  return app.confirm({ ...found.question, confirmLabel: "Move" });
}
