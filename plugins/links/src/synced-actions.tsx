// Making synced blocks: the `/` menu's "Synced block" (a new, empty one) and "Turn into synced
// block" over a selection (the blocks it spans).
import { docIdOfEditor, insertSyncedBlock, turnIntoSyncedBlock } from "@lydie/plugin-api";
import type { AppApi, SelectionAction, SlashCommandItem } from "@lydie/plugin-api";
import { Refresh2Regular } from "@lydie/plugin-api/ui";

function failed(app: AppApi) {
  return (error: unknown) =>
    app.notify({
      title: "Could not make a synced block",
      description: error instanceof Error ? error.message : String(error),
      kind: "error",
    });
}

export function syncedSlashItem(app: AppApi): SlashCommandItem {
  return {
    id: "syncedBlock",
    title: "Synced block",
    description: "Content that stays the same in every page you paste it into",
    keywords: ["synced", "sync", "transclude", "reuse", "shared"],
    group: "Blocks",
    icon: <Refresh2Regular />,
    run: (editor) => {
      const docId = docIdOfEditor(editor);
      if (docId) void insertSyncedBlock(app, editor, docId).catch(failed(app));
    },
  };
}

export function turnIntoSyncedAction(app: AppApi): SelectionAction {
  return {
    id: "synced-block",
    label: "Turn into synced block",
    icon: <Refresh2Regular />,
    run: (editor, { docId }) => {
      void turnIntoSyncedBlock(app, editor, docIdOfEditor(editor) ?? docId).catch(failed(app));
    },
  };
}
