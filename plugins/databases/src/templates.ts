// A collection's page templates, changed through operations. A template is a page of the
// collection listed in `config.templateIds` (left out of every view); `defaultTemplateId` is the
// one the app's "New" uses. Every change here is one undo step.
import type { Backend } from "@lydie/plugin-api";

import { copyName, withTemplate } from "./templates-model.ts";
import type { TemplateRef } from "./templates-model.ts";

type Options = { scope: string };

// A new template, empty or a copy of `from` (its properties and body) placed after it. Returns its
// id. Made with `doc.create`, not `createRow`: a template is not one of the collection's pages, so
// it takes no unique id ("LYD-12").
export async function createTemplate(
  backend: Backend,
  databaseId: string,
  options: Options & { from?: string; templates?: readonly TemplateRef[] },
): Promise<string> {
  const { from, templates = [] } = options;
  return backend.transaction(
    from ? "Duplicate template" : "New template",
    async (tx) => {
      const { database } = await tx.database.get({ id: databaseId });
      const source = from ? await tx.doc.get({ id: from, includeBody: true }) : null;
      const page = await tx.doc.create({
        workspaceId: database.workspaceId,
        parentId: databaseId,
        title: source
          ? copyName(
              source.document.title,
              templates.map((t) => t.title),
            )
          : "Untitled",
        ...(source ? { properties: source.document.properties } : {}),
        ...(source?.body ? { markdown: source.body.markdown } : {}),
      });
      await tx.database.update({
        id: databaseId,
        templateIds: withTemplate(database.config.templateIds, page.id, from),
      });
      return page.id;
    },
    { scope: options.scope },
  );
}

export async function setDefaultTemplate(
  backend: Backend,
  databaseId: string,
  templateId: string | null,
  options: Options,
): Promise<void> {
  await backend.ops.database.update(
    { id: databaseId, defaultTemplateId: templateId },
    {
      scope: options.scope,
      label: templateId ? "Set default template" : "Remove default template",
    },
  );
}

// To the trash like any page; it stops being the default. It stays in `templateIds`, so restoring
// it from the trash brings back a template, not a page in every view.
export async function deleteTemplate(
  backend: Backend,
  databaseId: string,
  id: string,
  options: Options,
): Promise<void> {
  await backend.transaction(
    "Delete template",
    async (tx) => {
      const { database } = await tx.database.get({ id: databaseId });
      if (database.config.defaultTemplateId === id) {
        await tx.database.update({ id: databaseId, defaultTemplateId: null });
      }
      await tx.doc.delete({ id });
    },
    { scope: options.scope },
  );
}

export async function renameTemplate(
  backend: Backend,
  id: string,
  title: string,
  options: Options,
): Promise<void> {
  await backend.ops.doc.rename({ id, title }, { scope: options.scope, label: "Rename template" });
}
