import { belowBase, parseAppUrl } from "@lydie/app/url";
import { isUuid } from "@lydie/contract";
import type { WorkspaceScope } from "@lydie/plugin-api/hosted";

import { opensLastWorkspace } from "./routes.ts";

export const LOCAL: WorkspaceScope = { kind: "local", workspaceId: null };

// The workspace a URL names: a hosted one under `w/<slug or id>/` (its `workspaceId` is what the
// URL says, to be resolved), this browser's own for any other page. Null at the app's base and
// for a page any workspace shows (`opensLastWorkspace`), which open the workspace opened last.
export function linkedScope(base: string, pathname: string): WorkspaceScope | null {
  const below = belowBase(base, pathname);
  if (!below || opensLastWorkspace(below)) return null;
  const { workspace } = parseAppUrl(below);
  return workspace ? { kind: "hosted", workspaceId: workspace } : LOCAL;
}

export type ScopeDecision = {
  scope: WorkspaceScope;
  // A hosted workspace that needs a sign-in first: offered over this browser's workspace. Named
  // as the URL or the preference names it (a slug is resolved once signed in).
  wanted: WorkspaceScope | null;
  // Why the workspace the URL names is not the one that opens.
  notice: string | null;
  // The workspace opened last is not this person's: it is to be forgotten.
  isLastForeign: boolean;
};

// Which workspace a window opens: the one its URL names, else the one opened last.
export async function decideScope(input: {
  linked: WorkspaceScope | null;
  preferred: WorkspaceScope | null;
  // Asked only for a hosted workspace.
  signedIn: () => Promise<boolean>;
  // The id of a workspace the signed-in user can open, from its slug or id; null when there is
  // none, undefined when the server could not be asked. A workspace this browser has listed for them
  // before answers without the network.
  resolve: (ref: string) => Promise<string | null | undefined>;
}): Promise<ScopeDecision> {
  const { linked, preferred } = input;
  const named = linked ?? preferred ?? LOCAL;
  const local = { scope: LOCAL, wanted: null, notice: null, isLastForeign: false };
  if (named.kind !== "hosted") return local;
  if (!(await input.signedIn())) return { ...local, wanted: named };
  const id = await input.resolve(named.workspaceId);
  if (id && linked) return { ...local, scope: { kind: "hosted", workspaceId: id } };
  const notice = linked ? "That workspace is not one of yours, or could not be reached" : null;
  if (preferred?.kind !== "hosted") return { ...local, notice };
  // Whoever used this browser before may have opened it, and signing in at a link makes it the last one.
  const ref = preferred.workspaceId;
  const last = linked && ref !== named.workspaceId ? await input.resolve(ref) : id;
  if (last === null) return { ...local, notice, isLastForeign: true };
  // The server could not be asked: it opens offline.
  const workspaceId = last ?? (isUuid(ref) ? ref : null);
  return { ...local, notice, ...(workspaceId && { scope: { kind: "hosted", workspaceId } }) };
}
