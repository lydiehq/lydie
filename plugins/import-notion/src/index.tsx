import { definePlugin } from "@lydie/plugin-api";
import { NotionIcon } from "@lydie/plugin-api/ui";

function Instructions() {
  return (
    <ol className="list-decimal space-y-1 pl-5">
      <li>
        In Notion, open Settings, then Workspace → General, and choose “Export all workspace
        content”. For one page and what is inside it, use the page’s ••• menu → Export.
      </li>
      <li>
        Set the export format to <strong>HTML</strong>. Markdown &amp; CSV loses the types, colours
        and relations of databases.
      </li>
      <li>
        For a page, turn on <strong>Include subpages</strong>. Notion turns it off every time, and
        without it you get your databases but nothing written inside their rows. Leave “Create
        folders for subpages” on.
      </li>
      <li>
        Notion downloads a .zip file, or emails you a link to it. Pick it here, without unzipping.
      </li>
    </ol>
  );
}

export const importNotionPlugin = definePlugin({
  id: "import-notion",
  name: "Notion import",
  description: "Imports pages and databases from a Notion export.",
  activate(ctx) {
    ctx.importers.register({
      id: "notion",
      name: "Notion",
      description: "Pages, databases, files and the links between them, from a Notion export.",
      icon: <NotionIcon />,
      order: 10,
      accept: [".zip", ".html"],
      instructions: <Instructions />,
      // The parser is only fetched when someone imports.
      read: async (files, context) => (await import("./read.ts")).readNotionExport(files, context),
    });
  },
});

export default importNotionPlugin;
