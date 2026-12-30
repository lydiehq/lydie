import { definePlugin, docIdOf, lazyComponent } from "@lydie/plugin-api";
import type { AppApi } from "@lydie/plugin-api";
import { ArrowRightUpRegular, FileRegular } from "@lydie/plugin-api/ui";

import type { ExportProps } from "./ExportDialog.tsx";
import { loadProperties, loadSettings } from "./settings.ts";

export type { ExportProps } from "./ExportDialog.tsx";

const DIALOG = "export.dialog";

// The renderer and the dialog load when a page is first exported or printed.
const ExportDialog = lazyComponent<{ close(): void; props: unknown }>(() =>
  import("./ExportDialog.tsx").then((m) => m.ExportDialog),
);

// Straight to the print dialog, laid out as the export dialog was last set.
async function print(app: AppApi, documentId: string): Promise<void> {
  try {
    const [{ readPage }, { printPage }] = await Promise.all([
      import("./document.ts"),
      import("./run.ts"),
    ]);
    const page = await readPage(app, documentId);
    if (!page) throw new Error("This page cannot be read");
    const settings = loadSettings(app.storage, navigator.language);
    await printPage(app, page, settings, {
      title: settings.title,
      properties: loadProperties(app.storage, page.collectionId),
    });
  } catch (error) {
    app.notify({
      title: "Could not print the page",
      description: error instanceof Error ? error.message : String(error),
      kind: "error",
    });
  }
}

export const exportPlugin = definePlugin({
  id: "export",
  name: "Export and print",
  description: "Save a page as a PDF, HTML or Markdown file, or print it.",
  activate(ctx) {
    const { app } = ctx;
    const open = (documentId: string) =>
      app.overlays.open(DIALOG, { documentId } satisfies ExportProps);
    const activeDoc = () => docIdOf(app.activeTab()?.path);
    ctx.overlays.register({ id: DIALOG, component: ExportDialog });
    ctx.documentMenu.register({
      id: "export.export",
      label: "Export…",
      icon: <ArrowRightUpRegular />,
      group: "share",
      order: 30,
      run: (doc) => open(doc.id),
    });
    ctx.documentMenu.register({
      id: "export.print",
      label: "Print…",
      icon: <FileRegular />,
      group: "share",
      order: 31,
      run: (doc) => print(app, doc.id),
    });
    ctx.commands.register({
      id: "export.export",
      title: "Export this page",
      keywords: ["pdf", "html", "markdown", "download", "save as"],
      group: "Document",
      scope: "document",
      icon: <ArrowRightUpRegular />,
      keybinding: "Mod+Shift+E",
      when: () => activeDoc() !== null,
      run() {
        const id = activeDoc();
        if (id) open(id);
      },
    });
    ctx.commands.register({
      id: "export.print",
      title: "Print this page",
      group: "Document",
      scope: "document",
      icon: <FileRegular />,
      when: () => activeDoc() !== null,
      async run() {
        const id = activeDoc();
        if (id) await print(app, id);
      },
    });
  },
});

export default exportPlugin;
