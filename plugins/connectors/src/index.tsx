import { definePlugin, docIdOf } from "@lydie/plugin-api";
import type { AppApi } from "@lydie/plugin-api";
import type { DatabaseSummaryRow } from "@lydie/plugin-api/databases";
import { CloudRegular, HistoryAnticlockwiseRegular, UnlinkRegular } from "@lydie/plugin-api/ui";

import { AddDialog } from "./AddDialog.tsx";
import type { AddProps } from "./AddDialog.tsx";
import { ConnectDialog } from "./ConnectDialog.tsx";
import type { ConnectProps } from "./ConnectDialog.tsx";
import { disconnect, errorText, syncNow } from "./run.ts";
import { SourceButton } from "./SourceButton.tsx";
import { sourceById } from "./sources/index.ts";

// The workspace's collections by id, kept current for menus and commands (`when` is synchronous).
function watchCollections(app: AppApi) {
  const handle = app.backend.live("database.list", { workspaceId: app.workspace.workspaceId });
  let byId = new Map<string, DatabaseSummaryRow>();
  const read = () => {
    byId = new Map(handle.getSnapshot().data.map((d) => [d.id, d]));
  };
  const stop = handle.subscribe(read);
  read();
  return { get: (id: string | null | undefined) => (id ? byId.get(id) : undefined), stop };
}

export const connectorsPlugin = definePlugin({
  id: "connectors",
  name: "Connectors",
  description:
    "Fill collections from somewhere else: a Letterboxd diary, an RSS feed, books from Open Library, films from Wikipedia.",
  activate(ctx) {
    const { app } = ctx;
    const collections = watchCollections(app);
    const sourceOf = (id: string | null | undefined) => collections.get(id)?.config.source ?? null;
    const activeId = () => docIdOf(app.activeTab()?.path);
    const connectProps = (id: string): ConnectProps => ({
      databaseId: id,
      title: collections.get(id)?.title ?? "",
    });

    ctx.overlays.register({ id: "connectors.connect", component: ConnectDialog });
    ctx.overlays.register({ id: "connectors.add", component: AddDialog });
    ctx.documents.register({ id: "source", slot: "actions", order: 5, component: SourceButton });

    ctx.documentMenu.register({
      id: "connectors.connect",
      label: (doc) => (sourceOf(doc.id) ? "Change connection…" : "Connect to a source…"),
      icon: <CloudRegular />,
      group: "database",
      order: 30,
      when: (doc) => collections.get(doc.id) !== undefined,
      run: (doc) => app.overlays.open("connectors.connect", connectProps(doc.id)),
    });
    ctx.documentMenu.register({
      id: "connectors.disconnect",
      label: "Disconnect source",
      icon: <UnlinkRegular />,
      group: "database",
      order: 31,
      when: (doc) => sourceOf(doc.id) !== null,
      run: (doc) =>
        disconnect(app, doc.id, sourceById(sourceOf(doc.id)?.connector)).catch((e: unknown) =>
          app.notify({ kind: "error", title: "Could not disconnect", description: errorText(e) }),
        ),
    });

    ctx.commands.register({
      id: "connectors.connect",
      title: "Connect collection to a source…",
      group: "Collection",
      icon: <CloudRegular />,
      when: () => collections.get(activeId()) !== undefined,
      run: () => {
        const id = activeId();
        if (id) app.overlays.open("connectors.connect", connectProps(id));
      },
    });
    ctx.commands.register({
      id: "connectors.sync",
      title: "Sync collection",
      group: "Collection",
      icon: <HistoryAnticlockwiseRegular />,
      when: () => sourceById(sourceOf(activeId())?.connector)?.kind === "feed",
      run: async () => {
        const id = activeId();
        const stored = sourceOf(id);
        const source = sourceById(stored?.connector);
        if (id && stored && source) await syncNow(app, id, source, stored.settings);
      },
    });
    ctx.commands.register({
      id: "connectors.add",
      title: "Add to collection from source…",
      group: "Collection",
      icon: <CloudRegular />,
      when: () => sourceById(sourceOf(activeId())?.connector)?.kind === "lookup",
      run: () => {
        const id = activeId();
        const stored = sourceOf(id);
        if (!id || !stored) return;
        app.overlays.open("connectors.add", {
          databaseId: id,
          connector: stored.connector,
          settings: stored.settings,
        } satisfies AddProps);
      },
    });

    return () => collections.stop();
  },
});

export default connectorsPlugin;
