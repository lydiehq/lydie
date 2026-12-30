// What a tab's label (icon and title) said for the pages the tab has left, so a swipe can roll the
// label over to the page it goes to (swipe-cards.ts). A layout listener runs before React renders
// the change, so the tab still shows the page being left: its label is cloned then.
import type { TabPath } from "@lydie/contract";

export type TabLabels = {
  take(tabId: string, page: string): HTMLElement | null;
  dispose(): void;
};

type Layout = {
  subscribe(listener: () => void): () => void;
  getTab(tabId: string): { path: TabPath } | null;
};

const LIMIT = 48;

export function createTabLabels(
  layout: Layout,
  pageKey: (path: TabPath) => string,
  root: ParentNode = document,
): TabLabels {
  const kept = new Map<string, HTMLElement>();
  const id = (tabId: string, page: string) => `${tabId}\n${page}`;

  const off = layout.subscribe(() => {
    for (const view of root.querySelectorAll<HTMLElement>("[role=tabpanel][data-active]")) {
      const tabId = view.dataset.tabId;
      const shown = view.dataset.page;
      const tab = tabId ? layout.getTab(tabId) : null;
      if (!tabId || !shown || !tab || pageKey(tab.path) === shown) continue;
      const label = root.querySelector<HTMLElement>(
        `[role=tab][data-tab-id="${CSS.escape(tabId)}"] [data-tab-label]`,
      );
      if (!label) continue;
      const clone = label.cloneNode(true) as HTMLElement;
      clone.setAttribute("aria-hidden", "true");
      clone.removeAttribute("data-tab-label");
      kept.delete(id(tabId, shown));
      kept.set(id(tabId, shown), clone);
      for (const oldest of kept.keys()) {
        if (kept.size <= LIMIT) break;
        kept.delete(oldest);
      }
    }
  });

  return {
    take: (tabId, page) => kept.get(id(tabId, page)) ?? null,
    dispose() {
      off();
      kept.clear();
    },
  };
}
