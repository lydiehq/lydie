import type { AppApi, Backend, Document, Favorite } from "@lydie/plugin-api";

// The person's favorites (`favorite.*` operations): synced in a hosted workspace, kept on this
// device elsewhere. `ids` is in the order they were added.
export type Favorites = {
  ids: () => readonly string[];
  subscribe: (listener: () => void) => () => void;
  has: (id: string) => boolean;
  // Resolves whether the document is a favorite afterwards.
  toggle: (id: string) => Promise<boolean>;
  // Makes all of them favorites, or none of them, as one undo step.
  setAll: (ids: readonly string[], on: boolean) => Promise<void>;
};

let setAllRuns = 0;

const stores = new WeakMap<AppApi, Favorites>();

export function favoritesOf(app: AppApi): Favorites {
  const known = stores.get(app);
  if (known) return known;
  const { backend } = app;
  const handle = backend.live("favorite.list", { workspaceId: backend.info.workspaceId });
  // Kept running for the life of the app, so menus read a current `has` without waiting.
  handle.subscribe(() => {});
  let rows: readonly Favorite[] | null = null;
  let ids: readonly string[] = [];
  const current = () => {
    const { data } = handle.getSnapshot();
    if (data !== rows) {
      rows = data;
      ids = data.map((f) => f.documentId);
    }
    return ids;
  };
  const favorites: Favorites = {
    ids: current,
    subscribe: handle.subscribe,
    has: (id) => current().includes(id),
    async toggle(id) {
      const on = !current().includes(id);
      const options = { scope: app.historyScope() };
      if (on) await backend.ops.favorite.add({ documentId: id }, options);
      else await backend.ops.favorite.remove({ documentId: id }, options);
      return on;
    },
    async setAll(changing, on) {
      const options = { scope: app.historyScope(), coalesce: `favorites.setAll:${setAllRuns++}` };
      const before = current();
      for (const documentId of changing) {
        if (before.includes(documentId) === on) continue;
        if (on) await backend.ops.favorite.add({ documentId }, options);
        else await backend.ops.favorite.remove({ documentId }, options);
      }
    },
  };
  stores.set(app, favorites);
  void importDeviceFavorites(app);
  return favorites;
}

// Favorites used to be kept per device in the plugin's storage (`favorites:<workspaceId>`; a
// hand-off to the cloud copies the key). Adds them once, then forgets the key. A hosted window
// waits for its first sync, or the pages would not be found.
async function importDeviceFavorites(app: AppApi): Promise<void> {
  const key = `favorites:${app.backend.info.workspaceId}`;
  const stored = app.storage.get<unknown>(key);
  if (!Array.isArray(stored)) return;
  await firstSync(app.backend);
  for (const documentId of stored) {
    if (typeof documentId !== "string") continue;
    // A page that is gone or in the trash is refused and left out.
    await app.backend.ops.favorite.add({ documentId }, { history: false }).catch(() => {});
  }
  app.storage.set(key, null);
}

function firstSync(backend: Backend): Promise<void> {
  return new Promise((resolve) => {
    const check = () => {
      if (backend.status.get().awaitingFirstSync) return false;
      off?.();
      resolve();
      return true;
    };
    let off: (() => void) | undefined;
    if (!check()) off = backend.status.subscribe(check);
  });
}

export type FavoriteDocs = {
  docs: () => readonly Document[];
  subscribe: (listener: () => void) => () => void;
};

// The favorites that are live documents, in order: one that is in the trash (or gone) is left out
// and comes back when it is restored.
export function watchFavoriteDocs(backend: Backend, ids: readonly string[]): FavoriteDocs {
  const handles = ids.map((id) => backend.live("doc.get", { id }));
  let docs: readonly Document[] = [];
  return {
    docs() {
      const next = handles.flatMap((handle) => {
        const doc = handle.getSnapshot().data[0]?.document;
        return doc && !doc.deletedAt ? [doc] : [];
      });
      if (next.length !== docs.length || next.some((doc, i) => doc !== docs[i])) docs = next;
      return docs;
    },
    subscribe(listener) {
      const offs = handles.map((handle) => handle.subscribe(listener));
      return () => {
        for (const off of offs) off();
      };
    },
  };
}
