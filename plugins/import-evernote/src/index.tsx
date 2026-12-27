import { definePlugin } from "@lydie/plugin-api";
import { EvernoteIcon } from "@lydie/plugin-api/ui";

function Instructions() {
  return (
    <ol className="list-decimal space-y-1 pl-5">
      <li>
        In Evernote on a computer, right-click a notebook in the sidebar and choose{" "}
        <strong>Export Notebook…</strong>. The phone apps and the free web version cannot export.
      </li>
      <li>
        Keep the format <strong>ENEX</strong> and save the file. Evernote exports one notebook at a
        time, so repeat this for each notebook you want to keep.
      </li>
      <li>
        Pick the .enex files here, all at once. Each becomes a collection named after its file, with
        tags, dates, attachments and the links between notes.
      </li>
    </ol>
  );
}

export const importEvernotePlugin = definePlugin({
  id: "import-evernote",
  name: "Evernote import",
  description: "Imports notebooks from Evernote exports.",
  activate(ctx) {
    ctx.importers.register({
      id: "evernote",
      name: "Evernote",
      description: "Notebooks with their notes, tags, attachments and links, from .enex exports.",
      icon: <EvernoteIcon />,
      order: 15,
      accept: [".enex"],
      instructions: <Instructions />,
      // The parser is only fetched when someone imports.
      read: async (files, context) =>
        (await import("./read.ts")).readEvernoteExport(files, context),
    });
  },
});

export default importEvernotePlugin;
