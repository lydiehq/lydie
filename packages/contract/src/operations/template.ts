import { z } from "zod";

import { defineOperation } from "../define.ts";
import { Document, Uuid, WorkspaceId } from "../entities.ts";
import { TemplateSlug } from "../templates.ts";

// Takes a template by name, never its content or a URL: the templates are the ones this version
// carries (`TEMPLATES`), so a caller cannot make the core fetch anything.
export const templateInstall = defineOperation({
  id: "template.install",
  summary: "Install a template",
  description:
    "Adds a template's pages under parentId (null: the top level) in one step, with new ids; " +
    "links and relations between them point at the copies. Returns the top page.",
  input: z.object({
    workspaceId: WorkspaceId,
    template: TemplateSlug,
    parentId: Uuid.nullable().default(null),
    teamspaceId: z
      .string()
      .min(1)
      .max(64)
      .nullable()
      .optional()
      .describe("Hosted, top level only: the teamspace (null: private; absent: the default one)."),
  }),
  output: z.object({
    document: Document,
    documents: z.number().int().describe("Pages added, the top page included."),
  }),
  scopes: ["docs:write"],
  destructive: false,
  idempotent: false,
  undo: "inverse",
  composite: true,
  rest: { method: "POST", path: "/workspaces/{workspaceId}/templates/{template}/install" },
  mcp: { name: "install_template", title: "Install template" },
  cli: { command: ["template", "install"], args: ["template"] },
});
