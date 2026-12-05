import { z } from "zod";

import { defineOperation, defineQuery } from "../define.ts";
import { Timestamp, WorkspaceId } from "../entities.ts";
import { isUuid } from "../ids.ts";
import { WORKSPACE_SLUG } from "../slug.ts";

export const WorkspaceName = z.string().trim().min(1).max(200);

export const WorkspaceSlug = z
  .string()
  .min(1)
  .max(80)
  .regex(WORKSPACE_SLUG, "Lowercase letters and digits, with single hyphens between words")
  .refine((slug) => slug === slug.toLowerCase() && !isUuid(slug), "Lowercase, and not an id");

export const WorkspaceRole = z
  .enum(["owner", "admin", "member", "guest"])
  .meta({ id: "WorkspaceRole", description: "Guests only see pages shared with them." });
export type WorkspaceRole = z.infer<typeof WorkspaceRole>;

export const WorkspaceSummary = z
  .object({
    id: WorkspaceId,
    name: z.string(),
    slug: z
      .string()
      .nullable()
      .describe("The workspace's name in web app URLs: /w/<slug>. Null: a workspace on a device."),
    image: z
      .string()
      .nullable()
      .describe("Its picture: an image URL or an SVG data: URL. Null: the generated one."),
    role: WorkspaceRole,
    createdAt: Timestamp,
    updatedAt: Timestamp,
  })
  .meta({ id: "WorkspaceSummary" });
export type WorkspaceSummary = z.infer<typeof WorkspaceSummary>;

export const workspaceRename = defineOperation({
  id: "workspace.rename",
  summary: "Rename a workspace",
  description:
    "Changes the name, the slug (the workspace's name in web app URLs, /w/<slug>), or both. " +
    "The slug stays as it is unless one is given, so links keep working through a rename. " +
    "Only a cloud workspace has a slug, and a folder's workspace is named after its folder.",
  input: z.object({
    workspaceId: WorkspaceId,
    name: WorkspaceName.optional(),
    slug: WorkspaceSlug.optional(),
  }),
  output: WorkspaceSummary,
  scopes: ["docs:write"],
  destructive: false,
  idempotent: true,
  undo: "inverse",
  rest: { method: "PATCH", path: "/workspaces/{workspaceId}" },
  mcp: { none: "Workspace settings are changed in the app." },
  cli: { command: ["workspace", "rename"], args: ["workspaceId", "name"] },
});

export const WorkspaceExport = z
  .object({
    url: z
      .string()
      .nullable()
      .describe(
        "Where to download the zip: a short-lived signed link on the hosted API, a local file or " +
          "blob URL in the apps, the file it was saved to on the desktop. null when the person " +
          "cancelled saving.",
      ),
    filename: z.string().describe('Suggested file name, e.g. "Notes 2026-11-15.zip".'),
    expiresAt: Timestamp.nullable().describe("When `url` stops working; null if it does not."),
  })
  .meta({ id: "WorkspaceExport" });
export type WorkspaceExport = z.infer<typeof WorkspaceExport>;

export const workspaceExport = defineQuery({
  id: "workspace.export",
  summary: "Export the workspace",
  description:
    "Exports every page, database and attachment you can read as a zip of the folder format: " +
    "Markdown files with frontmatter, a `.base` file per database, attachments and `.lydie/`. " +
    "Unzipped, it opens as a vault in Lydie's local mode and in Obsidian. The trash is left out. " +
    "Returns a link to download the zip.",
  input: z.object({ workspaceId: WorkspaceId }),
  output: WorkspaceExport,
  scopes: ["docs:read"],
  rest: { method: "POST", path: "/workspaces/{workspaceId}/export" },
  mcp: { none: "Exports are made from the app or the CLI (lydie workspace export)." },
  cli: { command: ["workspace", "export"], args: ["workspaceId"] },
});
