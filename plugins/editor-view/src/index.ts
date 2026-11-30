import { definePlugin, docIdOf, pageFullWidthOf, prefetchDoc } from "@lydie/plugin-api";

import { DocTabTitle, DocView } from "./DocView.tsx";
import { registerFind } from "./FindBar.tsx";
import { fullWidthInput, shownFullWidth } from "./PageMenu.tsx";

export const editorViewPlugin = definePlugin({
  id: "editor-view",
  name: "Editor",
  description: "Shows a document in a tab: its title and the editor.",
  // A folder's link format for links it writes (`linkStyleOf`).
  permissions: ["vault"],
  activate(ctx) {
    ctx.views.register({
      path: "/d/:id",
      component: DocView,
      tabTitle: DocTabTitle,
      preload: (path, app) => {
        const id = docIdOf(path);
        if (id) return prefetchDoc(app.backend, id, app.services?.collab);
      },
    });
    registerFind(ctx);
    ctx.commands.register({
      id: "editor-view.toggle-full-width",
      title: "Toggle full width",
      paletteTitle: (app) =>
        shownFullWidth.get(docIdOf(app.activeTab()?.path) ?? "")
          ? "Turn off full width"
          : "Turn on full width",
      group: "Document",
      scope: "document",
      when: (app) => docIdOf(app.activeTab()?.path) !== null,
      async run({ app }) {
        const docId = docIdOf(app.activeTab()?.path);
        if (!docId) return;
        const [entry] = await app.backend.query("doc.get", { id: docId });
        if (!entry) return;
        const collections = await app.backend.query("database.list", {
          workspaceId: app.workspace.workspaceId,
        });
        const collection = collections.some((c) => c.id === docId);
        const on = !pageFullWidthOf(entry.document.properties, collection);
        await app.backend.ops.doc.setProperties(fullWidthInput(docId, on, collection), {
          scope: app.historyScope(),
          label: on ? "Full width" : "Default width",
        });
      },
    });
  },
});

export default editorViewPlugin;
