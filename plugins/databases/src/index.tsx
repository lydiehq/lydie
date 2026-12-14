import { definePlugin, docIdOf, useQuery, useWorkspace } from "@lydie/plugin-api";
import type { AppApi, OpenOptions } from "@lydie/plugin-api";
import { isSheet } from "@lydie/plugin-api/databases";
import type { Editor } from "@lydie/plugin-api/editor";
import {
  FileImportRegular,
  FileRegular,
  FlashRegular,
  PickerDialog,
  Table2Regular,
} from "@lydie/plugin-api/ui";
import { lazy, Suspense, useState } from "react";

import {
  COLLECTION_STATE_KEY,
  CollectionBody,
  DESCRIBING_KEY,
  DESCRIPTION_COLLAPSED_KEY,
} from "./CollectionPage.tsx";
import { collectionEmbedTarget } from "./embed-target.ts";
import { exportOpenView, hasOpenView } from "./export-target.ts";
import { InlineDatabase, isBaseTarget } from "./InlineDatabase.tsx";
import { AutomationsOverlay, preloadDatabaseViews } from "./lazy.tsx";
import { notifyError } from "./notify.ts";
import { collectionSlashItems } from "./slash.ts";
import type { Starter } from "./starters.ts";
import { TemplateBanner } from "./TemplateBanner.tsx";
import { uniqueTitles } from "./unique-titles.ts";
import { watchDatabases } from "./watch.ts";

// What people coming from other apps call a collection: the palette finds the commands by these.
const COLLECTION_WORDS = ["database", "table", "board", "kanban", "spreadsheet", "tracker"];

async function uniqueTitle(app: AppApi, base: string): Promise<string> {
  return (await uniqueTitles(app.backend, [base]))[0]!;
}

function currentDocId(app: AppApi): string | null {
  return docIdOf(app.activeTab()?.path);
}

type Created = { id: string; title: string };

async function newCollection(
  app: AppApi,
  parentId: string | null,
  onCreated: (created: Created) => void,
) {
  const title = await uniqueTitle(app, "Untitled collection");
  const created = await app.backend.ops.database.create(
    { workspaceId: app.workspace.workspaceId, parentId, title },
    { scope: app.historyScope(), label: "New collection" },
  );
  onCreated({ id: created.database.id, title });
}

// Asks which starter (`StarterPicker.tsx`), makes it under `parentId` and hands over the
// collection to show.
async function newCollectionFromTemplate(
  app: AppApi,
  parentId: string | null,
  onCreated: (created: Created) => void,
) {
  const [{ starters }, { startCollection }] = await Promise.all([
    import("./starters.ts"),
    import("./start-collection.ts"),
  ]);
  const onPick = (starter: Starter) => {
    const create = async () => {
      const titles = await uniqueTitles(
        app.backend,
        starter.collections.map((c) => c.title),
      );
      onCreated(
        await startCollection(app.backend, starter, {
          parentId,
          scope: app.historyScope(),
          titles: new Map(starter.collections.map((c, i) => [c.key, titles[i]!])),
        }),
      );
    };
    void create().catch(notifyError(app, "Could not create the collection"));
  };
  app.overlays.open("databases.starters", { starters: starters(localToday()), onPick });
}

function localToday(): string {
  const now = new Date();
  const two = (n: number) => String(n).padStart(2, "0");
  return `${now.getFullYear()}-${two(now.getMonth() + 1)}-${two(now.getDate())}`;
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

// A new collection opens with its title focused; its name is selected so typing replaces it (the
// title field only does that itself for "Untitled").
function selectTitle(title: string, tries = 30) {
  requestAnimationFrame(() => {
    const field = document.activeElement;
    if (field instanceof HTMLTextAreaElement && field.value === title) field.select();
    else if (tries > 0) selectTitle(title, tries - 1);
  });
}

const openToName =
  (app: AppApi) =>
  ({ id, title }: Created) => {
    app.openDoc(id, { state: { focusTitle: true } });
    selectTitle(title);
  };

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

// A collection is made as one and stays one: there is no turning a page into a collection, or
// back, from the UI (`database.create { documentId }` and `database.delete` are for agents and
// the API).

const embed = (app: AppApi, editor: Editor, collection: { id: string; title: string }) =>
  editor
    .chain()
    .focus()
    .insertEmbed({ target: collectionEmbedTarget(app, collection) })
    .run();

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
  const { onPick } = props as { onPick: (collection: { id: string; title: string }) => void };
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
        onPick(item);
      }}
    />
  );
}

const StarterPicker = lazy(() => import("./StarterPicker.tsx"));

