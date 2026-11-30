import { definePlugin, docIdOf, useQuery, useWorkspace } from "@lydie/plugin-api";
import type { AppApi, OpenOptions } from "@lydie/plugin-api";
import { isSheet } from "@lydie/plugin-api/databases";
import type { Editor } from "@lydie/plugin-api/editor";
import { FileImportRegular, FileRegular, PickerDialog, Table2Regular } from "@lydie/plugin-api/ui";
import { useState } from "react";

import {
  COLLECTION_STATE_KEY,
  CollectionBody,
  DESCRIBING_KEY,
  DESCRIPTION_COLLAPSED_KEY,
} from "./CollectionPage.tsx";
import { exportOpenView, hasOpenView } from "./export-target.ts";
import { InlineDatabase, isBaseTarget } from "./InlineDatabase.tsx";
import { preloadDatabaseViews } from "./lazy.tsx";
import { collectionSlashItems } from "./slash.ts";
import { watchDatabases } from "./watch.ts";

async function uniqueTitle(app: AppApi, base: string): Promise<string> {
  const taken = new Set(
    (await app.backend.query("database.list", { workspaceId: app.workspace.workspaceId })).map(
      (d) => d.title.toLowerCase(),
    ),
  );
  let title = base;
  for (let i = 2; taken.has(title.toLowerCase()); i++) title = `${base} ${i}`;
  return title;
}

function currentDocId(app: AppApi): string | null {
  return docIdOf(app.activeTab()?.path);
}

async function createCollection(app: AppApi, parentId: string | null) {
  // Embeds find a collection by title, so a new one gets a title no other collection has.
  const title = await uniqueTitle(app, "Untitled collection");
  const created = await app.backend.ops.database.create(
    { workspaceId: app.workspace.workspaceId, parentId, title },
    { scope: app.historyScope(), label: "New collection" },
  );
  return { id: created.database.id, title };
}

// A sheet: a collection whose rows have a name and values but no page (`rows: "records"`). Its
// name is in its bar (`SheetTitle`), which selects it when the sheet opens with `focusTitle`.
async function createSheet(app: AppApi) {
  const title = await uniqueTitle(app, "Untitled sheet");
  const created = await app.backend.ops.database.create(
    { workspaceId: app.workspace.workspaceId, parentId: null, title, rows: "records" },
    { scope: app.historyScope(), label: "New sheet" },
  );
  return created.database.id;
}

// A new collection opens with its title focused; the placeholder name is selected so typing
// replaces it (the title field only does that itself for "Untitled").
function selectTitle(tries = 30) {
  requestAnimationFrame(() => {
    const field = document.activeElement;
    if (field instanceof HTMLTextAreaElement && /^Untitled collection/.test(field.value))
      field.select();
    else if (tries > 0) selectTitle(tries - 1);
  });
}

function pickFile(accept: string): Promise<File | null> {
  return new Promise((resolve) => {
    const input = document.createElement("input");
    input.type = "file";
    input.accept = accept;
    input.addEventListener("change", () => resolve(input.files?.[0] ?? null));
    input.addEventListener("cancel", () => resolve(null));
    input.click();
  });
}

// A CSV or TSV file as a new top-level collection, titled after the file: one undo step.
async function importCsv(app: AppApi) {
  const file = await pickFile(".csv,.tsv,.txt,text/csv,text/tab-separated-values");
  if (!file) return;
  const [{ tableFromText, titleFromFileName }, { writeTable }] = await Promise.all([
    import("./table-import.ts"),
    import("./table-write.ts"),
  ]);
  const table = tableFromText(await file.text());
  if (table.rows.length === 0) throw new Error(`${file.name} has no lines under its first one.`);
  const title = await uniqueTitle(app, titleFromFileName(file.name));
  const id = await app.backend.transaction(
    `Import ${file.name}`,
    async (tx) => {
      const definition = await tx.database.create({
        workspaceId: app.workspace.workspaceId,
        parentId: null,
        title,
      });
      await writeTable(tx, definition, table);
      return definition.database.id;
    },
    { scope: app.historyScope() },
  );
  app.openDoc(id);
}

// Any page with sub-pages can become a collection (its sub-pages become its pages) and back.
async function turnIntoCollection(app: AppApi, documentId: string) {
  await app.backend.ops.database.create(
    { workspaceId: app.workspace.workspaceId, documentId },
    { scope: app.historyScope(), label: "Turn into collection" },
  );
}

