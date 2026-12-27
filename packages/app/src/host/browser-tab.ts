import { docIdOf, HOME_PATH } from "@lydie/contract";
import { pageIconOf } from "@lydie/plugin-api";

import { faviconUrl } from "./favicon.ts";
import type { FaviconBadge } from "./favicon.ts";
import type { Host } from "./host.ts";
import { findView } from "./views.ts";

// In a browser tab, the tab says which page it shows: its title is the focused tab's, and its icon
// is Lydie's with the page's own in the corner (`favicon.ts`). Both are followed live, so a rename
// or a new icon shows at once. Pages that are no document (Home, Trash) have Lydie's icon.

const APP_TITLE = "Lydie";

type Shown = { title: string; badge: FaviconBadge | null };

// Puts the badge on the page's `<link rel="icon">`, and the icon it came with back for null.
function createFavicon() {
  const link = document.querySelector<HTMLLinkElement>('link[rel="icon"]');
  const plain = link?.getAttribute("href") ?? null;
  return (badge: FaviconBadge | null) => {
    if (!link || plain === null) return;
    const href = badge ? faviconUrl(badge) : plain;
    if (link.getAttribute("href") !== href) link.setAttribute("href", href);
  };
}

export function syncBrowserTab(host: Host): () => void {
  const setFavicon = createFavicon();
  const collections = host.backend.live("database.list", {
    workspaceId: host.backend.info.workspaceId,
  });
  const openDoc = (id: string) => {
    const live = host.backend.live("doc.get", { id });
    return { id, live, off: live.subscribe(update) };
  };
  let doc: ReturnType<typeof openDoc> | null = null;
  let title: string | null = null;

  // Null while the document is loading: the tab keeps what it says until there is something to say.
  function shown(): Shown | null {
    const path = host.app.activeTab()?.path ?? HOME_PATH;
    const id = docIdOf(path);
    if (doc?.id !== id) {
      doc?.off();
      doc = id ? openDoc(id) : null;
    }
    if (doc) {
      const { data, isLoading } = doc.live.getSnapshot();
      const document = data[0]?.document;
      if (!document) return isLoading ? null : { title: APP_TITLE, badge: null };
      const icon = pageIconOf(document.properties);
      const collection = collections.getSnapshot().data.some((c) => c.id === id);
      return {
        title: document.title.trim() || "Untitled",
        badge: icon ? { icon } : collection ? "collection" : "page",
      };
    }
    const view = findView(host.contributions.list("view"), path);
    const name = typeof view?.title === "function" ? view.title(path) : view?.title;
    return { title: name || APP_TITLE, badge: null };
  }

  function update() {
    const next = shown();
    if (!next) return;
    if (next.title !== title) {
      title = next.title;
      host.platform.windows.setTitle(title);
    }
    setFavicon(next.badge);
  }

  const disposers = [
    host.app.subscribeActiveTab(update),
    collections.subscribe(update),
    // A plugin that loads later may be the one that shows this page.
    host.contributions.subscribe("view", update),
    () => doc?.off(),
  ];
  update();
  return () => {
    for (const off of disposers) off();
  };
}