function LazyStarterPicker(props: { close: () => void; props: unknown }) {
  return (
    <Suspense fallback={null}>
      <StarterPicker {...props} />
    </Suspense>
  );
}

export const databasesPlugin = definePlugin({
  id: "databases",
  name: "Collections",
  description:
    "Collections: pages whose sub-pages share properties and views (table, board, list, " +
    "calendar), on their own page or shown inside other pages.",
  // vault: embeds name a collection by title in a folder window (`collectionEmbedTarget`).
  permissions: ["vault"],
  activate(ctx) {
    ctx.documents.register({ id: "database", slot: "body", component: CollectionBody });
    // Before the cover and the icon (page-decor), whose buttons use the room above the title.
    ctx.documents.register({ id: "template", slot: "top", order: -10, component: TemplateBanner });
    preloadDatabaseViews();
    ctx.links.register({
      id: "database-embed",
      kind: "embed",
      order: 10,
      match: isBaseTarget,
      component: InlineDatabase,
    });
    ctx.overlays.register({ id: "databases.pick", component: CollectionPicker });
    // Props: `AutomationsProps` (AutomationsDialog.tsx).
    ctx.overlays.register({ id: "databases.automations", component: AutomationsOverlay });
    ctx.overlays.register({ id: "databases.starters", component: LazyStarterPicker });
    const app = ctx.app;
    ctx.editor.register({
      slashItems: collectionSlashItems({
        // A new collection under this page, shown here; the embed opens it as a page.
        newCollection: (editor) => {
          void newCollection(app, currentDocId(app), (created) =>
            embed(app, editor, created),
          ).catch(notifyError(app, "Could not create the collection"));
        },
        newCollectionFromTemplate: (editor) => {
          void newCollectionFromTemplate(app, currentDocId(app), (created) =>
            embed(app, editor, created),
          ).catch(notifyError(app, "Could not create the collection"));
        },
        viewOfCollection: (editor) => {
          app.overlays.open("databases.pick", {
            onPick: (collection: { id: string; title: string }) => embed(app, editor, collection),
          });
        },
      }),
    });
    ctx.commands.register({
      id: "databases.new",
      title: "New collection",
      icon: <Table2Regular />,
      group: "Collection",
      keywords: COLLECTION_WORDS,
      newMenu: "Collection",
      operation: "database.create",
      async run({ app }) {
        await newCollection(app, null, openToName(app)).catch(
          notifyError(app, "Could not create the collection"),
        );
      },
    });
    ctx.commands.register({
      id: "databases.newFromTemplate",
      title: "New collection from template…",
      icon: <Table2Regular />,
      group: "Collection",
      keywords: [...COLLECTION_WORDS, "template", "starter", "tasks", "projects", "crm"],
      operation: "database.create",
      async run({ app }) {
        await newCollectionFromTemplate(app, null, openToName(app)).catch(
          notifyError(app, "Could not create the collection"),
        );
      },
    });

    ctx.commands.register({
      id: "databases.newSheet",
      title: "New sheet",
      icon: <Table2Regular />,
      group: "Collection",
      keywords: COLLECTION_WORDS,
      newMenu: "Sheet",
      async run({ app }) {
        await createSheet(app)
          .then((id) => app.openDoc(id, { state: { focusTitle: true } }))
          .catch(notifyError(app, "Could not create the sheet"));
      },
    });

    ctx.commands.register({
      id: "databases.importCsv",
      title: "Import CSV as collection…",
      icon: <FileImportRegular />,
      group: "Collection",
      keywords: ["database", "table", "spreadsheet", "excel"],
      async run({ app }) {
        await importCsv(app).catch(notifyError(app, "Could not import the file"));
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
    // A sheet's rows are not pages and it has no text, so it is not described.
    const isPagesCollection = (id: string | null) => {
      const database = databases.get(id);
      return database !== undefined && !isSheet(database.config);
    };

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
      id: "databases.newInside",
      label: "New collection inside",
      icon: <Table2Regular />,
      group: "new",
      // A collection's sub-pages are its pages, so a collection in one would be a page of it.
      when: (doc) => databases.get(doc.id) === undefined,
      run: (doc, app) => newCollection(app, doc.id, openToName(app)),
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

    // Automations are the collection's, not a view's: here, not on the views' toolbar.
    ctx.documentMenu.register({
      id: "databases.automations",
      label: "Automations…",
      icon: <FlashRegular />,
      group: "database",
      order: 20,
      when: (doc) => databases.get(doc.id) !== undefined,
      run: (doc, app) => app.overlays.open("databases.automations", { databaseId: doc.id }),
    });

    return () => databases.stop();
  },
});

export default databasesPlugin;
