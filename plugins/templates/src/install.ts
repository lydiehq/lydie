import type { AppApi } from "@lydie/plugin-api";
import { templateSummary } from "@lydie/plugin-api";
import type { TemplateBundle } from "@lydie/plugin-api/templates";

// The template's pages, in a chunk of their own (outside components: the React Compiler does not
// take `import()`).
export async function loadBundle(slug: string): Promise<TemplateBundle | null> {
  const { templateBundle } = await import("@lydie/plugin-api/templates");
  return templateBundle(slug);
}

// Where in the workspace: under a page, or at the top level, of a teamspace (null: Private; absent:
// where new pages go).
export type Place = { parentId: string | null; teamspaceId?: string | null };

// Adds a template to this window's workspace (one undo step) and opens it.
export async function installTemplate(
  app: AppApi,
  slug: string,
  place: Place = { parentId: null },
): Promise<string> {
  const summary = templateSummary(slug);
  const { document } = await app.backend.ops.template.install(
    { workspaceId: app.workspace.workspaceId, template: slug, ...place },
    { scope: app.historyScope(), label: `Add ${summary?.title ?? "template"}` },
  );
  app.openDoc(document.id, { mode: "replace" });
  return document.id;
}

export function errorText(error: unknown): string {
  return error instanceof Error && error.message ? error.message : "Could not add the template.";
}
