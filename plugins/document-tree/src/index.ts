import { definePlugin, docIdOf } from "@lydie/plugin-api";
import type { AppApi, DocumentRef } from "@lydie/plugin-api";
import { AddRegular, ListCollapseRegular, StarRegular } from "@lydie/plugin-api/ui";
import { createElement } from "react";

import { DocumentTree, SidebarDocumentTree } from "./DocumentTree.tsx";
import { favoritesOf } from "./favorites.ts";
import { FavoritesSection } from "./Favorites.tsx";
import { collapseAllTrees } from "./tree-model.ts";

const idOf = (doc: DocumentRef) => doc.id;
const allFavorites = (app: AppApi, docs: readonly DocumentRef[]) =>
  docs.every((doc) => favoritesOf(app).has(doc.id));

export const documentTreePlugin = definePlugin({
  id: "document-tree",
  name: "Document tree",
  description: "The sidebar tree of documents: open, create, rename, move and delete.",
  // Who is signed in, for whether a move changes who sees a page.
  permissions: ["account"],
  activate(ctx) {
    const { app } = ctx;
    ctx.sidebar.register({
      id: "documents",
      title: "Documents",
      order: 10,
      fill: true,
      actions: [
        // The sidebar's own command, so the "New documents" setting decides where it goes.
        {
          label: "New document",
          icon: createElement(AddRegular),
          run: (app) => app.runCommand("core.newDocument"),
        },
      ],
      component: SidebarDocumentTree,
    });
    // Shows nothing (not even its title) while there are no favorites.
    ctx.sidebar.register({
      id: "favorites",
      title: "Favorites",
      order: 9,
      component: FavoritesSection,
    });
    ctx.commands.register({
      id: "document-tree.toggleFavorite",
      title: "Add to or remove from favorites",
      paletteTitle: (app) =>
        favoritesOf(app).has(docIdOf(app.activeTab()?.path) ?? "")
          ? "Remove from favorites"
          : "Add to favorites",
      group: "Document",
      scope: "document",
      icon: createElement(StarRegular),
      when: (app) => docIdOf(app.activeTab()?.path) !== null,
      run: async ({ app }) => {
        const docId = docIdOf(app.activeTab()?.path);
        if (!docId) return;
        const on = await favoritesOf(app).toggle(docId);
        app.notify({ title: on ? "Added to favorites" : "Removed from favorites" });
      },
    });
    // In every document menu (rows here, Home, the page's •••). The palette lists it once, as the
    // command above (same id).
    ctx.documentMenu.register({
      id: "document-tree.toggleFavorite",
      label: (doc) => (favoritesOf(app).has(doc.id) ? "Remove from favorites" : "Add to favorites"),
      icon: createElement(StarRegular),
      group: "favorite",
      order: 5,
      run: async (doc) => {
        await favoritesOf(app).toggle(doc.id);
      },
      // Adds them all unless every one is a favorite already.
      many: {
        label: (docs) =>
          allFavorites(app, docs)
            ? `Remove ${docs.length} documents from favorites`
            : `Add ${docs.length} documents to favorites`,
        async run(docs) {
          const on = !allFavorites(app, docs);
          await favoritesOf(app).setAll(docs.map(idOf), on);
          app.notify({
            title: `${docs.length} documents ${on ? "added to" : "removed from"} favorites`,
          });
        },
      },
    });
    ctx.commands.register({
      id: "document-tree.collapseAll",
      title: "Collapse all documents",
      group: "View",
      icon: createElement(ListCollapseRegular),
      run: () => collapseAllTrees(),
    });
    // The same tree for other plugins (`<DocumentTreeView>`), e.g. the hosted spaces sidebar.
    ctx.documentTree.register({ id: "document-tree", component: DocumentTree });
  },
});

export default documentTreePlugin;
