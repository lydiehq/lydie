// The `/` menu's ways in: "Collection" (a new, blank collection under this page, shown here),
// "Collection from template…" (the same from a starter) and "View of a collection…" (an existing
// one, shown here). Old words still find them.
import type { SlashCommandItem } from "@lydie/plugin-api";
import type { Editor } from "@lydie/plugin-api/editor";

export function collectionSlashItems(actions: {
  newCollection: (editor: Editor) => void;
  newCollectionFromTemplate: (editor: Editor) => void;
  viewOfCollection: (editor: Editor) => void;
}): SlashCommandItem[] {
  return [
    {
      id: "collection",
      title: "Collection",
      description: "A database: sub-pages that share properties and views, shown here",
      keywords: [
        "collection",
        "database",
        "table",
        "board",
        "kanban",
        "calendar",
        "list",
        "spreadsheet",
        "tracker",
        "inline",
        "base",
      ],
      group: "Collection",
      run: actions.newCollection,
    },
    {
      id: "collection-template",
      title: "Collection from template…",
      description: "Tasks, projects, a CRM, a reading list or a content calendar",
      keywords: ["collection", "database", "template", "starter", "tasks", "projects", "crm"],
      group: "Collection",
      run: actions.newCollectionFromTemplate,
    },
    {
      id: "collection-view",
      title: "View of a collection…",
      description: "Show an existing collection here",
      keywords: ["collection", "view", "linked", "database", "embed", "base"],
      group: "Collection",
      run: actions.viewOfCollection,
    },
  ];
}