async function turnIntoPage(app: AppApi, id: string) {
  await app.backend.ops.database.delete(
    { id },
    { scope: app.historyScope(), label: "Turn back into page" },
  );
}

const fail = (app: AppApi, title: string) => (error: unknown) =>
  app.notify({
    title,
    description: error instanceof Error ? error.message : String(error),
    kind: "error",
  });

const embed = (editor: Editor, title: string) =>
  editor
    .chain()
    .focus()
    .insertEmbed({ target: `${title}.base` })
    .run();

// `databases.fromPage` takes the document id (a string or `{ documentId }`); none: the open page.
function docIdArg(args: unknown): string | null {
  if (typeof args === "string") return args;
  if (typeof args === "object" && args !== null && "documentId" in args) {
    const id = (args as { documentId: unknown }).documentId;
    return typeof id === "string" ? id : null;
  }
  return null;
}

// `databases.openView` takes `{ databaseId, viewId, mode? }`.
function openViewArgs(
  args: unknown,
): { databaseId: string; viewId: string; mode?: OpenOptions["mode"] } | null {
  if (typeof args !== "object" || args === null) return null;
  const { databaseId, viewId, mode } = args as Record<string, unknown>;
  if (typeof databaseId !== "string" || typeof viewId !== "string") return null;
  const modes: unknown[] = ["replace", "tab", "background", "split"];
  return modes.includes(mode)
    ? { databaseId, viewId, mode: mode as OpenOptions["mode"] }
    : { databaseId, viewId };
}

function CollectionPicker({ close, props }: { close: () => void; props: unknown }) {
  const { onPick } = props as { onPick: (title: string) => void };
  const workspace = useWorkspace();
  const [query, setQuery] = useState("");
  const { data, isLoading } = useQuery("database.list", { workspaceId: workspace.workspaceId });
  const q = query.trim().toLowerCase();
  const items = data
    .filter((d) => d.title.toLowerCase().includes(q))
    .map((d) => ({ id: d.id, title: d.title }));
  return (
    <PickerDialog
      label="Show a collection here"
      placeholder="Search collections…"
      query={query}
      onQueryChange={setQuery}
      items={items}
      isLoading={isLoading}
      emptyText="No collections. A collection is a page whose sub-pages share properties and views."
      onClose={close}
      onSelect={(item) => {
        close();
        onPick(item.title);
      }}
    />
  );
}

