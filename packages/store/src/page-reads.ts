// What the screens over the page tree read (`PageReads` in @lydie/contract/screens), from the store.
import type { DocumentAccess } from "@lydie/contract";
import type { OpenQuery, PageQueries, PageQuery, PageReads } from "@lydie/contract/screens";

import type { LiveCache } from "./live-cache.ts";
import { liveDefinition, queryDefinition } from "./live-definition.ts";
import { queries } from "./queries.ts";
import type { StoreQuery } from "./queries.ts";
import type { Store } from "./store.ts";

type Ask<K extends PageQuery> = PageQueries[K]["ask"];
type Row<K extends PageQuery> = PageQueries[K]["row"];
// Without what takes a whole row of the store: a screen names only what it reads of one.
type Asked = { [K in PageQuery]: (ask: Ask<K>) => Omit<StoreQuery<Row<K>>, "key" | "content"> };

const questions = (workspaceId: string): Omit<Asked, "definition"> => ({
  page: ({ id, text = false }) => queries.getDoc(id, { includeBody: text }),
  children: ({ parentId, limit, space }) =>
    queries.firstChildren(workspaceId, parentId, { limit, ...(space ? { space } : {}) }),
  pages: ({ ids }) => queries.documentsById(ids),
  recent: ({ limit }) => queries.recent(workspaceId, { limit }),
  paths: ({ ids }) => queries.paths(ids),
  favorites: () => queries.favorites(workspaceId),
  collections: () => queries.databases(workspaceId),
  templates: ({ id }) => queries.databaseTemplates(id),
  teamspaces: () => queries.teamspaces(workspaceId),
  memberships: ({ of }) => queries.teamspaceMemberships(workspaceId, of),
  access: ({ id }) => queries.myAccess(id),
  levels: ({ ids }) => queries.accessOf(ids),
  workspace: () => queries.workspace(workspaceId),
  threads: ({ page }) => queries.threads(page),
});

function asker(workspaceId: string) {
  const asked = questions(workspaceId) as Asked;
  return <K extends PageQuery>(name: K, ask: Ask<K>) => asked[name](ask) as StoreQuery<Row<K>>;
}
const isDefinition = (name: PageQuery, _ask: unknown): _ask is { id: string } =>
  name === "definition";

// A definition is read in parts: only the screens that ask for one need more than `live`.
type Reading = Pick<Store, "live"> & Partial<Pick<Store, "liveView" | "query">>;

// Asked for each page of a list in one go (the trash's), and answered by one query for all of them.
function accessReader(store: Pick<Store, "query">) {
  let asked: string[] = [];
  let answer: Promise<Map<string, DocumentAccess>> | null = null;
  return async (id: string): Promise<DocumentAccess[]> => {
    asked.push(id);
    answer ??= Promise.resolve().then(async () => {
      const ids = [...new Set(asked)];
      asked = [];
      answer = null;
      return new Map((await store.query(queries.accessOf(ids))).map((a) => [a.documentId, a]));
    });
    const found = (await answer).get(id);
    return found ? [found] : [];
  };
}

export function pageReads(store: Reading, workspaceId: string): PageReads {
  const question = asker(workspaceId);
  const whole = store as Store;
  const accessTo = accessReader(whole);
  return {
    live: <K extends PageQuery>(name: K, ask: Ask<K>) =>
      isDefinition(name, ask)
        ? (liveDefinition(whole, ask.id) as OpenQuery<unknown> as OpenQuery<Row<K>>)
        : store.live(question(name, ask)),
    once: <K extends PageQuery>(name: K, ask: Ask<K>) =>
      isDefinition(name, ask)
        ? (queryDefinition(whole, ask.id) as Promise<Row<K>[]>)
        : name === "access"
          ? (accessTo((ask as { id?: string }).id!) as Promise<unknown> as Promise<Row<K>[]>)
          : whole.query(question(name, ask)),
  };
}

// The same through the cache: what another screen reads, or read a moment ago, is there at once.
export function cachedPageReads(
  store: Store,
  live: Pick<LiveCache, "get" | "definition">,
  workspaceId: string,
): PageReads {
  const question = asker(workspaceId);
  return {
    once: pageReads(store, workspaceId).once,
    live<K extends PageQuery>(name: K, ask: Ask<K>) {
      const entry = isDefinition(name, ask)
        ? live.definition(ask.id)
        : live.get(question(name, ask));
      return {
        get state() {
          return entry.getSnapshot();
        },
        subscribe: entry.subscribe,
        // It closes a while after its last reader leaves.
        close() {},
      } as OpenQuery<Row<K>>;
    },
  };
}
