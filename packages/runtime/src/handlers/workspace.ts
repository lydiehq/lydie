import { LydieError } from "@lydie/contract";
import type { Operations, WorkspaceSummary } from "@lydie/contract";

import { exportFilename, exportWorkspace, zipStream } from "../export.ts";
import type { WorkspaceRecord } from "../ports.ts";
import type { Handlers } from "../runtime.ts";
import { unsupported } from "./doc.ts";

// Roles are the core's; whoever has a workspace on their own device owns it.
const summaryOf = (row: WorkspaceRecord): WorkspaceSummary => ({ ...row, role: "owner" });

export const workspaceHandlers: Handlers<Operations> = {
  async "workspace.rename"(ctx, input) {
    const workspaces = ctx.tx.workspaces ?? unsupported("Renaming a workspace");
    const before = await workspaces.get(input.workspaceId);
    if (!before) throw new LydieError("not_found", `Workspace ${input.workspaceId} not found`);
    if (input.slug !== undefined && before.slug === null) {
      throw new LydieError("invalid_input", "Only a cloud workspace has a slug");
    }
    const name = input.name !== undefined && input.name !== before.name ? input.name : undefined;
    const slug = input.slug !== undefined && input.slug !== before.slug ? input.slug : undefined;
    if (name === undefined && slug === undefined) return summaryOf(before);
    const patch = {
      ...(name !== undefined ? { name } : {}),
      ...(slug !== undefined ? { slug } : {}),
    };
    await workspaces.update(input.workspaceId, { ...patch, updatedAt: ctx.now });
    ctx.inverse("workspace.rename", {
      workspaceId: input.workspaceId,
      ...(name !== undefined ? { name: before.name } : {}),
      ...(slug !== undefined ? { slug: before.slug! } : {}),
    });
    return summaryOf({ ...before, ...patch, updatedAt: ctx.now });
  },

  async "workspace.export"(ctx, input) {
    const exports = ctx.exports ?? unsupported("Exporting a workspace");
    const name =
      (await ctx.tx.workspaces?.get(input.workspaceId))?.name ??
      exports.workspaceName?.(input.workspaceId) ??
      "Lydie";
    const filename = exportFilename(name, ctx.now ? new Date(ctx.now) : new Date());
    const progress = ctx.progress;
    const data = zipStream(
      exportWorkspace({ read: (fn) => fn(ctx.tx), blob: ctx.blob }, input.workspaceId, {
        ...(progress ? { onEntry: (done, total) => progress({ done, total }) } : {}),
        ...(exports.rewriteLinks ? { rewriteLinks: exports.rewriteLinks } : {}),
      }),
    );
    const saved = await exports.save({ workspaceId: input.workspaceId, filename, data });
    return { url: saved.url, filename, expiresAt: saved.expiresAt };
  },
};
