// Whether the widgets say what pages are called: a choice of the person's.
import type { CapturesPorts } from "@lydie/contract/screens";
import { queries } from "@lydie/store";

import { hasShareSheet, publishPages, widgetShowsTitles } from "./capture-native";
import { WIDGET_PAGES, widgetPages } from "./capture-widget";
import type { Core } from "./core-host";

// Null where the phone has no widgets of ours.
export function widgetTitles({
  store,
  tree,
  workspaceId,
  hosted,
}: Core): CapturesPorts["widgetTitles"] {
  if (!hasShareSheet) return null;
  return {
    read: widgetShowsTitles,
    async write(titles) {
      const opened = tree.opened();
      const [known, changed] = await Promise.all([
        store.query(queries.documentsById(opened.slice(0, 2 * WIDGET_PAGES).map(({ id }) => id))),
        store.query(queries.recent(workspaceId, { limit: 2 * WIDGET_PAGES })),
      ]);
      const pages = widgetPages(opened, known, changed);
      await publishPages({ hosted: hosted !== null, pages }, titles);
    },
  };
}