export const databasesPlugin = definePlugin({
  id: "databases",
  name: "Collections",
  description:
    "Collections: pages whose sub-pages share properties and views (table, board, list, " +
    "calendar), on their own page or shown inside other pages.",
  // account: a synced window reads an agent's run (to undo it) from the hosted API.
  permissions: ["account"],
  activate(ctx) {
    ctx.documents.register({ id: "database", slot: "body", component: CollectionBody });
    preloadDatabaseViews();
    ctx.links.register({
      id: "database-embed",
      kind: "embed",
      order: 10,
      match: isBaseTarget,
      component: InlineDatabase,
    });
    ctx.overlays.register({ id: "databases.pick", component: CollectionPicker });
    const app = ctx.app;
    ctx.editor.register({
      slashItems: collectionSlashItems({
        // A new collection under this page, shown here; the embed opens it as a page.
        newCollection: (editor) => {
          void createCollection(app, currentDocId(app))
            .then(({ title }) => embed(editor, title))
            .catch(fail(app, "Could not create the collection"));
        },
        viewOfCollection: (editor) => {
          app.overlays.open("databases.pick", {
            onPick: (title: string) => embed(editor, title),
          });
        },
      }),
    });
    ctx.commands.register({
      id: "databases.new",
      title: "New collection",
      icon: <Table2Regular />,
      group: "Collection",
      operation: "database.create",
      async run({ app }) {
        await createCollection(app, null)
          .then(({ id }) => {
            app.openDoc(id, { state: { focusTitle: true } });
            selectTitle();
          })
          .catch(fail(app, "Could not create the collection"));
      },
    });

    ctx.commands.register({
      id: "databases.newSheet",
      title: "New sheet",
      icon: <Table2Regular />,
      group: "Collection",
      async run({ app }) {
        await createSheet(app)
          .then((id) => app.openDoc(id, { state: { focusTitle: true } }))
          .catch(fail(app, "Could not create the sheet"));
      },
    });

    ctx.commands.register({
      id: "databases.importCsv",
      title: "Import CSV as collection…",
      icon: <FileImportRegular />,
      group: "Collection",
      async run({ app }) {
        await importCsv(app).catch(fail(app, "Could not import the file"));
      },
    });
    ctx.commands.register({
      id: "databases.exportCsv",
      title: "Export view as CSV",
      group: "Collection",
      bindable: false,
      scope: "document",
      when: (app) => hasOpenView(app.activeTab()?.id ?? null),
      async run({ app }) {
        await exportOpenView(app.activeTab()?.id ?? null);
      },
    });
    ctx.importers.register({
      id: "csv",
      name: "CSV",
      description: "A spreadsheet saved as CSV or TSV: each file becomes a collection.",
      icon: <Table2Regular />,
      order: 30,
      accept: [".csv", ".tsv"],
      read: async (files) => (await import("./table-plan.ts")).csvImportPlan(files),
    });

    const databases = watchDatabases(ctx.app);
    const isCollection = (id: string | null) => databases.get(id) !== undefined;
    // A sheet's rows are not pages and it has no text, so it is not turned into a page or described.
    const isPagesCollection = (id: string | null) => {
      const database = databases.get(id);
      return database !== undefined && !isSheet(database.config);
    };

    // Also run by other plugins (the properties panel) with the document id.
    ctx.commands.register({
      id: "databases.fromPage",
      title: "Turn into collection",
      group: "Collection",
      bindable: false,
      scope: "document",
      when: (app) => {
        const id = currentDocId(app);
        return id !== null && !isCollection(id);
      },
      async run({ app, args }) {
        const id = docIdArg(args) ?? currentDocId(app);
        if (!id || isCollection(id)) return;
        await turnIntoCollection(app, id).catch(
          fail(app, "Could not turn the page into a collection"),
        );
      },
    });
    ctx.commands.register({
      id: "databases.toPage",
      title: "Turn back into page",
      group: "Collection",
      bindable: false,
      scope: "document",
      when: (app) => isPagesCollection(currentDocId(app)),
      async run({ app, args }) {
        const id = docIdArg(args) ?? currentDocId(app);
        if (!id || !isPagesCollection(id)) return;
        await turnIntoPage(app, id).catch(fail(app, "Could not turn the collection into a page"));
      },
    });
    // The sidebar tree lists a collection's views and opens one with this.
    ctx.commands.register({
      id: "databases.openView",
      title: "Open a collection's view",
      hidden: true,
      bindable: false,
      run({ app, args }) {
        const target = openViewArgs(args);
        if (!target) return;
        const state = { [`${COLLECTION_STATE_KEY}:view`]: target.viewId };
        const tab = app.activeTab();
        const mode = target.mode ?? "replace";
        // Opening what the tab already shows only focuses it, so the view is switched in place.
        if (mode === "replace" && tab && docIdOf(tab.path) === target.databaseId) {
          app.setTabState(tab.id, state);
        } else app.openDoc(target.databaseId, { mode, state });
      },
    });
    ctx.documentMenu.register({
      id: "databases.fromPage",
      label: "Turn into collection",
      icon: <Table2Regular />,
      group: "database",
      order: 20,
      when: (doc) => !isCollection(doc.id),
      run: (doc, app) =>
        turnIntoCollection(app, doc.id).catch(
          fail(app, "Could not turn the page into a collection"),
        ),
    });
    ctx.documentMenu.register({
      id: "databases.toPage",
      label: "Turn back into page",
      icon: <FileRegular />,
      group: "database",
      order: 20,
      when: (doc) => isPagesCollection(doc.id),
      run: (doc, app) =>
        turnIntoPage(app, doc.id).catch(fail(app, "Could not turn the collection into a page")),
    });
    // The page's text above the views: no placeholder holds its place, so this opens it.
    ctx.documentMenu.register({
      id: "databases.describe",
      label: "Edit description",
      icon: <FileRegular />,
      group: "database",
      order: 10,
      when: (doc) => isPagesCollection(doc.id),
      run: (doc, app) => {
        const state = { [DESCRIBING_KEY]: true, [DESCRIPTION_COLLAPSED_KEY]: false };
        const tab = app.activeTab();
        if (tab && docIdOf(tab.path) === doc.id) app.setTabState(tab.id, state);
        else app.openDoc(doc.id, { state });
      },
    });

    return () => databases.stop();
  },
});

export default databasesPlugin;
