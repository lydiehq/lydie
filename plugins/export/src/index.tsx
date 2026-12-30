import { definePlugin, docIdOf, lazyComponent } from "@lydie/plugin-api";
import type { AppApi, Disposable, PluginContext, SendTarget } from "@lydie/plugin-api";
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

const SendSettings = lazyComponent<{ changed: () => void }>(() =>
  import("./SendSettings.tsx").then((m) => m.SendSettingsPage),
);

async function send(app: AppApi, documentId: string, target: SendTarget): Promise<void> {
  const { sendPage } = await import("./send.ts");
  await sendPage(app, documentId, target);
}

// "Send to {name}" for each target of this device, in the pages' menus and the palette. The
// returned function reads the targets again, after Settings changed them.
function sendItems(ctx: PluginContext): () => void {
  const { app } = ctx;
  let registered: Disposable[] = [];
  let generation = 0;
  const refresh = () => {
    const mine = ++generation;
    void app.sendTo?.targets().then((targets) => {
      if (mine !== generation) return;
      for (const dispose of registered) dispose();
      registered = targets.flatMap((target, i) => [
        ctx.documentMenu.register({
          id: `export.send:${target.id}`,
          label: `Send to ${target.name}`,
          icon: <ArrowRightUpRegular />,
          group: "share",
          order: 40 + i,
          run: (doc) => send(app, doc.id, target),
        }),
        ctx.commands.register({
          id: `export.send:${target.id}`,
          title: `Send this page to ${target.name}`,
          group: "Document",
          scope: "document",
          icon: <ArrowRightUpRegular />,
          when: () => docIdOf(app.activeTab()?.path) !== null,
          async run() {
            const id = docIdOf(app.activeTab()?.path);
            if (id) await send(app, id, target);
          },
        }),
      ]);
    });
  };
  refresh();
  return refresh;
}

export const exportPlugin = definePlugin({
  id: "export",
  name: "Export and print",
  description:
    "Save a page as a PDF, HTML or Markdown file, print it, or send it to a shortcut or program.",
  // Sending runs programs on this computer.
  permissions: ["device"],
  activate(ctx) {
    const { app } = ctx;
    if (app.sendTo) {
      const refresh = sendItems(ctx);
      ctx.settings.register({
        id: "send-to",
        group: "App",
        title: "Send to",
        description: "Shortcuts and programs on this computer that pages can be sent to.",
        keywords: ["shortcut", "shortcuts", "script", "command", "program", "automation", "mail"],
        component: () => <SendSettings changed={refresh} />,
      });
    }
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
