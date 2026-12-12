import type { Operations } from "@lydie/contract";
import type { OpsProxy } from "@lydie/runtime";

export type DemoTab = {
  // A page of the demo workspace.
  title: string;
  // A collection's view, by name. Default: its first.
  view?: string;
};

// Where a collection's page keeps its chosen view in the tab's state (`COLLECTION_STATE_KEY` in
// plugins/databases, which is not exported).
export const COLLECTION_VIEW_STATE = "db:view";

type TabOps = {
  doc: Pick<OpsProxy<Operations>["doc"], "listTree">;
  database: Pick<OpsProxy<Operations>["database"], "get">;
};

export async function demoTabs(
  ops: TabOps,
  workspaceId: string,
  tabs: DemoTab[],
): Promise<{ id: string; view?: string }[]> {
  const { entries } = await ops.doc.listTree({ workspaceId });
  return Promise.all(
    tabs.map(async ({ title, view }) => {
      const page = entries.find((entry) => entry.title === title);
      if (!page) throw new Error(`The demo workspace has no page "${title}"`);
      if (!view) return { id: page.id };
      const { views } = await ops.database.get({ id: page.id });
      const found = views.find((v) => v.name === view);
      if (!found) throw new Error(`"${title}" has no view "${view}"`);
      return { id: page.id, view: found.id };
    }),
  );
}
